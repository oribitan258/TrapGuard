// Text on a slide that does not stand out from what is behind it (step 6; layer
// id kept: white_on_white), and text drawn below 2 pt (session 22: tiny_font, as
// in DOCX). Mirrors layers/pptx_white.py.
//
// Candidate: a run in ANY colour (session 19: before, only runs whose every colour
// was within ΔE 25 of white, or (nearly) transparent, were candidates). Hidden at a
// point: the glyph colour, at its alpha, is within ΔE 25 of EVERY colour painted
// there (paint.ts); a point we cannot read never is. A point outside the slide
// shows nothing: it counts as hidden only for near-white or transparent text (as
// before), never for other colours, which are hidden here by a colour match alone
// (position is off_slide's evidence, not this layer's).
// The run is concealed when at least 3 of 5 points of its box are hidden (the
// centre and the four quarter points); a shape with no box is judged at one
// point, its own fill over the slide background. Runs are then joined per shape
// (../../join.ts): one shape is one story, its paragraphs numbered in order.
//
// Not judged by colour: table cells with no fill of their own (their table style
// paints them: not read). Not judged at all: merged-away cells, text in charts or
// diagrams.
//
// Tiny text: the size the run is drawn at (paint.ts `runSize`: the run, its
// paragraph, its list level in the shape, layout, master and presentation, times the autofit
// scale) is below 2 pt. Size alone is never a finding: the text must ask something
// of a model (tinySlideText.ts), because slides are full of credits, labels and
// rules for students. White text is judged first, exactly as before; a second join
// then reads white and tiny runs together, so a sentence that mixes the tricks is whole.
import type { HiddenItem, Severity, ThreatItem } from '../../../schema';
import { concealedTexts, joinConcealed, type Mark, type RunMarks } from '../../join';
import { pyRound } from '../../round';
import { TINY_THRESHOLD_PT } from '../../docx/layers/tinyFont';
import { WHITE, distance, rgbInts, type Rgb } from '../../docx/color';
import { attr, childrenNamed, firstChild, type XmlNode } from '../../xml';
import { isAdversarial } from '../../../keywords';
import { isTinySlideInstruction } from '../../../tinySlideText';
import { isOffSlide, isOutside } from './offSlide';
import { num, type Box, type PptxPresentation, type PptxShape, type PptxSlide } from '../model';
import {
  UNKNOWN,
  backdropAt,
  compose,
  fillOf,
  fontScale,
  highlightOf,
  inheritedBox,
  inheritedStyles,
  runPaint,
  runSize,
  shapeFill,
  bodyProps,
  slideBackground,
  slideStack,
  slideTheme,
  WORK_BUDGET,
  type Backdrop,
  type Fill,
  type FillCtx,
  type Stop,
} from '../paint';

const WHITE_THRESHOLD = 25.0;
const HIDDEN_POINTS = 3;

interface PptxRun {
  /** As drawn; null for a line break. */
  sizePt: number | null;
  text: string;
  mark: Mark | null;
}

const OFF = 'off';
type Point = Backdrop | typeof OFF;

const EMU_PER_PT = 12700;
const DEFAULT_SZ = 1800; // hundredths of a point
const LINE = 1.2;
const CHAR_EM = 0.6; // a wide average character width, in ems: overestimates the lines
const MARGIN = 1.5;

/** The first value of `name` among the body properties, nearest first. */
function bodyAttr(props: XmlNode[], name: string): string | undefined {
  for (const p of props) {
    const v = attr(p, name);
    if (v !== undefined) return v;
  }
  return undefined;
}

function bodyNum(props: XmlNode[], name: string, dflt: number): number {
  for (const p of props) {
    const v = num(p, name);
    if (v !== null) return v;
  }
  return dflt;
}

/** Spacing given as a:spcPts (hundredths of a point) or a:spcPct (thousandths of a percent of `line`), in EMU. */
function spacing(pPr: XmlNode | undefined, tag: string, line: number): number | null {
  const el = pPr !== undefined ? firstChild(pPr, tag) : undefined;
  if (el === undefined) return null;
  const pts = num(firstChild(el, 'a:spcPts'), 'val');
  if (pts !== null) return (pts / 100) * EMU_PER_PT;
  const pct = num(firstChild(el, 'a:spcPct'), 'val');
  return pct !== null ? (pct / 100000) * line : null;
}

/**
 * Where a text box's lines are drawn (security review, then code review): the
 * box minus its insets, then a band as tall as its lines, placed by the anchor
 * (top, middle, bottom). A tall box over two backgrounds is judged where its
 * text is, not across the whole box. Per paragraph: its largest size × 1.2 per
 * line (or its own line spacing), the lines it wraps to (a wide 0.6 em per
 * character), its space before and after; then a margin of half again for what
 * is inherited and not read. When the size of some text is not written on its
 * run, or the text is vertical, the estimate is not trusted and the whole inner
 * box is judged. Tables and other shapes: the whole box.
 */
