// Detect near-invisible text: text whose colour is within Euclidean distance of what is painted UNDER it.
// Port of layers/color_threshold.py (1:1 constants).
//
// The background is measured, not assumed. Near-white text is judged first; text in any other colour (session 19)
// in a second pass, on pages where it can read as an adversarial phrase (`otherColourThreats`). Each glyph is judged on the rendered
// background of its own cell (render.ts), and a span counts as hidden when at least a third of its glyphs are within
// ΔE 25 of what is under them, so a dark shape beside or between the glyphs cannot vouch for them. White text on
// a white page (or a white area of an image) is hidden; white text on a dark banner, a dark slide or a dark-mode
// deck is visible (Visible-vs-Hidden doctrine). A block (one line, or the concealed lines of one paragraph, lines.ts) is flagged when its hidden spans alone still read as an
// adversarial phrase. The page is rendered only when an adversarial candidate exists, so ordinary documents pay
// nothing. Whenever the background cannot be trusted, the text is judged against a white page (the earlier
// behaviour), never called visible: the page could not be rendered in time, the text paints nothing (render mode
// 3 or 7), or too few rendered pixels show the glyphs where they are drawn.
import { adversarialLines, blockEvidence, blockPhrase, unionBbox, type LineHit } from '../lines';
import { distance, nearWhite, paintMayMatch, plainText, THRESHOLD, WHITE, type Rgb } from '../plain';
import type { PdfPageData, PdfSpan, Rect } from '../extract';
import type { RegionProbe } from '../render';
import type { Severity, ThreatItem } from '../../schema';

const STRONG = 10.0; // A1 (evidence.ts): the text is all but identical to its background
const STRONG_GLYPH_SHARE = 0.9; // and so are nearly all of the span's glyphs: a partly readable line is not hidden
const HIDDEN_GLYPH_SHARE = 1 / 3; // share of a span's glyphs hidden on their own background that hides the span

