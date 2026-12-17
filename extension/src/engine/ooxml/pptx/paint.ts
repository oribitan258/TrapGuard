// What is painted under and in a PPTX text run (step 6). Mirrors layers/_pptx_paint.py.
//
// A white run on a slide is concealed only when it does not stand out from what
// is really behind it, the same rule as the PDF (1b) and DOCX (5) background
// checks. Behind a run, bottom to top: the slide background (slide, else layout,
// else master; white when none), the master's and the layout's own shapes
// (unless showMasterSp="0" hides them), the slide's shapes drawn before this one,
// the shape's own fill, then the run's highlight.
//
// Every fill is read as a list of colours it may show (a gradient: its stops; a
// pattern: both colours), each with its alpha. A run counts as hidden at a point
// only when it is close to EVERY colour there. A fill we cannot read (a picture,
// a chart, a table cell styled only by its table style) makes that point UNKNOWN:
// never hidden. White text over a photo is ordinary slide design, and reading the
// photo's pixels is out of scope (a known limit).
//
// Colours resolve through the master's theme and colour map, overridden by the
// layout's and then the slide's p:clrMapOvr. Every colour is a float RGB triple
// computed the same way in both engines.
import { attr, childrenNamed, firstChild, firstDescendant, type XmlNode } from '../xml';
import { COLOR_NAMES, FILL_NAMES, WHITE, dmlColor, mix, schemeSlots, type Rgb, type Theme } from '../docx/color';
import { num, type Box, type PptxShape, type PptxSlide } from './model';

export interface Stop {
  rgb: Rgb;
  alpha: number;
}

/** What a fill paints: colours, nothing (null), or something we cannot read. */
export const UNKNOWN = 'unknown';
export type Fill = Stop[] | null | typeof UNKNOWN;
/** The colours a point may show, or UNKNOWN. */
export type Backdrop = Rgb[] | typeof UNKNOWN;

/** Most colours kept for one point; fewer colours only make "hidden" easier (toward detection). */
const MAX_COLORS = 64;
/** Most gradient stops read from one fill (the first ones). */
const MAX_STOPS = 16;
/**
 * Work budget of one presentation, in colour mixes. Past it, a point is judged on
 * the topmost opaque cover there, without mixing (topCover): a hostile deck of
 * thousands of overlapping translucent gradients cannot run the scan into its
 * 25 s deadline (code review).
 */
export const WORK_BUDGET = 2_000_000;

// ── theme + colour map ──────────────────────────────────────────────────────