function textBand(s: PptxSlide, shape: PptxShape, box: Box): Box {
  if (shape.node.name !== 'p:sp') return box;
  const props = bodyProps(s, shape);
  const l = bodyNum(props, 'lIns', 91440);
  const r = bodyNum(props, 'rIns', 91440);
  const t = bodyNum(props, 'tIns', 45720);
  const b = bodyNum(props, 'bIns', 45720);
  const innerX = box.cx - l - r > 0 ? box.x + l : box.x;
  const innerCx = box.cx - l - r > 0 ? box.cx - l - r : box.cx;
  const innerY = box.cy - t - b > 0 ? box.y + t : box.y;
  const innerCy = box.cy - t - b > 0 ? box.cy - t - b : box.cy;
  const inner = { x: innerX, y: innerY, cx: innerCx, cy: innerCy };
  const vert = bodyAttr(props, 'vert');
  if (vert !== undefined && vert !== 'horz') return inner;
  const wraps = bodyAttr(props, 'wrap') !== 'none';
  const txBody = firstChild(shape.node, 'p:txBody');
  let height = 0;
  for (const p of txBody !== undefined ? childrenNamed(txBody, 'a:p') : []) {
    let sz = 0;
    let chars = 0;
    for (const c of p.children) {
      if (c.name !== 'a:r' && c.name !== 'a:fld') continue;
      const text = childrenNamed(c, 'a:t').map((x) => x.text).join('');
      const v = num(firstChild(c, 'a:rPr'), 'sz');
      if (v === null && text.trim() !== '') return inner; // size inherited: not read
      if (v !== null && v > sz) sz = v;
      chars += text.length;
    }
    const pt = (sz > 0 ? sz : DEFAULT_SZ) / 100;
    const breaks = childrenNamed(p, 'a:br').length;
    const wrapped = wraps && innerCx > 0 ? Math.max(0, Math.ceil((chars * pt * CHAR_EM * EMU_PER_PT) / innerCx) - 1) : 0;
    const pPr = firstChild(p, 'a:pPr');
    const natural = pt * LINE * EMU_PER_PT;
    const line = spacing(pPr, 'a:lnSpc', natural) ?? natural;
    height += (1 + breaks + wrapped) * line + (spacing(pPr, 'a:spcBef', natural) ?? 0) + (spacing(pPr, 'a:spcAft', natural) ?? 0);
  }
  height *= MARGIN;
  const band = innerCy > 0 ? Math.min(innerCy, height) : height;
  const anchor = bodyAttr(props, 'anchor') ?? 't';
  const y = anchor === 'ctr' ? innerY + (innerCy - band) / 2 : anchor === 'b' ? innerY + innerCy - band : innerY;
  return { x: innerX, y, cx: innerCx, cy: band };
}

/** Sample points of a box: centre, then the four quarter points. */
function points(box: Box): [number, number][] {
  const at = (fx: number, fy: number): [number, number] => [box.x + box.cx * fx, box.y + box.cy * fy];
  return [at(0.5, 0.5), at(0.25, 0.25), at(0.75, 0.25), at(0.25, 0.75), at(0.75, 0.75)];
}

/** How far the glyphs stand out at one point: the largest alpha-weighted ΔE, or null if visible/unknown. */
function standOut(paint: Stop[], point: Point, offHidden: boolean): number | null {
  if (point === OFF) return offHidden ? 0 : null;
  if (point === UNKNOWN) return null;
  let worst = 0;
  for (const t of paint) for (const b of point) worst = Math.max(worst, t.alpha * distance(t.rgb, b));
  return worst < WHITE_THRESHOLD ? worst : null;
}

function mark(paint: Stop[] | typeof UNKNOWN, pts: Point[]): Mark | null {
  if (paint === UNKNOWN) return null;
  const white = paint.every((t) => t.alpha < 0.1 || distance(t.rgb, WHITE) < WHITE_THRESHOLD);
  const hidden = pts.map((p) => standOut(paint, p, white)).filter((d): d is number => d !== null);
  if (hidden.length < Math.min(HIDDEN_POINTS, pts.length)) return null;
  const delta = Math.max(...hidden);
  const details: Record<string, unknown> = { rgb: rgbInts((paint[0] as Stop).rgb), euclidean: pyRound(delta, 2) };
  const first = pts.find((p): p is Rgb[] => p !== OFF && p !== UNKNOWN);
  if (first !== undefined) details['bg_rgb'] = rgbInts(first[0] as Rgb);
  const severity: Severity = delta < 10.0 ? 'high' : 'medium';
  return { severity, details };
}

