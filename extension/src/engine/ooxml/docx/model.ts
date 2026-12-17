// DOCX document model (step 5). Mirrors layers/_docx_story.py.
//
// Run properties keep the python-docx semantics the oracle was ported from
// (Run.text, Font.hidden, Font.size, the raw `w:rPr/w:color`). What changed in
// step 5 is WHICH paragraphs and runs are read, and what is behind each run:
//
// - every story: the body, tables at any depth, text boxes (DrawingML and VML),
//   content controls, and the header, footer, footnote and endnote parts;
// - every run of a paragraph, also inside hyperlinks, tracked insertions,
//   content controls and fields (python-docx `Paragraph.runs` reads only direct
//   `w:r` children);
// - `mc:AlternateContent`: the Choice branch, and the Fallback branch too when
//   its text differs (a reader that takes the Fallback would see other text);
// - the background behind each run (see color.ts).
//
// A body paragraph keeps the number it had before step 5 when the body has no
// content controls: `paragraph` counts the body's own paragraphs in order.
import { attr, firstChild, parseXml, type XmlNode } from '../xml';
import {
  STANDS_OUT,
  WHITE,
  distance,
  highlightColor,
  hexRgb,
  isUnfilled,
  paint,
  runColor,
  shapeFill,
  shdColor,
  vmlFill,
  wordThemeColor,
  type Painted,
  type Rgb,
  type Shd,
  type Theme,
} from './color';
import { Flow, bestSeen, isColours, mayShow, someHides, shapeGradient, vmlGradient, wholeGround, type Gradient, type Ground } from './gradient';
import { NO_STYLES, tableLook, type Styles } from './styles';

export interface DocxRun {
  /** python-docx Run.text — inner-content elements mapped to their text. */
  text: string;
  /** python-docx Font.hidden (`w:rPr/w:vanish` OnOff) — null if unset. */
  hidden: boolean | null;
  /** Font size in points (`w:rPr/w:sz` half-points / 2) — null if unset. */
  sizePt: number | null;
  /** Raw `w:rPr/w:color/@w:val` — or null. */
  colorVal: string | null;
  /** The colour Word paints: the theme colour when `w:themeColor` names one we can read, else `w:val`. */
  colorRgb: Rgb | null;
  /** What is drawn behind the run, or null for nothing (a plain white page); of a gradient, the colour that shows it best. */
  bg: Rgb | null;
  /** The box is seen through, and something other than the page under it could make the run show. */
  bgClear: 'gradient' | 'fill' | null;
  /** Another colour that can be behind the run hides it: that it shows is not proven. */
  bgMixed: boolean;
}

export type DocxLocation = Record<string, number | string>;

export interface DocxParagraph {
  runs: DocxRun[];
  /** Where the paragraph is; a finding adds `run`. */
  location: DocxLocation;
  /** Paragraphs with the same key follow each other in one story (body, cell, text box). */
  story: string;
  /** In a text box, also in a table there (whose location names only the table). */
  boxed?: boolean;
  /** In a text box that paints no fill, or one seen through: the page shows through it. */
  unfilledBox?: boolean;
  /** The alternative versions it is part of. */
  path: Path;
  /** The shape whose text box it is in. */
  shape?: XmlNode | undefined;
}

/** The branch taken in each `mc:AlternateContent` around a node. Two branches of one are never shown together. */
export type Path = readonly (readonly [ac: XmlNode, branch: number])[];
const TOP: Path = [];
const apart = (a: Path, b: Path): boolean => a.some(([ac, i]) => b.some(([other, j]) => ac === other && i !== j));

// ST_OnOff per python-docx: absent attr → True (OptionalAttribute default);
// present → True only for exactly "1"/"true"/"on" (CASE-SENSITIVE), False for
// "0"/"false"/"off". A non-canonical value makes python-docx RAISE (→ the file
// scans as 'error', fail-open → allowed); we map it to False (not hidden →
// non-infected → also allowed), so the gate outcome matches and we never raise a
// false-positive block on a malformed attribute.
const ON_VALUES = new Set(['1', 'true', 'on']);

function onOff(node: XmlNode): boolean {
  const val = attr(node, 'w:val');
  if (val === undefined) return true;
  return ON_VALUES.has(val);
}

