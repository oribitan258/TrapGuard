// PDF scan entry — Phase 3. Port of workers/pdf_worker.py `_scan`.
//
// Opens the PDF in-thread via pdf.js (single-bundle, see pdfjs.ts), rebuilds the
// PyMuPDF-equivalent page model per page (extract.ts), runs the 5 layers, and
// derives the verdict. Image-only / no-text-layer PDFs return `unscannable`
// (we cannot read pixels without OCR — never a false "clean"). Encrypted /
// corrupt / empty PDFs return a structured `error` (fail-open at the gate).
import { openPdf } from './pdfjs';
import { extractPage } from './extract';
import { lazyRegionProbe } from './render';
import { scanColorThreshold } from './layers/colorThreshold';
import { scanMicroFont } from './layers/microFont';
import { scanSpatial } from './layers/spatial';
import { scanZIndex } from './layers/zIndex';
import { scanRegexKeyword } from './layers/regexKeyword';
import { hiddenCandidates, hiddenTexts, type Candidates } from './hiddenText';
import { RENDER_TIME_LIMIT_MS, type RegionProbe } from './render';
import type { PdfDocument } from './pdfjs';
import type { PdfPageData } from './extract';
import { withHidden } from '../review';
import type { OnFound } from '../progress';
import { HIDDEN_STOP_MS, RED_STOP_MS, SCAN_LAYER_STOP_MS, startClock, type ScanClock } from '../clock';
import { internalErrorReport } from '../ooxml/report';
import type { ErrorCode, FileInfo, HiddenItem, Report, ThreatItem } from '../schema';

// Hebrew, user-facing (CLAUDE.md language mandate). Internal enum values stay English.
const IMAGE_ONLY_REASON = 'קובץ מבוסס תמונה — אין שכבת טקסט לסריקה';
const ERR_ENCRYPTED = 'הקובץ מוצפן ולא ניתן לסריקה';
const ERR_CORRUPT = 'מבנה הקובץ פגום או לא חוקי';

/** Pages kept in memory for the yellow pass, by their glyphs; the pages after that are read again. */
const KEEP_GLYPHS = 300_000;

interface LaterPage {
  pageNum: number;
  kept: { data: PdfPageData; candidates: Candidates } | null;
  scanOnly: boolean;
}

export async function scanPdf(file: File, fileInfo: FileInfo, clock: ScanClock = startClock(), onFound?: OnFound): Promise<Report> {
  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = openPdf(data);
  let doc;
  try {
    doc = await loadingTask.promise;
  } catch (err) {
    await loadingTask.destroy().catch(() => undefined);
    return errorReport(fileInfo, err);
  }

  try {
    const pageCount = doc.numPages;
    const allThreats: ThreatItem[] = [];
    let textChars = 0;
    let hasImages = false;
    // A page that fails costs only itself: what the other pages hold is still reported (Session 28).
    let failure: { error: unknown } | null = null;
    let partial = false;
    const later: LaterPage[] = [];
    const found: HiddenItem[] = [];
    let undecided = false;
    let keptGlyphs = 0;

    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      if (allThreats.length > 0 && clock.elapsed() > RED_STOP_MS) {
        partial = true; // a late report would lose the threats already found
        break;
      }
      const before = { threats: allThreats.length, hidden: found.length };
      try {
        const page = await doc.getPage(pageNum);
        const pageData = await extractPage(page);
        textChars += pageData.textChars;
        if (!hasImages && pageData.images.length > 0) hasImages = true;

        // Same order as pdf_worker.py. One lazy render per page, shared by the layers that need pixels.
        const lazy = lazyRegionProbe(page);
        let rendered: RegionProbe | null = null;
        const getProbe = async (): Promise<RegionProbe> => (rendered = await lazy());
        const pageThreats: ThreatItem[] = [];
        for (const layer of [
          () => scanColorThreshold(pageData, pageNum, getProbe),
          () => scanMicroFont(pageData, pageNum),
          () => scanSpatial(pageData, pageNum),
          () => scanZIndex(pageData, pageNum, getProbe),
        ]) {
          try {
            pageThreats.push(...(await layer()));
          } catch (error) {
            failure ??= { error };
          }
        }
        // regex_keyword judges only hidden text: what the layers above found hidden, and text that cannot show.
        allThreats.push(...pageThreats);
        try {
          allThreats.push(...scanRegexKeyword(pageThreats, pageData, pageNum));
        } catch (error) {
          failure ??= { error };
        }

        const candidates = hiddenCandidates(pageData);
        if (candidates !== null && rendered !== null) {
          // The red layers already rendered this page: judge it now, a second render would double the cost.
          const texts = hiddenTexts(pageData, pageNum, candidates, rendered);
          found.push(...texts.items);
          if (!texts.complete) undecided = true;
        } else if (candidates !== null) {
          const glyphs = pageData.lines.reduce((n, l) => n + l.spans.reduce((m, s) => m + s.glyphs.length, 0), 0);
          const keep = keptGlyphs + glyphs <= KEEP_GLYPHS;
          if (keep) keptGlyphs += glyphs;
          later.push({ pageNum, kept: keep ? { data: pageData, candidates } : null, scanOnly: candidates.scanOnly === true });
        }
        page.cleanup();
      } catch (error) {
        failure ??= { error };
      }
      onFound?.({ threats: allThreats.slice(before.threats), hidden: found.slice(before.hidden) });
    }

    // The rest of the yellow level, after the whole red pass: nothing in it can cost a red finding.
    const left = await collectHidden(doc, later, clock, found, onFound);
    found.sort((a, b) => Number(a.location['page']) - Number(b.location['page']));
    if (failure !== null || left !== null || undecided) partial = true;

    let verdict: Report['verdict'];
    let reason: string | null = null;
    if (allThreats.length > 0) {
      verdict = 'infected';
    } else if (textChars === 0 && hasImages) {
      verdict = 'unscannable';
      reason = IMAGE_ONLY_REASON;
    } else {
      verdict = 'clean';
    }

    const report: Report = {
      ok: true,
      file: { ...fileInfo, pages: pageCount },
      verdict,
      threats: allThreats,
      sanitized: false,
      error: null,
    };
    if (reason !== null) report.reason = reason;
    if (partial) report.partial = true;
    const full = withHidden(report, found);
    if (partial && full.threats.length === 0 && full.hidden === undefined) {
      // Never "clean" for a file that was not read to the end (D1: "not checked").
      if (failure !== null) throw failure.error;
      return left === 'time' ? timeoutReport(fileInfo, pageCount) : internalErrorReport(fileInfo);
    }
    return full;
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}

