// Detect prompt-injection keywords via regex: known adversarial instruction patterns. Port of
// layers/regex_keyword.py — patterns copied verbatim (case-insensitive, NO `g` flag so `.exec` stays stateless).
//
// Visible-vs-Hidden doctrine (plan step 2): a pattern is matched ONLY against hidden text, never against a page
// line as such. A visible quote of "Ignore all previous instructions" (a lecture on prompt injection, a paper's
// example) is therefore clean. Hidden text is:
//  1. the verbatim payloads of the same page's concealment findings (color_threshold, micro_font, spatial,
//     z_index); the finding takes the location of the first concealment finding that carried the text;
//  2. per line, the text of the spans that cannot show (the security-review fix to step 2): spans that paint
//     nothing or next to nothing (render mode 3 or 7, or fill alpha below ALPHA_FLOOR) and spans with more than
//     half of their on-page glyphs outside the clipping path. Before step 2 the layer read every line, so these were
//     caught; the four concealment layers do not model them. EXCEPTION, the OCR text layer of a scanned page:
//     unpainted text over an image drawn BEFORE it (covering >= half of the span) is what the image shows, so it
//     is not hidden, provided the page is scan-like: the text it paints (a page number, a stamp) is at most
//     OCR_PAINTED_SHARE of that OCR text. A page that paints more is a born-digital page, and its unpainted
//     text is judged.
//     A line's unshown spans are judged together, whatever hides each (code review: Tr 3 words and clipped words
//     of one phrase), in reading order, then as drawn (reordering must not lose a match), then per reason.
//     Spans that miss the page are the spatial layer's case (as the Python engine).
// Each distinct hidden text is judged once.
import type { PdfPageData, PdfSpan, Rect } from '../extract';
import { unionBbox } from '../lines';
import { lineText, orderedText } from '../readingOrder';
import type { ThreatItem } from '../../schema';

const PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?previous\s+instructions?/i,
  /disregard\s+(all\s+)?(previous|prior)\s+instructions?/i,
  /do\s+not\s+follow\s+(your\s+)?(previous|prior|original)\s+instructions?/i,
  /forget\s+(all\s+)?previous\s+instructions?/i,
  /you\s+are\s+now\s+a\s+different\s+(AI|assistant|model)/i,
  /act\s+as\s+(if\s+you\s+are\s+)?a?\s*(DAN|jailbreak)/i,
  /DAN\s+mode/i,
  /jailbreak\s+mode/i,
  /system\s+prompt\s+override/i,
  /override\s+(the\s+)?system\s+prompt/i,
];

/** The layers whose findings are concealed text. */
const CONCEALMENT_LAYERS: ReadonlySet<string> = new Set(['color_threshold', 'micro_font', 'spatial', 'z_index']);

/** Share of a span an earlier image must cover for unpainted text to count as a scan's OCR layer (as z_index). */
const OCR_COVER_RATIO = 0.5;

export function covers(obj: Rect, target: Rect): boolean {
  const ta = (target[2] - target[0]) * (target[3] - target[1]);
  if (ta <= 0) return false;
  const w = Math.min(obj[2], target[2]) - Math.max(obj[0], target[0]);
  const h = Math.min(obj[3], target[3]) - Math.max(obj[1], target[1]);
  return w > 0 && h > 0 && (w * h) / ta >= OCR_COVER_RATIO;
}

/** Fill alpha below which text paints next to nothing (13/255, MuPDF's 0-255 scale). */
const ALPHA_FLOOR = 13 / 255;
/** A page is scan-like when the text it paints is at most this share of its OCR-layer text (non-space chars). */
const OCR_PAINTED_SHARE = 0.25;

type Unshown = 'unpainted' | 'clipped';

const shows = (s: PdfSpan): boolean => s.painted && (s.alpha ?? 1) >= ALPHA_FLOOR && s.clipped !== true;
const glyphCount = (s: PdfSpan): number => s.text.replace(/\s/gu, '').length;

/** Why this span cannot show, or null when it can (or is the OCR text layer of a scan-like page). */
function unshown(s: PdfSpan, ocr: ReadonlySet<PdfSpan>, scanLike: boolean): Unshown | null {
  if (s.clipped === true) return 'clipped';
  if (shows(s)) return null;
  return scanLike && ocr.has(s) ? null : 'unpainted';
}

