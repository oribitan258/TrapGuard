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
import { scanZeroWidth } from './layers/zeroWidth';
import { decodeUtf8StripBom, pythonSplitlines } from './text';
import { isBinaryContent } from './binary';
import { sniffFileType } from '../sniff';
import { scanPdf } from './pdf/scanPdf';
import { scanDocx } from './ooxml/docx/scanDocx';
import { scanPptx } from './ooxml/pptx/scanPptx';
import type { FileInfo, FileType, Report } from './schema';

/**
 * Map a filename to its detection path, or null when the extension says nothing.
 * NOTE: null is NOT "treat as text" — that fallback is exactly what let an image
 * reach the zero-width layer. An unknown extension is routed by CONTENT below.
 */
function fileTypeFromName(name: string): FileType | null {
  const lower = name.toLowerCase();
  if (lower.endsWith('.md')) return 'md';
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.pptx')) return 'pptx';
  if (lower.endsWith('.txt')) return 'txt';
  return null;
}

// Hard cap on the file we will read into the Worker. Above this we refuse to
// allocate the ArrayBuffer (pdf.js / JSZip would buffer the whole file) and
// return a structured OVERSIZED error — the gate fails open, so the upload is
// allowed unscanned rather than risking an OOM crash in the Worker. 50 MB
// comfortably covers real assignment files (the largest honeypot fixtures are
// a few MB) while bounding memory.
const MAX_FILE_BYTES = 50 * 1024 * 1024;
// Prefix read for the content sniff on an unrecognised extension. Magic numbers
// sit at offset 0 and an OOXML package's `word/` / `ppt/` member names appear in
// its first local file headers (KB in), so a bounded peek is enough — and it
// keeps the format scanners' own full read the only full read.
const SNIFF_BYTES = 1024 * 1024;
// Hebrew, user-facing (CLAUDE.md language mandate). Internal enum stays English.
const ERR_OVERSIZED = 'הקובץ גדול מדי לסריקה (מעל 50 מ"ב)';
// Hebrew, user-facing: the upload is not a text document (image/video/archive
// bytes), so there is nothing for the text layers to read. Non-blocking.
const REASON_NOT_TEXT = 'הקובץ אינו מסמך טקסט — לא נסרק';

/** Scan a File and return the full Report. The single engine entry point. */
export async function scan(file: File): Promise<Report> {
  const named = fileTypeFromName(file.name);
  const fileInfo: FileInfo = {
    path: file.name,
    // FileType is a closed 5-value enum shared with the Python schema; an
    // unknown extension reports 'txt' unless the content sniff upgrades it.
    // The VERDICT, not this field, decides what the user sees.
    type: named ?? 'txt',
    size_bytes: file.size,
    pages: null,
  };

  // Size guard FIRST — before any arrayBuffer() read — so an oversized file can
  // never OOM the Worker. file.size is metadata; reading it costs nothing.
  if (file.size > MAX_FILE_BYTES) {
    return {
      ok: false,
      file: fileInfo,
      verdict: 'error',
      threats: [],
      sanitized: false,
      error: { code: 'OVERSIZED', message: ERR_OVERSIZED },
    };
  }

  // Known document extension → the existing paths, unchanged.
  if (named === 'pdf') return scanPdf(file, fileInfo);
  if (named === 'docx') return scanDocx(file, fileInfo);
  if (named === 'pptx') return scanPptx(file, fileInfo);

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
    if (sniffed === 'pdf') return scanPdf(file, { ...fileInfo, type: 'pdf' });
    if (sniffed === 'docx') return scanDocx(file, { ...fileInfo, type: 'docx' });
    if (sniffed === 'pptx') return scanPptx(file, { ...fileInfo, type: 'pptx' });
  }

  // txt/md, or unrecognised bytes that are not a document container — the text
  // path, which refuses binary content (see scanTextContent). Only here do we
  // buffer the WHOLE file: the format scanners above read it themselves, so
  // sniffing a prefix keeps peak memory at one copy, not two.
  const bytes = new Uint8Array(await file.arrayBuffer());
  return scanTextContent(bytes, fileInfo);
}

/** TXT/MD scan — mirrors txt_worker._scan (zero_width is the sole TXT layer). */
function scanTextContent(bytes: Uint8Array, fileInfo: FileInfo): Report {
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
  const lines = pythonSplitlines(content);
  const threats = scanZeroWidth(lines);
  return {
    ok: true,
    file: fileInfo,
    verdict: threats.length > 0 ? 'infected' : 'clean',
    threats,
    sanitized: false,
    error: null,
  };
}