// ST_HpsMeasure.convert_from_xml: a value containing 'm'/'n'/'p' is a universal
// measure ("1pt", "2mm"); otherwise Pt(int(str)/2). python-docx `int()` rejects
// non-integers (e.g. "3.0") → the file errors (fail-open). We return null for
// anything python-docx wouldn't cleanly turn into a size (→ layer skips → also
// fail-open), and the real numeric/universal cases byte-match.
const UNIVERSAL_EMU_PER_UNIT: Record<string, number> = {
  mm: 36000,
  cm: 360000,
  in: 914400,
  pt: 12700,
  pc: 152400,
  pi: 152400,
};
const EMU_PER_PT = 12700;

function sizePtFromVal(szVal: string): number | null {
  if (/[mnp]/.test(szVal)) {
    const unit = szVal.slice(-2);
    const mult = UNIVERSAL_EMU_PER_UNIT[unit];
    if (mult === undefined) return null;
    const quantity = Number(szVal.slice(0, -2));
    if (!Number.isFinite(quantity)) return null;
    const emu = Math.round(quantity * mult); // Python int(round(...))
    return emu / EMU_PER_PT;
  }
  if (!/^[0-9]+$/.test(szVal)) return null; // int() would raise on non-integer
  return Number(szVal) / 2;
}

/** Run.text: concat of `w:br|w:cr|w:noBreakHyphen|w:ptab|w:t|w:tab` in order. */
function runText(r: XmlNode): string {
  let out = '';
  for (const c of r.children) {
    switch (c.name) {
      case 'w:t':
        out += c.text;
        break;
      case 'w:tab':
      case 'w:ptab':
        out += '\t';
        break;
      case 'w:cr':
        out += '\n';
        break;
      case 'w:br': {
        // CT_Br: textWrapping (default) → "\n"; page/column → "".
        const type = attr(c, 'w:type') ?? 'textWrapping';
        out += type === 'textWrapping' ? '\n' : '';
        break;
      }
      case 'w:noBreakHyphen':
        out += '-';
        break;
      default:
        break;
    }
  }
  return out;
}

function parseRun(r: XmlNode, behind: Ground, theme: Theme): DocxRun {
  const rPr = firstChild(r, 'w:rPr');
  let hidden: boolean | null = null;
  let sizePt: number | null = null;
  let colorVal: string | null = null;
  let colorRgb: Rgb | null = null;
  let own: Rgb | null = null;
  if (rPr !== undefined) {
    const vanish = firstChild(rPr, 'w:vanish');
    if (vanish !== undefined) hidden = onOff(vanish);

    const sz = firstChild(rPr, 'w:sz');
    const szVal = sz !== undefined ? attr(sz, 'w:val') : undefined;
    if (szVal !== undefined) sizePt = sizePtFromVal(szVal);

    const color = firstChild(rPr, 'w:color');
    if (color !== undefined) {
      colorVal = attr(color, 'w:val') ?? null;
      colorRgb = runColor(color, theme);
    }

    // The highlight is drawn over the run's own shading.
    own = highlightColor(firstChild(rPr, 'w:highlight')) ?? paint(shdColor(firstChild(rPr, 'w:shd'), theme));
  }
  const bg = own ?? bestSeen(behind, colorRgb);
  const colours = own === null && isColours(behind) ? behind : null;
  const bgClear = colours === null || colorRgb === null || !mayShow(colours, colorRgb) ? null : colours.gradient ? 'gradient' : 'fill';
  const bgMixed = colours !== null && colorRgb !== null && someHides(colours, colorRgb);
  return { text: runText(r), hidden, sizePt, colorVal, colorRgb, bg, bgClear, bgMixed };
}

/**
 * The branches of `mc:AlternateContent`: every `mc:Choice`, then `mc:Fallback`.
 * Which one Word shows depends on its `Requires` namespaces, and another reader
 * may take another, so each is read as an alternative (security review: a
 * renderer can skip the first Choice). Numbering is aligned across branches and
 * identical findings are reported once (conceal.ts).
 */
function branches(ac: XmlNode): XmlNode[] {
  return ac.children.filter((c) => c.name === 'mc:Choice' || c.name === 'mc:Fallback');
}

/** Most alternatives of one paragraph that are read as separate variants. */
const MAX_VARIANTS = 8;

interface PartCtx {
  part: string | null;
  theme: Theme;
  styles: Styles;
  page: Rgb | null;
  tables: number;
  textboxes: number;
  out: DocxParagraph[];
}

