// Session 21: what is painted under and over a page's text, and the text that is plainly shown.
// Mirrors legacy/engine/trapguard_engine/layers/_plain.py.
import { joinSpans } from '../aggregate';
import type { PdfPageData, PdfSpan, Rect } from './extract';

/** RGB Euclidean distance below which text does not stand out from its background. */
export const THRESHOLD = 25.0;
export const WHITE: [number, number, number] = [255, 255, 255];
/** Below this size (pt) text is not read at a glance: it vouches for nothing. */
const READABLE_PT = 4;
/** An object drawn over the text conceals it from this opacity and this share of the text (as z_index). */
const OPAQUE_MIN = 0.85;
const COVER_RATIO = 0.5;

export type Rgb = readonly [number, number, number];

export function distance(a: Rgb, b: Rgb): number {
  return Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
}


/** Near-white text: the first pass (the background is measured, a white page assumed when it cannot be). */
export function nearWhite(s: PdfSpan): boolean {
  return distance(s.color, WHITE) < THRESHOLD;
}

/** Whether two rectangles overlap (touching edges do not). */
export function overlaps(a: Rect, b: Rect): boolean {
  return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
}

/**
 * Session 19 pre-check, before any render: text in another colour can only be hidden by something painted under it,
 * an image or a fill. A span takes part in the second pass only when an image overlaps it, or a fill that is within
 * ΔE 25 of its colour or not opaque (blended, its painted colour is not its own). Black text on a plain page
 * never renders a page. Shadings and pattern fills are not read (`extract.ts`): text hidden on one is not judged here.
 */
export function paintMayMatch(page: PdfPageData, s: PdfSpan): boolean {
  if (page.images.some((im) => overlaps(im.bbox, s.bbox))) return true;
  return page.fills.some((f) => overlaps(f.bbox, s.bbox) && (f.alpha < 1 || distance(f.color, s.color) < THRESHOLD));
}

/** Whether a later fill or picture covers the span. `paint`: the page's pictures and opaque fills. */
function covered(paint: readonly { bbox: Rect; opIndex: number }[], s: PdfSpan): boolean {
  const [x0, y0, x1, y1] = s.bbox;
  const area = (x1 - x0) * (y1 - y0);
  return paint.some((o) => {
    const w = Math.min(x1, o.bbox[2]) - Math.max(x0, o.bbox[0]);
    const h = Math.min(y1, o.bbox[3]) - Math.max(y0, o.bbox[1]);
    return o.opIndex > s.opIndex && w > 0 && h > 0 && w * h >= COVER_RATIO * area;
  });
}

/**
 * The page's plainly shown text, read on the first call. The rules that clear a hidden requirement because the
 * assignment already says it (frames.ts, evidence.ts) must not take the word of text that another layer, or no layer,
 * would call hidden: the same trap hidden twice would vouch for itself (code review). So every span with any sign of
 * concealment is left out, judged without a render; text left out by mistake only keeps a finding.
 */
export function plainText(page: PdfPageData): () => string {
  return () => {
    const known = read.get(page);
    if (known !== undefined) return known;
    const text = readPlain(page);
    read.set(page, text);
    return text;
  };
}

/** One reading per page, shared by its layers: a pure function's result, not scan state. */
const read = new WeakMap<PdfPageData, string>();

function readPlain(page: PdfPageData): string {
  const paint = [...page.images, ...page.fills.filter((f) => f.alpha >= OPAQUE_MIN)];
  const plain = (s: PdfSpan): boolean =>
    s.painted &&
    (s.alpha ?? 1) >= 0.5 &&
    s.clipped !== true &&
    s.size >= READABLE_PT &&
    !nearWhite(s) &&
    overlaps(s.bbox, page.pageRect) &&
    !paintMayMatch(page, s) &&
    !covered(paint, s);
  return page.onPageLines.map((l) => joinSpans(l.spans.filter(plain)).direct).join('\n');
}