interface Body {
  txBody: XmlNode;
  /** The fill behind this body inside the shape: the shape's fill, or a table cell's. */
  fill: Fill;
  /** A table cell: its text colour may come from the table style, which is not read (`runPaint`). */
  table: boolean;
}

/** Text bodies of a shape with the fill each one sits on. */
function bodies(s: PptxSlide, shape: PptxShape, ctx: FillCtx): Body[] {
  const node = shape.node;
  if (node.name === 'p:sp') {
    const txBody = firstChild(node, 'p:txBody');
    return txBody !== undefined ? [{ txBody, fill: shapeFill(s, shape, ctx), table: false }] : [];
  }
  if (node.name !== 'p:graphicFrame') return [];
  const graphic = firstChild(node, 'a:graphic');
  const data = graphic !== undefined ? firstChild(graphic, 'a:graphicData') : undefined;
  const tbl = data !== undefined ? firstChild(data, 'a:tbl') : undefined;
  if (tbl === undefined) return [];
  const out: Body[] = [];
  for (const tr of childrenNamed(tbl, 'a:tr')) {
    for (const tc of childrenNamed(tr, 'a:tc')) {
      if (attr(tc, 'hMerge') === '1' || attr(tc, 'vMerge') === '1') continue;
      const txBody = firstChild(tc, 'a:txBody');
      if (txBody === undefined) continue;
      const tcPr = firstChild(tc, 'a:tcPr');
      const f = tcPr?.children.find((c) => c.name === 'a:noFill' || c.name === 'a:solidFill' || c.name === 'a:gradFill' || c.name === 'a:pattFill' || c.name === 'a:blipFill' || c.name === 'a:grpFill');
      out.push({ txBody, fill: f !== undefined ? fillOf(f, { ...ctx, groupFills: shape.groupFills }) : UNKNOWN, table: true });
    }
  }
  return out;
}

/** Runs of one paragraph: a:r and a:fld with their text; a:br as a blank. */
function runsOf(p: XmlNode): { node: XmlNode; text: string }[] {
  const out: { node: XmlNode; text: string }[] = [];
  for (const c of p.children) {
    if (c.name === 'a:r' || c.name === 'a:fld') {
      out.push({ node: c, text: childrenNamed(c, 'a:t').map((t) => t.text).join('') });
    } else if (c.name === 'a:br') out.push({ node: c, text: '\v' });
  }
  return out;
}

/** What scanWhiteSlides found besides its threats. */
export interface SlideExtras {
  /** Every concealed text, whatever it says (the yellow level, review.ts). */
  hidden: HiddenItem[];
  /** A slide could not be judged; the findings of the others stand. */
  failed: boolean;
}

export function scanWhiteSlides(pres: PptxPresentation, skip: ReadonlySet<PptxShape>, extras?: SlideExtras): ThreatItem[] {
  const out: ThreatItem[] = [];
  const budget = { left: WORK_BUDGET };
  pres.slides.forEach((s, slideIdx) => {
    try {
      out.push(...scanSlide(pres, s, slideIdx + 1, skip, budget, extras));
    } catch {
      if (extras !== undefined) extras.failed = true;
    }
  });
  if (extras !== undefined && budget.left <= 0) extras.failed = true; // backgrounds were no longer read
  return out;
}

/** Text below this size (points) is not read at a glance: it vouches for nothing. */
const READABLE_PT = 4.0;

const isTiny = (r: PptxRun): boolean => r.sizePt !== null && r.sizePt < TINY_THRESHOLD_PT;

function marksOf(r: PptxRun): RunMarks {
  const marks: RunMarks = {};
  if (r.mark !== null) marks.white_on_white = r.mark;
  if (r.sizePt !== null && isTiny(r)) marks.tiny_font = { severity: 'high', details: { size_pt: pyRound(r.sizePt, 4) } };
  return marks;
}

const readable = (r: PptxRun): boolean => r.mark === null && (r.sizePt === null || r.sizePt >= READABLE_PT);

interface SlideParagraph {
  runs: PptxRun[];
  location: Record<string, unknown>;
  story: string;
}

/** The runs with no sign of concealment, off-slide shapes left out: what may clear a requirement (frames.ts). */
const plainRuns = (pres: PptxPresentation, s: PptxSlide, paragraphs: SlideParagraph[]): string =>
  paragraphs
    .filter((p) => !isOffSlide(s.shapes[Number(p.story)] as PptxShape, pres.size))
    .map((p) => p.runs.filter(readable).map((r) => r.text).join(''))
    .join('\n');

/** The slide's plainly shown text. `budget` is shared by the deck; when it runs out nothing is vouched for. */
export function shownText(pres: PptxPresentation, s: PptxSlide, budget: { left: number }): string {
  if (budget.left <= 0) return '';
  try {
    const text = plainRuns(pres, s, slideParagraphs(pres, s, 0, new Set(), budget));
    return budget.left > 0 ? text : '';
  } catch {
    return '';
  }
}

