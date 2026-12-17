// Every text of a PDF page that a reader cannot see, whatever it says (the yellow level, Session 28).
//
// Stricter than the red layers about the hiding itself, because no wording backs it up: a text is taken only when the
// page proves it. The red layers may assume a white page when the background cannot be read; this one may not.
//   off the page, below 2 pt   geometry and size prove it (a Type 3 font hides its real size: not judged)
//   unshown                    not painted, next to transparent, or clipped away. Over a picture it may be the text layer
//                              of a scan: taken only when the picture shows nothing there
//   colour                     near-white with nothing painted under it on a page whose every paint is known: certain,
//                              no render. Otherwise the rendered page decides: nearly every pixel of the letter's own
//                              cell must blend with the text's colour. (A median is not enough: a white digit fills most
//                              of the small dark disc it stands in.)
//   covered                    a picture or fill painted later lies over it AND the rendered page does not show the letters
// A shadow (the same words drawn under their visible twin) is left out: the reader sees them.
import { hiddenBlocks, unionBbox } from './lines';
import { covers, unshownSpans } from './layers/regexKeyword';
import { nearWhite, overlaps, paintMayMatch } from './plain';
import type { PdfPageData, PdfSpan, Rect } from './extract';
import type { RegionProbe } from './render';
import type { HiddenItem, HiddenLayer } from '../schema';

const MIN_SIZE_PT = 2.0;
/** Share of a letter's cell that must blend with the text for the letter to be hidden there. */
const BLEND_MIN = 0.85;
/** Share of a span's letters that must be hidden. */
const HIDDEN_SHARE = 0.5;
/** Share of a covered span's letters that may still show. */
const SEEN_SHARE = 1 / 3;
const OPAQUE_MIN = 0.85;
/** ΔE from which a letter stands out, and the share of its cell its strokes fill: less is noise, more is a background. */
const STAND_OUT = 25;
const STROKES: readonly [number, number] = [0.02, 0.6];
/** A page with this many letters, this share of them under pictures, is a scan with its text layer beneath. */
const SCAN_MIN_GLYPHS = 200;
const SCAN_SHARE = 0.9;
/** A shadow lies on its twin: this share of its box. */
const SHADOW_OVERLAP = 0.6;

const blank = (s: PdfSpan): boolean => s.text.trim() === '';
const cellsOf = (s: PdfSpan): Rect[] => (s.cells.length > 0 ? s.cells : [s.ink]);

type Doubt = 'colour' | 'covered' | 'picture';

export interface Candidates {
  /** Hidden for certain, no render needed. */
  certain: Map<PdfSpan, HiddenLayer>;
  /** The rendered page must decide. */
  doubtful: Map<PdfSpan, Doubt>;
  /** The page is a scan and nothing but its text layer is in question. */
  scanOnly?: boolean;
}