interface StoryCtx {
  /** Location of the container (table cell, text box), without `paragraph`. */
  base: DocxLocation;
  story: string;
  /** Background of the container, or null to fall back to the page. */
  bg: Ground;
  /** In a box with a gradient: what is behind each paragraph in turn. */
  flow: Flow | null;
  paragraphs: number;
  /** In a text box, also in a table there. */
  boxed: boolean;
  unfilled: boolean;
  shape?: XmlNode | undefined;
  path: Path;
}

function newStory(base: DocxLocation, story: string, bg: Ground, path: Path): StoryCtx {
  return { base, story, bg, flow: null, paragraphs: 0, boxed: false, unfilled: false, path };
}

/** What the shape around a text box paints. */
interface Fill {
  solid: Painted | null;
  gradient: Gradient | null;
  unfilled: boolean;
  shape?: XmlNode;
  /** Its size is the one it states: not so in a group, or when the size is a share of the page. */
  sized: boolean;
}

const NO_FILL: Fill = { solid: null, gradient: null, unfilled: false, sized: true };
const GROUPS = new Set(['wpg:wgp', 'wpg:grpSp', 'wpc:wpc', 'v:group']);

/** Whether a drawing is sized as a share of the page (`wp14:sizeRelH` / `wp14:sizeRelV`). */
const relative = (c: XmlNode): boolean => c.children.some((x) => /^wp14:sizeRel[HV]$/.test(x.name) && x.children.some((v) => v.text.trim() !== '0'));

/** A text box found inside a paragraph, read after the paragraph. */
interface PendingBox {
  content: XmlNode;
  fill: Fill;
  /** Number of the box within its paragraph, the same in every branch of an AlternateContent. */
  slot: number;
  /** Which branch path it came from ('' outside any AlternateContent). */
  alt: string;
  path: Path;
}

/** Running box number within a paragraph. */
interface Slots {
  n: number;
}

/** Collect the text boxes under `node` (not inside another text box). */
function findBoxes(node: XmlNode, ctx: PartCtx, fill: Fill, out: PendingBox[], slots: Slots, alt: string, path: Path): void {
  const under = ctx.page ?? WHITE;
  for (const c of node.children) {
    if (c.name === 'w:txbxContent') {
      out.push({ content: c, fill, slot: slots.n++, alt, path });
    } else if (c.name === 'mc:AlternateContent') {
      const first = slots.n;
      let last = first;
      branches(c).forEach((b, i) => {
        slots.n = first;
        findBoxes(b, ctx, fill, out, slots, i === 0 ? alt : `${alt}/${i}`, [...path, [c, i]]);
        last = Math.max(last, slots.n);
      });
      slots.n = last;
    } else if (c.name === 'wps:wsp') {
      const gradient = shapeGradient(c, ctx.theme, under, fill.sized);
      findBoxes(c, ctx, { ...fill, solid: shapeFill(c, ctx.theme, under), gradient, unfilled: isUnfilled(c), shape: c }, out, slots, alt, path);
    } else if (c.name.startsWith('v:') && firstChild(c, 'v:textbox') !== undefined) {
      const gradient = vmlGradient(c, under, fill.sized);
      findBoxes(c, ctx, { ...fill, solid: vmlFill(c, under), gradient, unfilled: isUnfilled(c), shape: c }, out, slots, alt, path);
    } else {
      findBoxes(c, ctx, GROUPS.has(c.name) || relative(c) ? { ...fill, sized: false } : fill, out, slots, alt, path);
    }
  }
}

/** A paragraph's runs in order; an inline AlternateContent holds one sequence per branch. */
type RunSeq = ({ run: DocxRun } | { alts: RunSeq[] })[];