function severity(eu: number): Severity {
  return eu < 10.0 ? 'high' : 'medium';
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

interface Judged {
  span: PdfSpan;
  bg: Rgb;
  eu: number;
  /** At least STRONG_GLYPH_SHARE of the glyphs are within ΔE 10 of a MEASURED background (not an assumed white page). */
  strong: boolean;
}

export async function scanColorThreshold(
  page: PdfPageData,
  pageNum: number,
  getProbe: () => Promise<RegionProbe>,
): Promise<ThreatItem[]> {
  const threats: ThreatItem[] = [];
  const candidates = adversarialLines(page.onPageLines, nearWhite, plainText(page));
  // Session 19: text in any other colour can be hidden the same way, on a panel or band of its own colour. It is
  // judged in a second pass only when painted non-white text with matching paint under it (`paintMayMatch`) can read as
  // an adversarial phrase, so ordinary documents still render nothing.
  const others = adversarialLines(page.onPageLines, (s: PdfSpan) => otherColour(s) && paintMayMatch(page, s), plainText(page));
  if (candidates.length === 0 && others.length === 0) return threats;
  let probe: RegionProbe | null = null;
  try {
    probe = await getProbe();
  } catch {
    // The page could not be rendered (in time): judge against a white page, as before the background was measured.
  }
  const backgroundOf = (s: PdfSpan, cell: Rect): Rgb | null => (s.painted && probe ? probe.background(cell, s.color) : null);
  /**
   * Session 21: letters filled in the background's colour but outlined in another are seen by their outline. Read
   * from the rendered page only: an outline too thin or too transparent to show proves nothing.
   */
  const outlineShows = (span: PdfSpan, cell: Rect): boolean => {
    if (span.outline === undefined || !span.painted || !probe) return false;
    const bg = probe.background(cell, span.outline);
    return bg !== null && distance(span.outline, bg) >= THRESHOLD;
  };
  /** The span's hidden-glyph verdict: the closest hidden background, or null when the span is visible. */
  const judge = (span: PdfSpan): Judged | null => {
    const cells = span.cells.length > 0 ? span.cells : [span.ink];
    let best: Judged | null = null;
    let hiddenCells = 0;
    let strongCells = 0;
    for (const cell of cells) {
      const seen = backgroundOf(span, cell);
      const bg = seen ?? WHITE;
      if (outlineShows(span, cell)) continue;
      const eu = distance(span.color, bg);
      if (eu >= THRESHOLD) continue;
      hiddenCells++;
      if (seen !== null && eu < STRONG) strongCells++;
      if (best === null || eu < best.eu) best = { span, bg, eu, strong: false };
    }
    if (best === null || hiddenCells < HIDDEN_GLYPH_SHARE * cells.length) return null;
    return { ...best, strong: strongCells >= STRONG_GLYPH_SHARE * cells.length };
  };

  for (const cand of candidates) {
    const hidden: Judged[] = [];
    for (const span of cand.kept) {
      const j = judge(span);
      if (j !== null) hidden.push(j);
    }
    if (hidden.length === 0) continue; // every span stands out from what is under it: visible
    let { phrase, bbox } = cand;
    if (cand.evidence !== undefined) {
      const strong = strongPart(cand, hidden);
      if (strong === null) continue;
      ({ phrase, bbox } = strong);
    } else if (hidden.length < cand.kept.length) {
      // Some of the block is visible: judge (and reveal) only the hidden part, line by line.
      const hiddenSpans = new Set(hidden.map((h) => h.span));
      const lines = cand.lines.map((l) => l.filter((s) => hiddenSpans.has(s)));
      const sub = blockPhrase(lines, cand.orders, cand.visible, cand.shown);
      if (sub === null) continue;
      phrase = sub;
      bbox = unionBbox(lines.flat());
    }
    const first = hidden[0] as Judged;
    const minEu = Math.min(...hidden.map((h) => h.eu));
    threats.push({
      layer: 'color_threshold',
      severity: severity(minEu),
      location: { page: pageNum, bbox },
      extracted_text: phrase,
      details: { fg_rgb: [...first.span.color], bg_rgb: [first.bg[0], first.bg[1], first.bg[2]], euclidean: round2(minEu), ...(cand.evidence !== undefined && { evidence: cand.evidence }) },
    });
  }
  if (others.length > 0 && probe !== null) threats.push(...otherColourThreats(page, pageNum, others, judge));
  return threats;
}

/**
 * A1 needs strong concealment: the part of the block whose spans are strongly hidden, if it still holds the evidence.
 * The whole block when every span that holds text is; a visible line joined to it cannot clear the hidden part.
 */
function strongPart(cand: LineHit, hidden: readonly Judged[]): { phrase: string; bbox: Rect } | null {
  const strong = new Set(hidden.filter((h) => h.strong).map((h) => h.span));
  if (cand.kept.every((s) => strong.has(s) || s.text.trim() === '')) return cand;
  const lines = cand.lines.map((l) => l.filter((s) => strong.has(s))).filter((l) => l.length > 0);
  if (lines.length === 0) return null;
  const found = blockEvidence(lines, cand.orders, cand.visible ?? '', cand.shown);
  return found === null ? null : { phrase: found.phrase, bbox: unionBbox(lines.flat()) };
}

/**
 * Painted text in any other colour: the second pass. Text that paints nothing (render mode 3 or 7, or fill alpha 0)
 * is never hidden by colour; MuPDF reports both as alpha 0, which color_threshold.py leaves out the same way.
 */
function otherColour(s: PdfSpan): boolean {
  return s.painted && (s.alpha ?? 1) > 0 && !nearWhite(s);
}

/**
 * Session 19, the second pass: only the spans of `others` (non-white text that reads as adversarial) that the
 * rendered page shows on a background of their own colour are kept, and those alone are joined and judged again, so
 * a visible line between two hidden ones never joins them. Without a rendered page nothing is judged hidden here:
 * against the assumed white page, text in another colour is visible.
 */
function otherColourThreats(
  page: PdfPageData,
  pageNum: number,
  others: LineHit[],
  judge: (span: PdfSpan) => Judged | null,
): ThreatItem[] {
  const hidden = new Map<PdfSpan, Judged>();
  for (const hit of others) {
    for (const span of hit.kept) {
      if (hidden.has(span)) continue;
      const j = judge(span);
      if (j !== null) hidden.set(span, j);
    }
  }
  if (hidden.size === 0) return [];
  const threats: ThreatItem[] = [];
  for (const cand of adversarialLines(page.onPageLines, (s: PdfSpan) => hidden.has(s), plainText(page))) {
    const judged = cand.kept.map((s) => hidden.get(s)).filter((j): j is Judged => j !== undefined);
    const first = judged[0];
    if (first === undefined) continue;
    const strong = cand.evidence !== undefined ? strongPart(cand, judged) : cand;
    if (strong === null) continue;
    const minEu = Math.min(...judged.map((h) => h.eu));
    threats.push({
      layer: 'color_threshold',
      severity: severity(minEu),
      location: { page: pageNum, bbox: strong.bbox },
      extracted_text: strong.phrase,
      details: { fg_rgb: [...first.span.color], bg_rgb: [first.bg[0], first.bg[1], first.bg[2]], euclidean: round2(minEu), ...(cand.evidence !== undefined && { evidence: cand.evidence }) },
    });
  }
  return threats;
}