const MAP_KEYS = ['bg1', 'tx1', 'bg2', 'tx2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
const MAP_DEFAULT: Record<string, string> = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' };

function mapOverride(root: XmlNode | undefined): XmlNode | undefined {
  const ovr = root !== undefined ? firstChild(root, 'p:clrMapOvr') : undefined;
  return ovr !== undefined ? firstChild(ovr, 'a:overrideClrMapping') : undefined;
}

/** The slide's theme: the master theme's slots plus its colour map (layout, then slide override). */
export function slideTheme(s: PptxSlide): Theme {
  const slots = schemeSlots(s.theme ?? undefined);
  const maps = [s.master !== null ? firstChild(s.master.root, 'p:clrMap') : undefined, mapOverride(s.layout?.root), mapOverride(s.slide)];
  const theme: Record<string, Rgb> = { ...slots };
  for (const key of MAP_KEYS) {
    let slot = MAP_DEFAULT[key] ?? key;
    for (const m of maps) {
      const v = m !== undefined ? attr(m, key) : undefined;
      if (v !== undefined && Object.hasOwn(slots, v)) slot = v;
    }
    if (Object.hasOwn(slots, slot)) theme[key] = slots[slot] as Rgb;
  }
  return theme;
}

// ── fills ───────────────────────────────────────────────────────────────────

function colorOf(parent: XmlNode | undefined, theme: Theme): Stop | null {
  const el = parent?.children.find((c) => COLOR_NAMES.has(c.name));
  if (el === undefined) return null;
  const c = dmlColor(el, theme);
  return c === null ? null : { rgb: c.rgb, alpha: c.alpha };
}

export interface FillCtx {
  /** Colour mixes left for this presentation (shared, counts down). */
  budget: { left: number };
  /** The slide's background fill, painted by a shape with useBgFill="1". */
  background: Fill;
  theme: Theme;
  /** a:theme root, for the fill style lists a style reference points to. */
  themeRoot: XmlNode | null;
  /** Fill elements of the enclosing groups, innermost first (a:grpFill). */
  groupFills: XmlNode[];
}

/** A fill element (a:noFill, a:solidFill, a:gradFill, a:pattFill, a:blipFill, a:grpFill). */
export function fillOf(fill: XmlNode, ctx: FillCtx, depth = 0): Fill {
  if (fill.name === 'a:noFill') return null;
  if (fill.name === 'a:solidFill') {
    const c = colorOf(fill, ctx.theme);
    return c === null ? UNKNOWN : [c];
  }
  if (fill.name === 'a:gradFill') {
    const gsLst = firstChild(fill, 'a:gsLst');
    const stops = gsLst !== undefined ? childrenNamed(gsLst, 'a:gs').slice(0, MAX_STOPS).map((g) => colorOf(g, ctx.theme)) : [];
    if (stops.length === 0 || stops.some((s) => s === null)) return UNKNOWN;
    return stops as Stop[];
  }
  if (fill.name === 'a:pattFill') {
    const fg = colorOf(firstChild(fill, 'a:fgClr'), ctx.theme);
    const bg = colorOf(firstChild(fill, 'a:bgClr'), ctx.theme);
    return fg === null || bg === null ? UNKNOWN : [fg, bg];
  }
  if (fill.name === 'a:grpFill') {
    const [outer, ...rest] = ctx.groupFills;
    if (outer === undefined || depth > 32) return null;
    return fillOf(outer, { ...ctx, groupFills: rest }, depth + 1);
  }
  return UNKNOWN; // a:blipFill and anything else
}

/**
 * A style reference (a:fillRef / a:bgRef): idx 0 is no fill, 1-999 the theme's
 * fill style list, 1001+ its background fill style list; "phClr" there is the
 * reference's own colour. A style we cannot find paints the reference colour.
 */
function refFill(ref: XmlNode, ctx: FillCtx): Fill {
  const raw = attr(ref, 'idx') ?? '0';
  if (!/^-?[0-9]+$/.test(raw) || Number(raw) === 0) return null;
  const idx = Number(raw);
  const own = colorOf(ref, ctx.theme);
  const fmt = ctx.themeRoot !== null ? firstDescendant(ctx.themeRoot, 'a:fmtScheme') : undefined;
  const list = fmt !== undefined ? firstChild(fmt, idx >= 1001 ? 'a:bgFillStyleLst' : 'a:fillStyleLst') : undefined;
  const styles = list !== undefined ? list.children.filter((c) => FILL_NAMES.has(c.name)) : [];
  const style = styles[idx >= 1001 ? idx - 1001 : idx - 1];
  if (style === undefined) return own === null ? UNKNOWN : [own];
  const theme: Record<string, Rgb> = { ...ctx.theme };
  if (own !== null) theme['phClr'] = own.rgb;
  return fillOf(style, { ...ctx, theme });
}

/** A shape's own fill: spPr's fill element, else its style's a:fillRef; undefined when it has neither. */
function ownFill(shape: PptxShape, ctx: FillCtx): Fill | undefined {
  const node = shape.node;
  const useBg = attr(node, 'useBgFill');
  // security review; no background anywhere is PowerPoint's default white (code review)
  if (node.name === 'p:sp' && (useBg === '1' || useBg === 'true')) return ctx.background ?? [{ rgb: WHITE, alpha: 1 }];
  if (node.name === 'p:pic') return UNKNOWN;
  if (node.name === 'p:graphicFrame') return UNKNOWN; // chart, diagram, table: not read as a backdrop
  if (node.name === 'p:cxnSp' || node.name === 'p:contentPart') return null; // lines, ink: no area
  const spPr = firstChild(node, 'p:spPr');
  const fill = spPr?.children.find((c) => FILL_NAMES.has(c.name));
  const fctx = { ...ctx, groupFills: shape.groupFills };
  if (fill !== undefined) return fillOf(fill, fctx);
  const style = firstChild(node, 'p:style');
  const ref = style !== undefined ? firstChild(style, 'a:fillRef') : undefined;
  return ref !== undefined ? refFill(ref, fctx) : undefined;
}

/**
 * The fill of a shape, as drawn on its slide: its own, else (a placeholder) the
 * matching layout placeholder's, else the master's; else none (code review: a
 * title bar filled by the template is dark behind a white title).
 */
export function shapeFill(s: PptxSlide | null, shape: PptxShape, ctx: FillCtx): Fill {
  const own = ownFill(shape, ctx);
  if (own !== undefined) return own;
  const ph = s !== null ? phOf(shape.node) : null;
  if (s === null || ph === null) return null;
  for (const part of [s.layout, s.master]) {
    const m = part !== null ? matchPh(part.shapes, ph) : undefined;
    const f = m !== undefined ? ownFill(m, ctx) : undefined;
    if (f !== undefined) return f;
  }
  return null;
}

/** The slide's background: its own, else its layout's, else its master's; none (white) when absent. */
export function slideBackground(s: PptxSlide, ctx: FillCtx): Fill {
  for (const root of [s.slide, s.layout?.root, s.master?.root]) {
    const f = partBackground(root, ctx);
    if (f !== undefined) return f;
  }
  return null;
}

/** The background of a slide-like part (p:cSld/p:bg), or undefined when it has none. */
function partBackground(root: XmlNode | undefined, ctx: FillCtx): Fill | undefined {
  const cSld = root !== undefined ? firstChild(root, 'p:cSld') : undefined;
  const bg = cSld !== undefined ? firstChild(cSld, 'p:bg') : undefined;
  if (bg === undefined) return undefined;
  const bgPr = firstChild(bg, 'p:bgPr');
  if (bgPr !== undefined) {
    const fill = bgPr.children.find((c) => FILL_NAMES.has(c.name));
    return fill !== undefined ? fillOf(fill, ctx) : undefined;
  }
  const ref = firstChild(bg, 'p:bgRef');
  return ref !== undefined ? refFill(ref, ctx) : undefined;
}

/** `fill` painted over `under`; the colour mixes it costs are taken from `budget`. */
export function compose(under: Backdrop, fill: Fill, budget?: { left: number }): Backdrop {
  if (fill === null) return under;
  if (fill === UNKNOWN) return UNKNOWN;
  if (budget !== undefined) budget.left -= Math.max(1, fill.length * (under === UNKNOWN ? 1 : under.length));
  const out: Rgb[] = [];
  for (const s of fill) {
    if (s.alpha >= 1) out.push(s.rgb);
    else if (under === UNKNOWN) return UNKNOWN;
    else if (s.alpha <= 0) out.push(...under.slice(0, MAX_COLORS - out.length));
    else for (const u of under.slice(0, MAX_COLORS - out.length)) out.push(mix(u, s.rgb, s.alpha));
    if (out.length >= MAX_COLORS) break;
  }
  return out.slice(0, MAX_COLORS);
}

// ── the stack under a shape ─────────────────────────────────────────────────

const isPlaceholder = (shape: PptxShape): boolean => {
  const nv = shape.node.children.find((c) => c.name.startsWith('p:nv'));
  const nvPr = nv !== undefined ? firstChild(nv, 'p:nvPr') : undefined;
  return nvPr !== undefined && firstChild(nvPr, 'p:ph') !== undefined;
};

export interface Layer {
  box: Box;
  fill: Fill;
}

export interface SlideStack {
  base: Backdrop;
  /** The master's and layout's own shapes (their placeholders are templates, not drawn). */
  template: Layer[];
  /** One entry per slide shape, in drawing order; null when it has no box. */
  shapes: (Layer | null)[];
}

/**
 * Everything that can be painted on a slide, read once per slide: the backdrop,
 * the template shapes, and every slide shape's box and fill (a placeholder's
 * box and fill as inherited from its layout or master).
 */
export function slideStack(s: PptxSlide, ctx: FillCtx): SlideStack {
  const slideHides = attr(s.slide, 'showMasterSp') === '0';
  const layoutHides = s.layout !== null && attr(s.layout.root, 'showMasterSp') === '0';
  const base = compose([WHITE], ctx.background);
  const template: Layer[] = [];
  const add = (shape: PptxShape): void => {
    const l = shape.box !== null ? layerOf(null, shape, shape.box, ctx) : null;
    if (l !== null) template.push(l);
  };
  if (!slideHides && !layoutHides && s.master !== null) s.master.shapes.filter((sh) => !isPlaceholder(sh)).forEach(add);
  if (!slideHides && s.layout !== null) s.layout.shapes.filter((sh) => !isPlaceholder(sh)).forEach(add);
  const shapes = s.shapes.map((sh) => {
    const box = inheritedBox(s, sh);
    return box !== null ? layerOf(s, sh, box, ctx) : null;
  });
  return { base, template, shapes };
}

function geometry(node: XmlNode): string | null | undefined {
  const spPr = firstChild(node, 'p:spPr');
  if (spPr === undefined) return undefined;
  if (firstChild(spPr, 'a:custGeom') !== undefined) return null;
  const prst = firstChild(spPr, 'a:prstGeom');
  return prst !== undefined ? (attr(prst, 'prst') ?? null) : undefined;
}

/** Preset shapes that paint no area (lines, connectors, an arc). */
const NO_AREA = /^(line|lineInv|straightConnector1|bentConnector[2-5]|curvedConnector[2-5]|arc)$/;
/** Preset shapes whose fill covers (all but the corners of) their box. */
const FULL_BOX = new Set(['rect', 'roundRect']);

type Cover = 'fill' | 'unknown' | 'none';

/**
 * How a shape paints behind later shapes (security review, then code review):
 * a rectangle (or rounded rectangle), a picture, a chart or table paints its
 * box with its fill. A hidden shape, an alternate branch, a line or a connector
 * paints nothing. Any other outline (a free-form, an ellipse, a triangle) or a
 * shape with no geometry paints part of its box: where it is filled it counts
 * as UNKNOWN, never hidden and never a false alert (like a picture). A
 * placeholder with no geometry of its own takes its layout's, else its master's.
 */
function coverOf(s: PptxSlide | null, shape: PptxShape): Cover {
  if (shape.hidden || shape.alternate) return 'none';
  const node = shape.node;
  if (node.name === 'p:graphicFrame' || node.name === 'p:pic') return 'fill';
  if (node.name !== 'p:sp') return 'none';
  let geom = geometry(node);
  const ph = s !== null && geom === undefined ? phOf(node) : null;
  if (s !== null && ph !== null) {
    for (const part of [s.layout, s.master]) {
      const m = part !== null ? matchPh(part.shapes, ph) : undefined;
      const g = m !== undefined ? geometry(m.node) : undefined;
      if (g !== undefined) {
        geom = g;
        break;
      }
    }
  }
  if (geom === undefined || geom === null) return 'unknown';
  if (NO_AREA.test(geom)) return 'none';
  return FULL_BOX.has(geom) ? 'fill' : 'unknown';
}

function layerOf(s: PptxSlide | null, shape: PptxShape, box: Box, ctx: FillCtx): Layer | null {
  const cover = coverOf(s, shape);
  if (cover === 'none') return null;
  const fill = shapeFill(s, shape, ctx);
  return { box, fill: cover === 'unknown' && fill !== null ? UNKNOWN : fill };
}

const inside = (b: Box, x: number, y: number): boolean => x >= b.x && x <= b.x + b.cx && y >= b.y && y <= b.y + b.cy;

/**
 * The colours at (x, y) under slide shape number `index`, before its own fill:
 * the template shapes and the slide's earlier shapes that cover the point. Once
 * the presentation's work budget is spent, the slide background alone.
 */
export function backdropAt(stack: SlideStack, index: number, x: number, y: number, budget: { left: number }): Backdrop {
  const total = stack.template.length + Math.min(index, stack.shapes.length);
  const at = (i: number): Layer | null | undefined =>
    i < stack.template.length ? stack.template[i] : stack.shapes[i - stack.template.length];
  let out = stack.base;
  for (let i = 0; i < total; i++) {
    if (budget.left <= 0) return topCover(at, total, x, y, stack.base);
    const l = at(i);
    if (l === null || l === undefined || !inside(l.box, x, y)) continue;
    out = compose(out, l.fill, budget);
  }
  return out;
}

/** Layers topCover looks at, from the top, before it gives up (code review: bounded work). */
const TOP_SCAN = 256;

/**
 * Past the work budget: the topmost cover at (x, y) that hides everything under
 * it (every colour opaque), or one we cannot read; translucent covers are
 * skipped; the slide background when there is none. No mixing (security review:
 * a spent budget must not make a white box on a dark slide count as dark). It
 * looks at most TOP_SCAN layers; past them the point is UNKNOWN.
 */
function topCover(at: (i: number) => Layer | null | undefined, total: number, x: number, y: number, base: Backdrop): Backdrop {
  const last = Math.max(0, total - TOP_SCAN);
  for (let i = total - 1; i >= last; i--) {
    const l = at(i);
    if (l === null || l === undefined || l.fill === null || !inside(l.box, x, y)) continue;
    if (l.fill === UNKNOWN) return UNKNOWN;
    if (l.fill.every((st) => st.alpha >= 1)) return l.fill.map((st) => st.rgb);
  }
  return last > 0 ? UNKNOWN : base; // too many layers to look through: an unread point, never hidden
}

// ── text colour ─────────────────────────────────────────────────────────────

/** The fill element of a run-property node (a:rPr / a:defRPr / a:endParaRPr). */
const textFillEl = (rPr: XmlNode | undefined): XmlNode | undefined => rPr?.children.find((c) => FILL_NAMES.has(c.name));

/** The colours a run's glyphs paint, or UNKNOWN; an unfilled glyph with no outline paints nothing. */
export function textPaint(fillParent: XmlNode, ctx: FillCtx): Stop[] | typeof UNKNOWN {
  const el = textFillEl(fillParent) as XmlNode;
  if (el.name === 'a:noFill') {
    // An outline still draws the letters.
    const ln = firstChild(fillParent, 'a:ln');
    const lnFill = ln?.children.find((c) => FILL_NAMES.has(c.name));
    if (lnFill === undefined || lnFill.name === 'a:noFill') return [{ rgb: WHITE, alpha: 0 }];
    const f = fillOf(lnFill, ctx);
    return f === null ? [{ rgb: WHITE, alpha: 0 }] : f;
  }
  // A group fill that names no group paints nothing we can read (code review).
  if (el.name === 'a:grpFill' && ctx.groupFills.length === 0) return UNKNOWN;
  const f = fillOf(el, ctx);
  return f === null ? [{ rgb: WHITE, alpha: 0 }] : f;
}

function lvlProps(listStyle: XmlNode | undefined, lvl: number): XmlNode | undefined {
  const p = listStyle !== undefined ? firstChild(listStyle, `a:lvl${lvl + 1}pPr`) : undefined;
  return p !== undefined ? firstChild(p, 'a:defRPr') : undefined;
}

interface Ph {
  type: string;
  idx: string;
}

function phOf(shape: XmlNode): Ph | null {
  const nv = shape.children.find((c) => c.name.startsWith('p:nv'));
  const nvPr = nv !== undefined ? firstChild(nv, 'p:nvPr') : undefined;
  const ph = nvPr !== undefined ? firstChild(nvPr, 'p:ph') : undefined;
  if (ph === undefined) return null;
  return { type: attr(ph, 'type') ?? 'obj', idx: attr(ph, 'idx') ?? '0' };
}

/** The layout or master placeholder a slide placeholder inherits from. */
function matchPh(shapes: PptxShape[], ph: Ph): PptxShape | undefined {
  const withPh = shapes.map((sh) => ({ sh, ph: phOf(sh.node) })).filter((e) => e.ph !== null) as { sh: PptxShape; ph: Ph }[];
  const byIdx = ph.idx !== '0' ? withPh.find((e) => e.ph.idx === ph.idx) : undefined;
  const byType = withPh.find((e) => e.ph.type === ph.type);
  return (byIdx ?? byType)?.sh;
}

const TITLE_TYPES = new Set(['title', 'ctrTitle']);
const BODY_TYPES = new Set(['body', 'subTitle', 'obj']);

/** The list styles a slide shape's text inherits from, nearest first. */
export function inheritedStyles(s: PptxSlide, shape: PptxShape, defaultTextStyle: XmlNode | null): {
  lists: XmlNode[];
  fontRef: XmlNode | undefined;
} {
  const lists: XmlNode[] = [];
  const ph = phOf(shape.node);
  const lst = (sh: PptxShape | undefined): void => {
    const body = sh !== undefined ? firstChild(sh.node, 'p:txBody') : undefined;
    const l = body !== undefined ? firstChild(body, 'a:lstStyle') : undefined;
    if (l !== undefined) lists.push(l);
  };
  if (ph !== null) {
    if (s.layout !== null) lst(matchPh(s.layout.shapes, ph));
    if (s.master !== null) {
      lst(matchPh(s.master.shapes, ph));
      const tx = firstChild(s.master.root, 'p:txStyles');
      const name = TITLE_TYPES.has(ph.type) ? 'p:titleStyle' : BODY_TYPES.has(ph.type) ? 'p:bodyStyle' : 'p:otherStyle';
      const st = tx !== undefined ? firstChild(tx, name) : undefined;
      if (st !== undefined) lists.push(st);
    }
    return { lists, fontRef: undefined };
  }
  const style = firstChild(shape.node, 'p:style');
  const fontRef = style !== undefined ? firstChild(style, 'a:fontRef') : undefined;
  if (defaultTextStyle !== null) lists.push(defaultTextStyle);
  return { lists, fontRef };
}

/** The a:bodyPr of a shape's text, then its layout's and master's placeholder's (nearest first). */
export function bodyProps(s: PptxSlide, shape: PptxShape): XmlNode[] {
  const out: XmlNode[] = [];
  const add = (node: XmlNode | undefined): void => {
    const txBody = node !== undefined ? firstChild(node, 'p:txBody') : undefined;
    const bodyPr = txBody !== undefined ? firstChild(txBody, 'a:bodyPr') : undefined;
    if (bodyPr !== undefined) out.push(bodyPr);
  };
  add(shape.node);
  const ph = phOf(shape.node);
  if (ph !== null) for (const part of [s.layout, s.master]) if (part !== null) add(matchPh(part.shapes, ph)?.node);
  return out;
}

/** A placeholder with no box of its own takes its layout's, else its master's. */
export function inheritedBox(s: PptxSlide, shape: PptxShape): Box | null {
  if (shape.box !== null) return shape.box;
  const ph = phOf(shape.node);
  if (ph === null) return null;
  return (s.layout !== null ? matchPh(s.layout.shapes, ph)?.box : null) ?? (s.master !== null ? matchPh(s.master.shapes, ph)?.box : null) ?? null;
}

/**
 * The run properties that apply to a run, nearest first: its own, its paragraph's default, then its list level in
 * the body's own list style and in `lists`.
 */
function textProps(rPr: XmlNode | undefined, p: XmlNode, own: XmlNode | undefined, lists: XmlNode[]): (XmlNode | undefined)[] {
  const pPr = firstChild(p, 'a:pPr');
  const lvl = num(pPr, 'lvl') ?? 0;
  const lvlNum = lvl >= 0 && lvl <= 8 ? lvl : 0;
  return [
    rPr,
    pPr !== undefined ? firstChild(pPr, 'a:defRPr') : undefined,
    lvlProps(own, lvlNum),
    ...lists.map((l) => lvlProps(l, lvlNum)),
  ];
}

const DEFAULT_SZ = 1800; // hundredths of a point
const FIT_NAMES = new Set(['a:noAutofit', 'a:normAutofit', 'a:spAutoFit']);
const SCALE_RE = /^\+?0*(?:([0-9]{1,9})|([0-9]{1,9}(?:\.[0-9]{1,9})?)%)$/;

/**
 * Session 22: the autofit scale PowerPoint draws a text box at (a:normAutofit fontScale, in thousandths of a
 * percent or as "62.5%"): the nearest autofit choice among the shape's, the layout's and the master's body
 * properties. 1 when there is none.
 */
export function fontScale(s: PptxSlide, shape: PptxShape): number {
  for (const bodyPr of bodyProps(s, shape)) {
    const fit = bodyPr.children.find((c) => FIT_NAMES.has(c.name));
    if (fit === undefined) continue;
    const raw = fit.name === 'a:normAutofit' ? attr(fit, 'fontScale') : undefined;
    const m = raw !== undefined ? SCALE_RE.exec(raw.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, '')) : null;
    if (m === null) return 1;
    return m[1] !== undefined ? Number(m[1]) / 100000 : Number(m[2]) / 100;
  }
  return 1;
}