/** Runs of a paragraph in order, at any depth, and the text boxes they hold. */
function collectRuns(
  node: XmlNode,
  behind: Ground,
  ctx: PartCtx,
  seq: RunSeq,
  boxes: PendingBox[],
  slots: Slots,
  alt: string,
  path: Path,
): void {
  for (const c of node.children) {
    if (c.name === 'w:pPr' || c.name === 'w:p') continue;
    if (c.name === 'w:r') {
      seq.push({ run: parseRun(c, behind, ctx.theme) });
      findBoxes(c, ctx, NO_FILL, boxes, slots, alt, path);
    } else if (c.name === 'mc:AlternateContent') {
      const first = slots.n;
      let last = first;
      const alts: RunSeq[] = [];
      branches(c).forEach((b, i) => {
        slots.n = first;
        const sub: RunSeq = [];
        collectRuns(b, behind, ctx, sub, boxes, slots, i === 0 ? alt : `${alt}/${i}`, [...path, [c, i]]);
        alts.push(sub);
        last = Math.max(last, slots.n);
      });
      slots.n = last;
      if (alts.length > 0) seq.push({ alts });
    } else if (c.name === 'w:txbxContent') {
      boxes.push({ content: c, fill: NO_FILL, slot: slots.n++, alt, path });
    } else {
      collectRuns(c, behind, ctx, seq, boxes, slots, alt, path);
    }
  }
}

/** How many variants a run sequence has: the most branches of any AlternateContent in it. */
function variantCount(seq: RunSeq): number {
  let n = 1;
  for (const item of seq) {
    if ('alts' in item) {
      n = Math.max(n, item.alts.length);
      for (const a of item.alts) n = Math.max(n, variantCount(a));
    }
  }
  return Math.min(n, MAX_VARIANTS);
}

/** Variant v: every AlternateContent takes its branch v (its last branch when it has fewer). */
function variantRuns(seq: RunSeq, v: number, out: DocxRun[] = []): DocxRun[] {
  for (const item of seq) {
    if ('run' in item) out.push(item.run);
    else {
      const branch = item.alts[Math.min(v, item.alts.length - 1)];
      if (branch !== undefined) variantRuns(branch, v, out);
    }
  }
  return out;
}

function readParagraph(p: XmlNode, story: StoryCtx, ctx: PartCtx): void {
  story.paragraphs++;
  const pPr = firstChild(p, 'w:pPr');
  const pStyle = pPr !== undefined ? firstChild(pPr, 'w:pStyle') : undefined;
  // Direct shading overrides the style's, also when it is "No Color".
  const direct = shdColor(pPr !== undefined ? firstChild(pPr, 'w:shd') : undefined, ctx.theme);
  const shd = direct ?? ctx.styles.paragraph(pStyle !== undefined ? attr(pStyle, 'w:val') : undefined);
  const place = story.flow?.next(p); // also for a shaded paragraph: it takes its room
  const behind = paint(shd) ?? place ?? story.bg ?? ctx.page;
  const seq: RunSeq = [];
  const boxes: PendingBox[] = [];
  const slots: Slots = { n: 0 };
  collectRuns(p, behind, ctx, seq, boxes, slots, '', story.path);
  const location: DocxLocation = { ...story.base, paragraph: story.paragraphs };
  if (ctx.part !== null) location['part'] = ctx.part;
  // Variant 0 continues the story; the others are alternatives read on their own
  // (their own story key, so a block never mixes two branches).
  const variants = variantCount(seq);
  for (let v = 0; v < variants; v++) {
    ctx.out.push({ runs: variantRuns(seq, v), location, story: v === 0 ? story.story : `${story.story}#alt${v}`, path: story.path, ...(story.boxed && { boxed: true, shape: story.shape }), ...(story.unfilled && { unfilledBox: true }) });
  }
  const base = ctx.textboxes;
  // A box in a dark cell or paragraph may have that behind it, not the page.
  const onPage = behind === null || (!isColours(behind) && distance(behind, WHITE) < STANDS_OUT);
  for (const box of boxes) {
    const k = base + box.slot + 1;
    const key = `${ctx.part ?? 'body'}:textbox${k}${box.alt === '' ? '' : `#alt${box.alt}`}`;
    const { solid, gradient, unfilled, shape } = box.fill;
    const bg = gradient !== null ? wholeGround(gradient) : solid !== null && solid.sway > 0 ? { any: [solid], gradient: false } : (solid?.rgb ?? null);
    // Through a see-through box the page shows too, or whatever else lies there.
    const through = onPage && (unfilled || (gradient?.stops.some(([, c]) => c.sway > 0) ?? (solid !== null && solid.sway > 0)));
    readStory(box.content, { ...newStory({ textbox: k }, key, bg, box.path), boxed: true, unfilled: through, shape, flow: gradient !== null ? new Flow(gradient, ctx.styles.ordinary) : null }, ctx);
  }
  ctx.textboxes = Math.max(ctx.textboxes, base + slots.n);
}

