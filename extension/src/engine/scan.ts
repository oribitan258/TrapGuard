// The unified TrapGuard detection engine — the single convergence point for
// every uploaded file (Unified Engine Doctrine). Stateless: scan(file) → Report.
//
// TXT/MD (Phase 2), PDF (Phase 3), and DOCX/PPTX (Phase 4) all converge here.
// TXT/MD is 1:1 with the Python `txt_worker` (zero_width over BOM-stripped,
// CPython-split lines); PDF via pdf.js; DOCX/PPTX via JSZip + fast-xml-parser.
// Every format now has a real scan path — no format fails open by default.
//
// ROUTING (v1.0.0 false-positive fix). The path is chosen from the extension
// when the extension is meaningful, and from the CONTENT otherwise. It used to
// be "extension, else text", which sent images down the text path where the
// zero-width layer alarms on random bytes — see engine/binary.ts.
import { InvisibleTexts, scanZeroWidth, type Line } from './layers/zeroWidth';
import { withHiddenFrom } from './review';
import { startClock, type ScanClock } from './clock';
import type { OnFound } from './progress';
import { decodeUtf8StripBom, pythonSplitlines } from './text';
import { isBinaryContent } from './binary';
import { sniffFileType } from '../sniff';
import { scanPdf } from './pdf/scanPdf';
import { scanDocx } from './ooxml/docx/scanDocx';
import { scanPptx } from './ooxml/pptx/scanPptx';
import { baseFileInfo, exceedsScanLimit, fileTypeFromName, oversizedReport } from './sizeLimit';
import type { FileInfo, HiddenItem, Report } from './schema';
import { internalErrorReport } from './ooxml/report';

// The size limit, its boundary condition and fileTypeFromName live in
// ./sizeLimit, shared with the bridge's pre-read guard (one definition).

// Prefix read for the content sniff on an unrecognised extension. Magic numbers
// sit at offset 0 and an OOXML package's `word/` / `ppt/` member names appear in
// its first local file headers (KB in), so a bounded peek is enough — and it
// keeps the format scanners' own full read the only full read.
const SNIFF_BYTES = 1024 * 1024;
// Hebrew, user-facing: the upload is not a text document (image/video/archive
// bytes), so there is nothing for the text layers to read. Non-blocking.
const REASON_NOT_TEXT = 'הקובץ אינו מסמך טקסט — לא נסרק';

/**
 * Scan a File and return the full Report. The single engine entry point. `clock`: given only by tests. `onFound` is
 * told each finding as it is made (progress.ts); the report is the same with or without it.
 */
export async function scan(file: File, clock: ScanClock = startClock(), onFound?: OnFound): Promise<Report> {
  const named = fileTypeFromName(file.name);
  const fileInfo: FileInfo = baseFileInfo(file.name, file.size);

  // Size guard FIRST — before any arrayBuffer() read — so an oversized file can
  // never OOM the Worker. file.size is metadata; reading it costs nothing.
  if (exceedsScanLimit(file.size)) return oversizedReport(fileInfo);

  // Known document extension → the existing paths, unchanged.
  if (named === 'pdf') return scanPdf(file, fileInfo, clock, onFound);
  if (named === 'docx') return scanDocx(file, fileInfo, onFound);
  if (named === 'pptx') return scanPptx(file, fileInfo, onFound);

  // UNRECOGNISED extension (or none at all) → route by CONTENT. Strictly MORE
  // coverage than the old "everything unrecognised is text" fallback: an
  // extension-less PDF/DOCX/PPTX honeypot is now scanned by its real format
  // instead of being read as text.
  //
  // SCOPE (deliberate): a file that DOES declare .txt/.md keeps the text path
  // even if its bytes are a PDF/OOXML container. Sniffing declared-text files
  // would let an ordinary .txt that merely begins with "%PDF" be handed to
  // pdf.js and surface a CORRUPT error card — a false alarm, which doctrine
  // weights above the rare renamed-document case (which the pre-fix engine
  // never detected either: it read those bytes as text). Mirrored in
  // legacy/engine/trapguard_engine/router.py.
  if (named === null) {
    const head = new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer());
    const sniffed = sniffFileType(head);
    const told: OnFound | undefined = onFound && sniffed ? (found) => onFound({ ...found, fileType: sniffed }) : onFound;
    if (sniffed === 'pdf') return scanPdf(file, { ...fileInfo, type: 'pdf' }, clock, told);
    if (sniffed === 'docx') return scanDocx(file, { ...fileInfo, type: 'docx' }, told);
    if (sniffed === 'pptx') return scanPptx(file, { ...fileInfo, type: 'pptx' }, told);
  }

  // txt/md, or unrecognised bytes that are not a document container — the text
  // path, which refuses binary content (see scanTextContent). Only here do we
  // buffer the WHOLE file: the format scanners above read it themselves, so
  // sniffing a prefix keeps peak memory at one copy, not two.
  const bytes = new Uint8Array(await file.arrayBuffer());
  return scanTextContent(bytes, fileInfo, onFound);
}