/**
 * Session 22: the size a run is drawn at, in points. A table style sets no size, so a table cell inherits the
 * presentation's default too. A group's scale does not change its text.
 */
export function runSize(rPr: XmlNode | undefined, p: XmlNode, own: XmlNode | undefined, inherited: { lists: XmlNode[] }, scale: number): number {
  for (const src of textProps(rPr, p, own, inherited.lists)) {
    const sz = num(src, 'sz');
    if (sz !== null) return (sz * scale) / 100;
  }
  return (DEFAULT_SZ * scale) / 100;
}

/**
 * The paint of run properties `rPr` in paragraph `p` of a text body with list
 * style `own`: the run's fill, else the paragraph's default run properties, else
 * the list styles (own, then inherited), else the shape style's font colour,
 * else tx1.
 * Session 19: in a table cell (`tableCell`) the table style colours the text
 * (a:tcTxStyle, above the presentation's default text style), and it is not
 * read. A run with no colour of its own there (run, paragraph or the cell's own
 * list style) is UNKNOWN, never an inherited list colour or tx1.
 */
export function runPaint(
  rPr: XmlNode | undefined,
  p: XmlNode,
  own: XmlNode | undefined,
  inherited: { lists: XmlNode[]; fontRef: XmlNode | undefined },
  ctx: FillCtx,
  tableCell = false,
): Stop[] | typeof UNKNOWN {
  for (const src of textProps(rPr, p, own, tableCell ? [] : inherited.lists)) if (textFillEl(src) !== undefined) return textPaint(src as XmlNode, ctx);
  if (tableCell) return UNKNOWN;
  const ref = inherited.fontRef !== undefined ? colorOf(inherited.fontRef, ctx.theme) : null;
  if (ref !== null) return [ref];
  const tx1 = ctx.theme['tx1'];
  return tx1 !== undefined ? [{ rgb: tx1, alpha: 1 }] : UNKNOWN;
}

/** The run's highlight (a:highlight), painted right behind its glyphs. */
export function highlightOf(rPr: XmlNode | undefined, ctx: FillCtx): Fill {
  const hl = rPr !== undefined ? firstChild(rPr, 'a:highlight') : undefined;
  if (hl === undefined) return null;
  const c = colorOf(hl, ctx.theme);
  return c === null ? UNKNOWN : [c];
}