/** Rows of a table (also inside content controls), each with its cells (likewise). */
function tableRows(tbl: XmlNode): { tr: XmlNode; cells: XmlNode[] }[] {
  const rows: { tr: XmlNode; cells: XmlNode[] }[] = [];
  const cellsOf = (node: XmlNode, out: XmlNode[]): void => {
    for (const c of node.children) {
      if (c.name === 'w:tc') out.push(c);
      else if (c.name !== 'w:trPr' && c.name !== 'w:tblPrEx') cellsOf(c, out);
    }
  };
  const rowsOf = (node: XmlNode): void => {
    for (const c of node.children) {
      if (c.name === 'w:tr') {
        const cells: XmlNode[] = [];
        cellsOf(c, cells);
        rows.push({ tr: c, cells });
      } else if (c.name !== 'w:tblPr' && c.name !== 'w:tblGrid') {
        rowsOf(c);
      }
    }
  };
  rowsOf(tbl);
  return rows;
}

/**
 * A cell's background, highest first: the cell's own shading, the row's
 * exception shading, the table style's shading for that cell, the table's own
 * shading, the table style's table shading, then what is around the table.
 */
function readTable(tbl: XmlNode, story: StoryCtx, ctx: PartCtx): void {
  story.flow?.lose();
  ctx.tables++;
  const t = ctx.tables;
  const tblPr = firstChild(tbl, 'w:tblPr');
  const styleEl = tblPr !== undefined ? firstChild(tblPr, 'w:tblStyle') : undefined;
  const styleId = styleEl !== undefined ? attr(styleEl, 'w:val') : undefined;
  const look = tableLook(tblPr);
  const tableShd = shdColor(tblPr !== undefined ? firstChild(tblPr, 'w:shd') : undefined, ctx.theme) ?? ctx.styles.table(styleId);
  const tableBg = paint(tableShd) ?? story.bg;
  const rows = tableRows(tbl);
  rows.forEach(({ tr, cells }, ri) => {
    const row = ri + 1;
    const ex = firstChild(tr, 'w:tblPrEx');
    const rowShd = shdColor(ex !== undefined ? firstChild(ex, 'w:shd') : undefined, ctx.theme);
    cells.forEach((tc, ci) => {
      const cell = ci + 1;
      const tcPr = firstChild(tc, 'w:tcPr');
      const pos = { row: ri, rows: rows.length, col: ci, cols: cells.length, look };
      // The first shading set decides, also when it is "No Color" (then the table shows).
      const cellShd: Shd =
        shdColor(tcPr !== undefined ? firstChild(tcPr, 'w:shd') : undefined, ctx.theme) ??
        rowShd ??
        ctx.styles.cell(styleId, pos);
      const cellBg = paint(cellShd) ?? tableBg;
      // One story per table, so rule 3 joins hidden words across its cells.
      readStory(tc, { ...newStory({ table: t, row, cell }, `${ctx.part ?? 'body'}:table${t}`, cellBg, story.path), boxed: story.boxed, unfilled: story.unfilled, shape: story.shape }, ctx);
    });
  });
}

function readStory(node: XmlNode, story: StoryCtx, ctx: PartCtx): void {
  for (const c of node.children) {
    if (c.name === 'w:p') readParagraph(c, story, ctx);
    else if (c.name === 'w:tbl') readTable(c, story, ctx);
    else if (c.name === 'mc:AlternateContent') readAlternatives(c, story, ctx);
    else if (c.name !== 'w:sectPr' && c.name !== 'w:tcPr') readStory(c, story, ctx);
  }
}

/**
 * A story-level AlternateContent: each branch from the same paragraph, table and
 * text-box numbers; branches after the first under their own story key.
 */
function readAlternatives(ac: XmlNode, story: StoryCtx, ctx: PartCtx): void {
  story.flow?.lose();
  const { path } = story;
  const start = { paragraphs: story.paragraphs, tables: ctx.tables, textboxes: ctx.textboxes };
  const end = { ...start };
  branches(ac).forEach((b, i) => {
    story.paragraphs = start.paragraphs;
    ctx.tables = start.tables;
    ctx.textboxes = start.textboxes;
    const branchStory = i === 0 ? story : { ...story, story: `${story.story}#alt${i}` };
    branchStory.path = [...path, [ac, i]];
    readStory(b, branchStory, ctx);
    if (branchStory !== story) story.paragraphs = branchStory.paragraphs;
    end.paragraphs = Math.max(end.paragraphs, story.paragraphs);
    end.tables = Math.max(end.tables, ctx.tables);
    end.textboxes = Math.max(end.textboxes, ctx.textboxes);
  });
  story.path = path;
  story.paragraphs = end.paragraphs;
  ctx.tables = end.tables;
  ctx.textboxes = end.textboxes;
}