function scanSlide(
  pres: PptxPresentation,
  s: PptxSlide,
  slideNum: number,
  skip: ReadonlySet<PptxShape>,
  budget: { left: number },
  extras?: SlideExtras,
): ThreatItem[] {
  const paragraphs = slideParagraphs(pres, s, slideNum, skip, budget);
  if (extras !== undefined) {
    try {
      const inside = paragraphs.filter((p) => !isOutside(s.shapes[Number(p.story)] as PptxShape, pres.size));
      extras.hidden.push(...concealedTexts(inside, marksOf, ['white_on_white', 'tiny_font']));
    } catch {
      extras.failed = true;
    }
  }
  const plain = budget.left > 0 ? plainRuns(pres, s, paragraphs) : '';
  const white = joinConcealed(paragraphs, marksOf, ['white_on_white'], plain);
  if (!paragraphs.some((p) => p.runs.some(isTiny))) return white;
  const both = joinConcealed(paragraphs, marksOf, ['white_on_white', 'tiny_font'], plain, asksHidden);
  // A white finding that the joined reading shows whole is reported once, whole.
  return [...white.filter((w) => !both.some((b) => covers(b, w))), ...both];
}

/** A sentence that is partly white keeps the rule for white text: the card shows it whole. */
const asksHidden = (text: string, shown: string, hidden: RunMarks[]): boolean =>
  (hidden.some((m) => m.white_on_white !== undefined) && isAdversarial(text, shown)) || isTinySlideInstruction(text, shown);

/** `b` shows all of `w`: in one paragraph, `w` may lack the tiny words between its white ones. */
function covers(b: ThreatItem, w: ThreatItem): boolean {
  const same = (k: string): boolean => b.location[k] === w.location[k];
  if (b.layer !== w.layer || !same('slide') || !same('shape_id')) return false;
  if (b.extracted_text.includes(w.extracted_text)) return true;
  if (!same('paragraph')) return false;
  let at = 0;
  for (const c of w.extracted_text) {
    if (c === ' ') continue;
    const i = b.extracted_text.indexOf(c, at);
    if (i < 0) return false;
    at = i + c.length;
  }
  return true;
}

function slideParagraphs(
  pres: PptxPresentation,
  s: PptxSlide,
  slideNum: number,
  skip: ReadonlySet<PptxShape>,
  budget: { left: number },
): SlideParagraph[] {
  const theme = slideTheme(s);
  const ctx: FillCtx = { budget, background: null, theme, themeRoot: s.theme, groupFills: [] };
  ctx.background = slideBackground(s, ctx);
  const stack = slideStack(s, ctx);
  const paragraphs: SlideParagraph[] = [];
  const size = pres.size;
  s.shapes.forEach((shape, index) => {
    if (skip.has(shape) || shape.hidden || shape.text === null) return; // hidden: hiddenShape.ts
    const all = bodies(s, shape, ctx);
    if (all.length === 0) return;
    const box = inheritedBox(s, shape);
    const pts: [number, number][] = box !== null ? points(textBand(s, shape, box)) : [];
    const under: Point[] =
      box !== null
        ? pts.map(([x, y]) => (size !== null && (x < 0 || y < 0 || x > size.cx || y > size.cy) ? OFF : backdropAt(stack, index, x, y, budget)))
        : [stack.base];
    const inherited = inheritedStyles(s, shape, pres.defaultTextStyle);
    const sctx: FillCtx = { ...ctx, groupFills: shape.groupFills }; // a run's a:grpFill is its group's fill
    const scale = fontScale(s, shape);
    let paraNum = 0;
    for (const body of all) {
      const own = firstChild(body.txBody, 'a:lstStyle');
      const behind = under.map((u) => (u === OFF ? OFF : compose(u, body.fill)));
      for (const p of childrenNamed(body.txBody, 'a:p')) {
        paraNum += 1;
        const runs: PptxRun[] = runsOf(p).map(({ node, text }) => {
          if (node.name === 'a:br') return { text, mark: null, sizePt: null };
          const rPr = firstChild(node, 'a:rPr');
          const hl = highlightOf(rPr, sctx);
          const at = behind.map((u) => (u === OFF ? OFF : compose(u, hl)));
          return { text, mark: mark(runPaint(rPr, p, own, inherited, sctx, body.table), at), sizePt: runSize(rPr, p, own, inherited, scale) };
        });
        paragraphs.push({
          runs,
          location: { slide: slideNum, shape_id: shape.shapeId, paragraph: paraNum },
          story: String(index),
        });
      }
    }
  });
  return paragraphs;
}