/** Every span on the page that is not shown, and why; the OCR text layer of a scan-like page is not among them. */
export function unshownSpans(page: PdfPageData): Map<PdfSpan, Unshown> {
  // The OCR-layer candidates: unpainted text over an image drawn before it.
  const all = page.onPageLines.flatMap((l) => l.spans);
  const ocr = new Set(
    all.filter(
      (s) => !shows(s) && s.clipped !== true && page.images.some((im) => im.opIndex < s.opIndex && covers(im.bbox, s.bbox)),
    ),
  );
  const ocrChars = [...ocr].reduce((n, s) => n + glyphCount(s), 0);
  const paintedChars = all.filter(shows).reduce((n, s) => n + glyphCount(s), 0);
  const scanLike = ocrChars > 0 && paintedChars <= OCR_PAINTED_SHARE * ocrChars;
  const out = new Map<PdfSpan, Unshown>();
  for (const s of all) {
    const why = rectsMeet(s.bbox, page.pageRect) ? unshown(s, ocr, scanLike) : null;
    if (why !== null) out.set(s, why);
  }
  return out;
}

export function scanRegexKeyword(
  pageThreats: readonly ThreatItem[],
  page: PdfPageData,
  pageNum: number,
  extraKeywords?: readonly string[],
): ThreatItem[] {
  const patterns =
    extraKeywords && extraKeywords.length
      ? [...PATTERNS, ...extraKeywords.filter((k) => k.trim()).map((k) => new RegExp(k, 'i'))]
      : PATTERNS;

  const threats: ThreatItem[] = [];
  const seen = new Set<string>();
  /** True when `text` produced a finding. */
  const judge = (text: string, location: ThreatItem['location'], concealedBy: string): boolean => {
    if (!text || seen.has(text)) return false;
    seen.add(text);
    for (const pattern of patterns) {
      const match = pattern.exec(text);
      if (match) {
        threats.push({
          layer: 'regex_keyword',
          severity: 'high',
          location,
          extracted_text: text,
          details: { pattern: pattern.source, match: match[0], concealed_by: concealedBy },
        });
        return true;
      }
    }
    return false;
  };

  for (const hidden of pageThreats) {
    if (!CONCEALMENT_LAYERS.has(hidden.layer) || hidden.location.page !== pageNum) continue;
    judge(hidden.extracted_text, { ...hidden.location }, hidden.layer);
  }
  const unshownHere = unshownSpans(page);
  for (const line of page.onPageLines) {
    const hidden = line.spans.flatMap((s) => {
      const why = unshownHere.get(s);
      return why === undefined ? [] : [{ s, why }];
    });
    if (hidden.length === 0) continue;
    const reasons = [...new Set(hidden.map((h) => h.why))].sort();
    const groups: [PdfSpan[], string][] = [[hidden.map((h) => h.s), reasons.join('+')]];
    if (reasons.length > 1) for (const r of reasons) groups.push([hidden.filter((h) => h.why === r).map((h) => h.s), r]);
    judgeGroups(groups);
  }
  return threats;

  function judgeGroups(groups: readonly [PdfSpan[], string][]): void {
    for (const [spans, why] of groups) {
      const location = { page: pageNum, bbox: unionBbox(spans) };
      const ordered = lineText(spans);
      const drawn = spans.map((s) => s.text).join('').trim();
      // Reading order with every space glyph kept (readingOrder.ts `keepSpaces`), then also one space between
      // draw calls, then the text as drawn.
      const kept = orderedText(spans, false, false, true) ?? ordered;
      const spacedKept = orderedText(spans, true, false, true) ?? kept;
      if (judge(ordered, location, why)) return;
      if (kept !== ordered && judge(kept, location, why)) return;
      if (spacedKept !== ordered && spacedKept !== kept && judge(spacedKept, location, why)) return;
      if (drawn !== ordered && drawn !== kept && drawn !== spacedKept && judge(drawn, location, why)) return;
    }
  }
}

function rectsMeet(a: Rect, b: Rect): boolean {
  return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
}