/** Cheap and synchronous: what of the page may be hidden. Null when nothing is. */
export function hiddenCandidates(page: PdfPageData): Candidates | null {
  const certain = new Map<PdfSpan, HiddenLayer>();
  const doubtful = new Map<PdfSpan, Doubt>();
  const unshown = unshownSpans(page);
  const paint = opaquePaint(page);
  const scanned = isScan(page);
  for (const line of page.lines) {
    for (const s of line.spans) {
      if (s.annotation === true) continue; // its place on the page is not known (extract.ts)
      // `bbox` follows the baseline from left to right only; `ink` is right for any rotation. Both must be off the page.
      if (!overlaps(s.bbox, page.pageRect) && !overlaps(s.ink, page.pageRect)) certain.set(s, 'spatial');
      else if (unshown.has(s)) {
        // The text layer of a scan is written over its picture, or under it (OCRmyPDF).
        const scan = page.images.some((im) => lies(im, s));
        // Letters used as a clipping path show whatever is painted after them (a heading filled with a gradient).
        const filled = s.clips === true && (page.unreadPaint || [...page.images, ...page.fills].some((o) => o.opIndex > s.opIndex && overlaps(o.bbox, s.bbox)));
        if (filled && s.noFile === true) continue;
        if (unshown.get(s) === 'unpainted' && (scan || filled)) doubtful.set(s, 'picture');
        else certain.set(s, 'unshown');
      } else if (!s.painted || (s.alpha ?? 1) === 0) continue; // the text layer of a scan
      else if (Math.abs(s.size) < MIN_SIZE_PT && s.type3 !== true) certain.set(s, 'micro_font');
      else if (scanned && page.images.some((im) => im.opIndex > s.opIndex && lies(im, s))) doubtful.set(s, 'picture');
      else if (nearWhite(s) && s.outline === undefined && !page.unreadPaint && !paintUnder(page, s)) certain.set(s, 'color_threshold');
      else if (nearWhite(s) || paintMayMatch(page, s)) doubtful.set(s, 'colour');
      else if (paint.some((o) => o.opIndex > s.opIndex && lies(o, s))) doubtful.set(s, 'covered');
    }
  }
  const any = [...certain.keys(), ...doubtful.keys()].some((s) => !blank(s));
  if (!any) return null;
  const scanOnly = scanned && certain.size === 0 && [...doubtful.values()].every((d) => d === 'picture');
  return { certain, doubtful, ...(scanOnly && { scanOnly }) };
}

/** Whether `o` covers the span, however the text is turned. */
const lies = (o: { bbox: Rect }, s: PdfSpan): boolean => covers(o.bbox, s.ink) || covers(o.bbox, s.bbox);

const opaquePaint = (page: PdfPageData): { bbox: Rect; opIndex: number }[] => [...page.images, ...page.fills.filter((f) => f.alpha >= OPAQUE_MIN)];

/** A scan whose recognised text was painted and then covered by the picture: nearly the whole page lies under it. */
function isScan(page: PdfPageData): boolean {
  let all = 0;
  let under = 0;
  for (const s of page.onPageLines.flatMap((l) => l.spans)) {
    if (blank(s)) continue;
    all += s.glyphs.length;
    if (page.images.some((im) => im.opIndex > s.opIndex && lies(im, s))) under += s.glyphs.length;
  }
  return all >= SCAN_MIN_GLYPHS && under >= SCAN_SHARE * all;
}

/** Whether anything is painted under the span before it: then the page there may not be white. */
function paintUnder(page: PdfPageData, s: PdfSpan): boolean {
  const under = (o: { bbox: Rect; opIndex: number }): boolean => o.opIndex < s.opIndex && overlaps(o.bbox, s.ink);
  return page.images.some(under) || page.fills.some(under);
}

/** Whether the rendered page shows the letter: its strokes stand out from what is around them. */
function seen(probe: RegionProbe, cell: Rect, s: PdfSpan): boolean {
  const st = probe.inspect(cell, s.color);
  if (st === null) return true; // nothing to read there: no proof
  const gap = Math.hypot(st.bg[0] - s.color[0], st.bg[1] - s.color[1], st.bg[2] - s.color[2]);
  return gap >= STAND_OUT && st.glyphShare >= STROKES[0] && st.glyphShare <= STROKES[1];
}

function judge(probe: RegionProbe, paint: readonly { bbox: Rect; opIndex: number }[], s: PdfSpan, doubt: Doubt): HiddenLayer | null {
  if (doubt === 'picture') return probe.hidden(s.ink) ? 'unshown' : null;
  const cells = cellsOf(s);
  const blends = (fg: readonly [number, number, number]): boolean => {
    const enough = HIDDEN_SHARE * cells.length;
    let same = 0;
    for (const [i, c] of cells.entries()) {
      if (same + cells.length - i < enough) return false; // the letters left cannot change it
      if ((probe.blend(c, fg) ?? 0) >= BLEND_MIN) same++;
    }
    return same >= enough;
  };
  if (doubt === 'colour' && blends(s.color)) {
    // Letters in the page's colour with an outline in another are seen by the outline.
    return s.outline !== undefined && !blends(s.outline) && cells.some((c) => !probe.hidden(c)) ? null : 'color_threshold';
  }
  if (!paint.some((o) => o.opIndex > s.opIndex && lies(o, s))) return null;
  return cells.filter((c) => seen(probe, c, s)).length <= SEEN_SHARE * cells.length ? 'z_index' : null;
}