/** Page colour: `w:background` (its theme colour first), shown only when settings turn it on. */
export function pageColor(
  documentRoot: XmlNode | undefined,
  settingsRoot: XmlNode | undefined,
  theme: Theme = {},
): Rgb | null {
  if (documentRoot === undefined || settingsRoot === undefined) return null;
  const shown = firstChild(settingsRoot, 'w:displayBackgroundShape');
  if (shown === undefined || !onOff(shown)) return null;
  const bg = firstChild(documentRoot, 'w:background');
  if (bg === undefined) return null;
  const tc = wordThemeColor(bg, 'themeColor', theme);
  return tc !== undefined ? tc : hexRgb(attr(bg, 'w:color'));
}

/** The widest thing (points) that could lie behind a text: behind any text box, and behind the body's own paragraphs. */
export interface Backdrops { box: number; body: number }

/** Below this height (points) a thing anchored at the top of a header ends above the body. */
const ABOVE_BODY_PT = 90;

const points = (style: string, name: string): number => {
  const m = new RegExp(`(?:^|;)\\s*${name}:\\s*(-?[\\d.]+)pt`, 'i').exec(style);
  return m === null ? NaN : Number(m[1]);
};

/**
 * Floating pictures, charts and filled shapes. White text with no background of its own is proven hidden only when
 * nothing wide enough lies behind it (a cover page sets its title over a photograph). A shape filled near-white hides
 * white text as the page does. In the body only what is anchored behind the text counts, in a header or footer
 * everything: Word paints those under the body, unless they end above it (a letterhead). A text watermark paints only
 * its letters. The other version of the same box (an `mc:AlternateContent` branch) is never behind a text, nor is the
 * shape that holds it: give the text's path and shape.
 */
export function backdrops(parts: readonly PartInput[], theme: Theme): (path: Path, own?: XmlNode) => Backdrops {
  const found: (Backdrops & { path: Path; shape: XmlNode })[] = [];
  const near = (c: Painted): boolean => distance(c.rgb, WHITE) < STANDS_OUT;
  const light = (c: Painted | null, g: Gradient | null): boolean => (c !== null ? near(c) : g !== null && g.stops.every(([, s]) => near(s)));
  for (const { part, root } of parts) {
    const margin = part !== null;
    const walk = (node: XmlNode, at: Backdrops | null, path: Path): void => {
      if (node.name === 'mc:AlternateContent') {
        branches(node).forEach((b, i) => walk(b, at, [...path, [node, i]]));
        return;
      }
      for (const c of node.children) {
        let place = at;
        if (c.name === 'wp:anchor') {
          const extent = firstChild(c, 'wp:extent');
          const size = (k: string): number => Number((extent && attr(extent, k)) ?? NaN) / EMU_PER_PT;
          const width = size('cx') || Infinity;
          const pos = firstChild(c, 'wp:positionV');
          const offset = pos && pos.children.find((x) => x.name === 'wp:posOffset');
          const bottom = size('cy') + Math.max(0, Number(offset?.text ?? 0) / EMU_PER_PT);
          const under = margin ? !(part.startsWith('header') && bottom <= ABOVE_BODY_PT) : /^(1|true|on)$/.test(attr(c, 'behindDoc') ?? '');
          place = { box: width, body: under ? width : 0 };
        } else if (c.name.startsWith('v:') && at === null) {
          const style = attr(c, 'style') ?? '';
          if (/position:\s*absolute/i.test(style)) {
            const width = points(style, 'width') || Infinity;
            const top = Math.max(0, points(style, 'margin-top') || 0);
            const under = margin ? !(part.startsWith('header') && top + points(style, 'height') <= ABOVE_BODY_PT) : /z-index:\s*-/i.test(style);
            place = { box: width, body: under ? width : 0 };
          }
        }
        const paints =
          place !== null &&
          (c.name === 'pic:pic' ||
            (c.name === 'a:graphicData' && !c.children.some((g) => /^(?:wp[sgc]|pic):/.test(g.name))) ||
            (c.name === 'wps:wsp' && !isUnfilled(c) && !light(shapeFill(c, theme, WHITE), shapeGradient(c, theme, WHITE, false))) ||
            (/^v:(?!group|shapetype)/.test(c.name) && attr(c, 'style') !== undefined && firstChild(c, 'v:textpath') === undefined && (firstChild(c, 'v:imagedata') !== undefined || (!isUnfilled(c) && !light(vmlFill(c, WHITE), vmlGradient(c, WHITE, false))))));
        if (paints && place !== null) found.push({ ...place, path, shape: c });
        walk(c, place, path);
      }
    };
    if (root !== undefined) walk(root, null, TOP);
  }
  // The widest first, and one answer per version: a document can hold thousands of shapes and of texts.
  const byBox = [...found].sort((a, b) => b.box - a.box);
  const byBody = [...found].sort((a, b) => b.body - a.body);
  const known = new Map<XmlNode | undefined, Map<Path, Backdrops>>();
  return (path, own) => {
    const here = known.get(own) ?? new Map<Path, Backdrops>();
    known.set(own, here);
    const before = here.get(path);
    if (before !== undefined) return before;
    const behind = (b: { path: Path; shape: XmlNode }): boolean => b.shape !== own && !apart(b.path, path);
    const now = { box: byBox.find(behind)?.box ?? 0, body: byBody.find(behind)?.body ?? 0 };
    here.set(path, now);
    return now;
  };
}