function sumForEach(a: number[]): number {
  let sum = 0;
  a.forEach((x) => (sum += x));
  return sum;
}

function pushed(): number {
  const b = [1, 2, 3];
  b.push(4);
  return b.length;
}

/** Array methods the phrase rules lean on still behave as specified. */
function arrayMethodsWork(): boolean {
  const a = [1, 2, 3];
  try {
    return (
      a.some((x) => x === 3) &&
      !a.some((x) => x === 4) &&
      a.every((x) => x > 0) &&
      !a.every((x) => x > 1) &&
      a.includes(2) &&
      !a.includes(4) &&
      a.indexOf(3) === 2 &&
      a.map((x) => x * 2).join() === '2,4,6' &&
      a.filter((x) => x !== 2).join() === '1,3' &&
      a.find((x) => x > 1) === 2 &&
      a.slice(1).join() === '2,3' &&
      [...a].length === 3 &&
      Array.from(new Set(a)).length === 3 &&
      [3, 1, 2].sort((x, y) => x - y).join() === '1,2,3' &&
      a.reduce((x, y) => x + y, 0) === 6 &&
      sumForEach(a) === 6 &&
      a.concat([4]).length === 4 &&
      pushed() === 4
    );
  } catch {
    return false;
  }
}

/** TXT/MD scan — mirrors txt_worker._scan (zero_width is the sole TXT layer). */
function scanTextContent(bytes: Uint8Array, fileInfo: FileInfo, onFound?: OnFound): Report {
  const content = decodeUtf8StripBom(bytes);
  // Binary content has no readable text to conceal anything IN, and decoding it
  // as UTF-8 manufactures zero-width codepoints out of random bytes — the false
  // positive that alarmed on nearly every image upload. Refuse it as
  // `unscannable` (non-blocking, no overlay card) rather than `infected`.
  if (isBinaryContent(bytes, content)) {
    return {
      ok: true,
      file: fileInfo,
      verdict: 'unscannable',
      threats: [],
      sanitized: false,
      error: null,
      reason: REASON_NOT_TEXT,
    };
  }
  // The text rules (Session 23) read sentences with the shared phrase rules, which use Array methods. In a realm
  // whose Array.prototype was sabotaged they could judge an instruction innocent: refuse to answer rather than
  // give a silent clean (red team 2a; production runs in a Worker realm the page cannot reach).
  if (!arrayMethodsWork()) return internalErrorReport(fileInfo);
  const lines = pythonSplitlines(content);
  // Both levels are read line by line, and each finding is sent as it is made: a file that runs into the deadline, or
  // fails further on, must not take with it what was already found. A yellow failure must not cost the red findings.
  const invisible = new InvisibleTexts();
  let unread = false;
  const readYellow = (i: number, raw: string, line: Line | null): void => {
    if (unread) return;
    try {
      const hidden = invisible.read(i, raw, line);
      if (hidden.length > 0) onFound?.({ threats: [], hidden });
    } catch {
      unread = true;
    }
  };
  const threats = scanZeroWidth(lines, readYellow, (made) => {
    if (made.length > 0) onFound?.({ threats: made, hidden: [] });
  });
  const report: Report = {
    ok: true,
    file: fileInfo,
    verdict: threats.length > 0 ? 'infected' : 'clean',
    threats,
    sanitized: false,
    error: null,
  };
  const hidden = (): HiddenItem[] => {
    if (unread) throw new Error('the invisible texts were not read to the end');
    return invisible.all();
  };
  return withHiddenFrom(report, hidden) ?? internalErrorReport(fileInfo);
}