const letters = (text: string): string => text.replace(/[^\p{L}\p{N}]/gu, '');

/** Height (points) of the bands the visible text is filed in. */
const BAND = 20;

/** The visible text near a place, without going over the whole page for every hidden text. */
function visibleNear(page: PdfPageData, hidden: ReadonlyMap<PdfSpan, HiddenLayer>): (box: Rect) => PdfSpan[] {
  const top = page.pageRect[3];
  const band = (y: number): number => Math.floor(Math.max(page.pageRect[1], Math.min(top, y)) / BAND);
  const bands = new Map<number, PdfSpan[]>();
  for (const s of page.onPageLines.flatMap((l) => l.spans)) {
    if (hidden.has(s) || blank(s)) continue;
    for (let b = band(s.bbox[1]); b <= band(s.bbox[3]); b++) {
      const list = bands.get(b);
      if (list === undefined) bands.set(b, [s]);
      else list.push(s);
    }
  }
  return (box) => {
    const near = new Set<PdfSpan>();
    for (let b = band(box[1]); b <= band(box[3]); b++) for (const s of bands.get(b) ?? []) if (overlaps(s.bbox, box)) near.add(s);
    return [...near];
  };
}

/** The same words, visible, drawn over (nearly) the same place. */
function hasTwin(nearby: (box: Rect) => PdfSpan[], text: string, bbox: Rect): boolean {
  const said = letters(text);
  if (said === '') return false;
  const near = nearby(bbox);
  if (near.length === 0) return false;
  const u = unionBbox(near);
  const w = Math.min(u[2], bbox[2]) - Math.max(u[0], bbox[0]);
  const h = Math.min(u[3], bbox[3]) - Math.max(u[1], bbox[1]);
  if (w * h < SHADOW_OVERLAP * (bbox[2] - bbox[0]) * (bbox[3] - bbox[1])) return false;
  const twin = letters(near.map((s) => s.text).join(''));
  return twin === said || [...twin].sort().join('') === [...said].sort().join('');
}

/**
 * The page's hidden texts. `probe` is null when the page could not be rendered: what is certain is still reported, and
 * `complete` is false when something was left undecided. Text over a picture that could not be decoded is left out and
 * does not count as undecided: that is every scan in JPEG 2000 or JBIG2, and the red level judged it as before.
 */
export function hiddenTexts(page: PdfPageData, pageNum: number, found: Candidates, render: RegionProbe | null): { items: HiddenItem[]; complete: boolean } {
  const probe = render !== null && render.rendered ? render : null;
  const hidden = new Map(found.certain);
  const paint = opaquePaint(page);
  const overPicture = (s: PdfSpan): boolean => page.images.some((im) => overlaps(im.bbox, s.bbox) || overlaps(im.bbox, s.ink));
  for (const [s, doubt] of found.doubtful) {
    if (probe !== null && probe.missingPicture && overPicture(s)) continue; // white words on it may well be seen
    const layer = probe === null ? null : judge(probe, paint, s, doubt);
    if (layer !== null) hidden.set(s, layer);
  }
  const items: HiddenItem[] = [];
  const nearby = visibleNear(page, hidden);
  for (const block of hiddenBlocks(page.lines, (s) => hidden.has(s))) {
    if (hasTwin(nearby, block.text, block.bbox)) continue;
    const layers = [...new Set(block.spans.filter((s) => !blank(s)).map((s) => hidden.get(s) as HiddenLayer))];
    const layer = layers[0];
    if (layer === undefined || block.text === '') continue;
    items.push({
      layer,
      location: { page: pageNum, bbox: block.bbox },
      extracted_text: block.text,
      ...(layers.length > 1 && { details: { layers } }),
    });
  }
  return { items, complete: probe !== null || ![...found.doubtful.keys()].some((s) => !blank(s)) };
}