/** The extensions a shape can ask for (`Requires`), as Word knows them. */
const SHAPE_NS = new Map([
  ['wps', 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape'],
  ['wpg', 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup'],
  ['wpc', 'http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas'],
]);

/** For each `mc:AlternateContent`, the branch Word shows, when that is certain: a first Choice that asks only for shapes. */
export function shownBranches(parts: readonly PartInput[]): ReadonlySet<XmlNode> {
  const out = new Set<XmlNode>();
  for (const { root } of parts) {
    if (root === undefined) continue;
    const acs: XmlNode[] = [];
    const known = new Set([...SHAPE_NS].filter(([p, uri]) => attr(root, `xmlns:${p}`) === uri).map(([p]) => p));
    const walk = (node: XmlNode): void => {
      if (node.name === 'mc:AlternateContent') acs.push(node);
      for (const c of node.children) {
        for (const p of known) if (attr(c, `xmlns:${p}`) !== undefined && attr(c, `xmlns:${p}`) !== SHAPE_NS.get(p)) known.delete(p);
        walk(c);
      }
    };
    walk(root);
    for (const ac of acs) {
      const first = branches(ac)[0];
      const needs = first?.name === 'mc:Choice' ? (attr(first, 'Requires') ?? '').split(/\s+/).filter((x) => x !== '') : [];
      if (needs.length > 0 && needs.every((p) => known.has(p))) out.add(ac);
    }
  }
  return out;
}

export interface PartInput {
  /** null for the main document, else the part's short name ("header1", "footnotes"…). */
  part: string | null;
  root: XmlNode | undefined;
}

/** Every paragraph of every part, in reading order. */
export function readDocx(parts: PartInput[], theme: Theme, page: Rgb | null, styles: Styles = NO_STYLES): DocxParagraph[] {
  const out: DocxParagraph[] = [];
  for (const { part, root } of parts) {
    if (root === undefined) continue;
    const ctx: PartCtx = { part, theme, styles, page, tables: 0, textboxes: 0, out };
    // The story of the main document is `w:body`; of a header/footer its root;
    // of the notes parts each `w:footnote` / `w:endnote` (numbered on together).
    const top = part === null ? firstChild(root, 'w:body') : root;
    if (top === undefined) continue;
    readStory(top, newStory({}, part ?? 'body', null, TOP), ctx);
  }
  return out;
}

/** Root element named `name` of a part's XML, or undefined. */
export function partRoot(xml: string | null, name: string): XmlNode | undefined {
  if (xml === null) return undefined;
  return parseXml(xml).find((n) => n.name === name);
}

/** Kept for the realistic diagnosis tool: the body paragraphs of document.xml. */
export function parseDocument(documentXml: string): DocxParagraph[] {
  return readDocx([{ part: null, root: partRoot(documentXml, 'w:document') }], {}, null);
}