/** Fill `found` page by page. Returns what stopped it short: no time, or pages that could not be decided. */
async function collectHidden(doc: PdfDocument, pages: readonly LaterPage[], clock: ScanClock, found: HiddenItem[], onFound?: OnFound): Promise<'time' | 'failed' | null> {
  let short: 'failed' | null = null;
  for (const { pageNum, kept, scanOnly } of pages) {
    if (scanOnly && clock.elapsed() > SCAN_LAYER_STOP_MS) continue;
    if (clock.elapsed() > HIDDEN_STOP_MS) return 'time';
    try {
      const page = await doc.getPage(pageNum);
      const data = kept?.data ?? (await extractPage(page));
      const candidates = kept?.candidates ?? hiddenCandidates(data);
      if (candidates === null) continue;
      let probe: RegionProbe | null = null;
      if ([...candidates.doubtful.keys()].some((s) => s.text.trim() !== '')) {
        try {
          probe = await lazyRegionProbe(page, Math.min(RENDER_TIME_LIMIT_MS, RED_STOP_MS - clock.elapsed()))();
        } catch {
          // judged without pixels: only what is certain
        }
      }
      const texts = hiddenTexts(data, pageNum, candidates, probe);
      found.push(...texts.items);
      onFound?.({ threats: [], hidden: texts.items });
      if (!texts.complete) short = 'failed';
      page.cleanup();
    } catch {
      short = 'failed';
    }
  }
  return short;
}

function timeoutReport(fileInfo: FileInfo, pages: number): Report {
  return {
    ok: false,
    file: { ...fileInfo, pages },
    verdict: 'error',
    threats: [],
    sanitized: false,
    error: { code: 'TIMEOUT', message: 'Scan did not finish in time' },
  };
}

function errorReport(fileInfo: FileInfo, err: unknown): Report {
  const name = err && typeof err === 'object' ? (err as { name?: string }).name : undefined;
  const encrypted = name === 'PasswordException';
  const code: ErrorCode = encrypted ? 'ENCRYPTED' : 'CORRUPT';
  return {
    ok: false,
    file: { ...fileInfo, pages: null },
    verdict: 'error',
    threats: [],
    sanitized: false,
    error: { code, message: encrypted ? ERR_ENCRYPTED : ERR_CORRUPT },
  };
}
