// PPTX presentation model. Mirrors layers/_pptx_model.py.
//
// Started as a port of the python-pptx accessors the two original layers used
// (slide order via p:sldIdLst → presentation rels, notes_text_frame.text, shape
// left/top/shape_id, p:sp text frames). Step 6 adds what the white-text check and
// the off-slide check need:
//   - the slide size (p:sldSz), so a shape beyond the RIGHT or BOTTOM edge counts
//     as off the slide, not only one at negative coordinates;
//   - shapes inside groups (p:grpSp), mapped into slide coordinates through each
//     group's a:off/a:ext/a:chOff/a:chExt (a group hid its text from both layers);
//   - table text (p:graphicFrame a:tbl), the text of a shape as one string;
//   - each slide's layout, master and theme parts, read by paint.ts.
//
// We read the SAME package XML the oracle reads, so slide numbers and shape ids
// coincide automatically.
import {
  attr,
  childrenNamed,
  firstChild,
  firstDescendant,
  parseXml,
  type XmlNode,
} from '../xml';
import type { Package } from '../zip';

const SHAPE_TAGS = new Set([
  'p:sp',
  'p:grpSp',
  'p:graphicFrame',
  'p:cxnSp',
  'p:pic',
  'p:contentPart',
]);

export interface Box {
  x: number;
  y: number;
  cx: number;
  cy: number;
}

export interface PptxShape {
  shapeId: string | null;
  /** Own a:off in slide EMU (through any groups), null when the shape has none. */
  left: number | null;
  top: number | null;
  /** Own box in slide EMU (through any groups), null when it has no full a:xfrm. */
  box: Box | null;
  /** Stripped text: a p:sp text frame, or a table's cells; null when none. */
  text: string | null;
  /** The shape element (p:sp, p:pic, p:graphicFrame, p:cxnSp, p:contentPart). */
  node: XmlNode;
  /** Fill elements of the enclosing groups, innermost first (for a:grpFill). */
  groupFills: XmlNode[];
  /** Not drawn: hidden="1" on the shape or an enclosing group (security review). */
  hidden: boolean;
  /**
   * Read from an mc:AlternateContent branch other than the first: its text is
   * judged (any branch may be the one shown), but it is not painted behind
   * other shapes.
   */
  alternate: boolean;
}

/** One slide-like part: a slide, its layout or its master. */
export interface PptxPart {
  root: XmlNode;
  shapes: PptxShape[];
}

export interface PptxSlide {
  shapes: PptxShape[];
  /** notes_text_frame.text (body placeholder), or null when no notes slide. */
  notesText: string | null;
  slide: XmlNode;
  layout: PptxPart | null;
  master: PptxPart | null;
  /** The master's theme part root (a:theme), when it has one. */
  theme: XmlNode | null;
}

export interface PptxPresentation {
  slides: PptxSlide[];
  /** p:sldSz in EMU, null when absent or unreadable. */
  size: { cx: number; cy: number } | null;
  /** p:defaultTextStyle of presentation.xml. */
  defaultTextStyle: XmlNode | null;
}

// ── OPC path resolution ─────────────────────────────────────────────────────

/** Resolve an OPC relationship Target against the source part's base dir. */
function resolvePath(baseDir: string, target: string): string {
  const parts = target.startsWith('/') ? [] : baseDir.split('/').filter((p) => p.length > 0);
  for (const seg of target.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

interface Rel {
  type: string;
  target: string;
}

async function readRels(pkg: Package, relsPath: string): Promise<Map<string, Rel>> {
  const map = new Map<string, Rel>();
  const xml = await pkg.text(relsPath);
  if (xml === null) return map;
  const roots = parseXml(xml);
  const rels = roots.find((n) => n.name === 'Relationships');
  if (rels === undefined) return map;
  for (const r of childrenNamed(rels, 'Relationship')) {
    const id = attr(r, 'Id');
    const type = attr(r, 'Type');
    const target = attr(r, 'Target');
    if (id !== undefined && type !== undefined && target !== undefined) {
      map.set(id, { type, target });
    }
  }
  return map;
}

const dirOf = (path: string): string => path.split('/').slice(0, -1).join('/');
const relsOf = (path: string): string => `${dirOf(path)}/_rels/${path.split('/').slice(-1)[0] ?? ''}.rels`;

/** The first relationship of `type` in `rels` of `partPath`, resolved to a part path. */
function targetIn(rels: Map<string, Rel>, partPath: string, type: string): string | null {
  for (const rel of rels.values()) {
    if (rel.type === type) return resolvePath(dirOf(partPath), rel.target);
  }
  return null;
}

async function relTarget(pkg: Package, partPath: string, type: string): Promise<string | null> {
  return targetIn(await readRels(pkg, relsOf(partPath)), partPath, type);
}

// ── text extraction (mirrors python-pptx TextFrame/_Paragraph/_Run.text) ─────

function runText(r: XmlNode): string {
  // a:r.text == its a:t child text.
  return childrenNamed(r, 'a:t')
    .map((t) => t.text)
    .join('');
}

function paragraphText(p: XmlNode): string {
  // "".join(content_children text): a:r → run text, a:br → "\v", a:fld → a:t text.
  let out = '';
  for (const c of p.children) {
    if (c.name === 'a:r') out += runText(c);
    else if (c.name === 'a:br') out += '\v';
    else if (c.name === 'a:fld') out += runText(c);
  }
  return out;
}

export function txBodyText(txBody: XmlNode): string {
  return childrenNamed(txBody, 'a:p').map(paragraphText).join('\n');
}

/** The text bodies of a shape: a p:sp text frame, or each table cell in row order. */
export function textBodies(shape: XmlNode): XmlNode[] {
  if (shape.name === 'p:sp') {
    const txBody = firstChild(shape, 'p:txBody');
    return txBody !== undefined ? [txBody] : [];
  }
  if (shape.name === 'p:graphicFrame') {
    const graphic = firstChild(shape, 'a:graphic');
    const data = graphic !== undefined ? firstChild(graphic, 'a:graphicData') : undefined;
    const tbl = data !== undefined ? firstChild(data, 'a:tbl') : undefined;
    if (tbl === undefined) return [];
    const out: XmlNode[] = [];
    for (const tr of childrenNamed(tbl, 'a:tr')) {
      for (const tc of childrenNamed(tr, 'a:tc')) {
        const txBody = firstChild(tc, 'a:txBody');
        if (txBody !== undefined) out.push(txBody);
      }
    }
    return out;
  }
  return [];
}

// ── shape geometry ──────────────────────────────────────────────────────────

/** Child space → slide space: x' = x * sx + tx, y' = y * sy + ty. */
interface Affine {
  sx: number;
  tx: number;
  sy: number;
  ty: number;
}

const IDENTITY: Affine = { sx: 1, tx: 0, sy: 1, ty: 0 };

const NUM_MAX = 1e15;

/** An integer attribute (xsd whitespace "collapse": surrounding blanks are ignored), or null. Exact in both engines up to
 *  NUM_MAX; a larger value is cut to it, never dropped (security review). */
export function num(node: XmlNode | undefined, name: string): number | null {
  if (node === undefined) return null;
  const v = attr(node, name)?.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, '');
  if (v === undefined || !/^[+-]?[0-9]+$/.test(v)) return null;
  const n = Math.min(Math.abs(Number(v)), NUM_MAX);
  return v.startsWith('-') && n !== 0 ? -n : n;
}

function xfrmOf(shape: XmlNode): XmlNode | undefined {
  // python-pptx shape.xfrm == spPr.xfrm (p:sp/p:pic/p:cxnSp); graphicFrame uses
  // p:xfrm; grpSp uses grpSpPr/a:xfrm.
  const spPr = firstChild(shape, 'p:spPr') ?? firstChild(shape, 'p:grpSpPr');
  const x = spPr !== undefined ? firstChild(spPr, 'a:xfrm') : undefined;
  return x ?? firstChild(shape, 'p:xfrm');
}

function place(shape: XmlNode, m: Affine): { left: number | null; top: number | null; box: Box | null } {
  const xfrm = xfrmOf(shape);
  const off = xfrm !== undefined ? firstChild(xfrm, 'a:off') : undefined;
  const ext = xfrm !== undefined ? firstChild(xfrm, 'a:ext') : undefined;
  const x = num(off, 'x');
  const y = num(off, 'y');
  const left = x !== null ? x * m.sx + m.tx : null;
  const top = y !== null ? y * m.sy + m.ty : null;
  const cx = num(ext, 'cx');
  const cy = num(ext, 'cy');
  const box = left !== null && top !== null && cx !== null && cy !== null ? { x: left, y: top, cx: cx * m.sx, cy: cy * m.sy } : null;
  return { left, top, box };
}

/**
 * The mapping a group applies to its children: child offset a:chOff → a:off,
 * child extent a:chExt → a:ext. Identity scale when a:ext or a:chExt is missing,
 * or a:chExt is 0. A group whose a:ext is 0 shrinks its children to nothing (a
 * known limit: not reported as concealment).
 */
function groupAffine(group: XmlNode, m: Affine): Affine {
  const xfrm = xfrmOf(group);
  if (xfrm === undefined) return m;
  const off = firstChild(xfrm, 'a:off');
  const ext = firstChild(xfrm, 'a:ext');
  const chOff = firstChild(xfrm, 'a:chOff');
  const chExt = firstChild(xfrm, 'a:chExt');
  const ox = num(off, 'x') ?? 0;
  const oy = num(off, 'y') ?? 0;
  const cox = num(chOff, 'x') ?? ox;
  const coy = num(chOff, 'y') ?? oy;
  const ecx = num(ext, 'cx');
  const ecy = num(ext, 'cy');
  const ccx = num(chExt, 'cx');
  const ccy = num(chExt, 'cy');
  const kx = ecx !== null && ccx !== null && ccx > 0 ? ecx / ccx : 1;
  const ky = ecy !== null && ccy !== null && ccy > 0 ? ecy / ccy : 1;
  // child x → (x - chOff.x) * k + off.x, then the outer mapping
  return { sx: m.sx * kx, tx: (ox - cox * kx) * m.sx + m.tx, sy: m.sy * ky, ty: (oy - coy * ky) * m.sy + m.ty };
}

function groupFill(group: XmlNode): XmlNode | undefined {
  const spPr = firstChild(group, 'p:grpSpPr');
  return spPr?.children.find((c) => FILL_TAGS.has(c.name));
}

const FILL_TAGS = new Set(['a:noFill', 'a:solidFill', 'a:gradFill', 'a:blipFill', 'a:pattFill', 'a:grpFill']);

/** Max group depth walked; deeper shapes are still listed, at the last mapping. */
const MAX_DEPTH = 32;

/** hidden="1" / "true" on a shape's or group's own non-visual properties. */
function isHidden(shape: XmlNode): boolean {
  const nv = shape.children.find((c) => c.name.startsWith('p:nv'));
  const cNvPr = nv !== undefined ? firstChild(nv, 'p:cNvPr') : undefined;
  const v = cNvPr !== undefined ? attr(cNvPr, 'hidden') : undefined;
  return v === '1' || v === 'true';
}

interface WalkState {
  m: Affine;
  fills: XmlNode[];
  depth: number;
  hidden: boolean;
  alternate: boolean;
}

function walk(container: XmlNode, st: WalkState, out: PptxShape[]): void {
  for (const c of container.children) {
    if (c.name === 'mc:AlternateContent') {
      // Past MAX_DEPTH too, as groups are (code review): only the mapping stops there.
      // Every branch is read (PowerPoint shows the first Choice it understands,
      // else the Fallback); only the first is painted as a backdrop.
      const branches = c.children.filter((b) => b.name === 'mc:Choice' || b.name === 'mc:Fallback');
      branches.forEach((b, i) => walk(b, { ...st, depth: st.depth + 1, alternate: st.alternate || i > 0 }, out));
      continue;
    }
    if (!SHAPE_TAGS.has(c.name)) continue;
    const hidden = st.hidden || isHidden(c);
    if (c.name === 'p:grpSp') {
      const f = groupFill(c);
      walk(
        c,
        {
          m: st.depth < MAX_DEPTH ? groupAffine(c, st.m) : st.m,
          fills: f !== undefined ? [f, ...st.fills] : st.fills,
          depth: st.depth + 1,
          hidden,
          alternate: st.alternate,
        },
        out,
      );
      continue;
    }
    out.push({ ...parseShape(c, st.m, st.fills), hidden, alternate: st.alternate });
  }
}

function parseShape(shape: XmlNode, m: Affine, groupFills: XmlNode[]): Omit<PptxShape, 'hidden' | 'alternate'> {
  const cNvPr = firstDescendant(shape, 'p:cNvPr');
  const idStr = cNvPr !== undefined ? attr(cNvPr, 'id') : undefined;
  let shapeId: string | null = null;
  if (idStr !== undefined) {
    const n = Number(idStr);
    shapeId = Number.isFinite(n) ? String(n) : idStr;
  }
  const { left, top, box } = place(shape, m);
  const t = textBodies(shape).map(txBodyText).join('\n').trim();
  return { shapeId, left, top, box, text: t.length > 0 ? t : null, node: shape, groupFills };
}

/** Shapes of a slide-like part's spTree, groups flattened, in drawing order. */
function spTreeShapes(root: XmlNode): PptxShape[] {
  const cSld = firstDescendant(root, 'p:cSld');
  const spTree = cSld !== undefined ? firstChild(cSld, 'p:spTree') : undefined;
  if (spTree === undefined) return [];
  const out: PptxShape[] = [];
  walk(spTree, { m: IDENTITY, fills: [], depth: 0, hidden: false, alternate: false }, out);
  return out;
}

// ── notes ────────────────────────────────────────────────────────────────────

/** notes_placeholder.text_frame.text: the spTree shape whose ph type is "body". */
function notesBodyText(notesXml: XmlNode): string | null {
  const cSld = firstDescendant(notesXml, 'p:cSld');
  if (cSld === undefined) return null;
  const spTree = firstChild(cSld, 'p:spTree');
  if (spTree === undefined) return null;
  for (const sp of childrenNamed(spTree, 'p:sp')) {
    const ph = firstDescendant(sp, 'p:ph');
    if (ph !== undefined && attr(ph, 'type') === 'body') {
      const txBody = firstChild(sp, 'p:txBody');
      return txBody !== undefined ? txBodyText(txBody) : '';
    }
  }
  return null;
}

// ── presentation walk ─────────────────────────────────────────────────────────

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const NOTES_REL = `${REL}notesSlide`;
const LAYOUT_REL = `${REL}slideLayout`;
const MASTER_REL = `${REL}slideMaster`;
const THEME_REL = `${REL}theme`;

async function loadRoot(pkg: Package, path: string | null, name: string): Promise<XmlNode | null> {
  if (path === null) return null;
  const xml = await pkg.text(path);
  if (xml === null) return null;
  return parseXml(xml).find((n) => n.name === name) ?? null;
}

interface Chain {
  layout: PptxPart | null;
  master: PptxPart | null;
  theme: XmlNode | null;
}

/** Parse the whole presentation into ordered slides with shapes, notes and their parts. */
export async function parsePresentation(pkg: Package): Promise<PptxPresentation> {
  const empty: PptxPresentation = { slides: [], size: null, defaultTextStyle: null };
  const presXml = await pkg.text('ppt/presentation.xml');
  if (presXml === null) return empty;
  const pres = parseXml(presXml).find((n) => n.name === 'p:presentation');
  if (pres === undefined) return empty;
  const sz = firstChild(pres, 'p:sldSz');
  const cx = num(sz, 'cx');
  const cy = num(sz, 'cy');
  const size = cx !== null && cy !== null && cx > 0 && cy > 0 ? { cx, cy } : null;
  const defaultTextStyle = firstChild(pres, 'p:defaultTextStyle') ?? null;
  const sldIdLst = firstChild(pres, 'p:sldIdLst');
  if (sldIdLst === undefined) return { slides: [], size, defaultTextStyle };

  const presRels = await readRels(pkg, 'ppt/_rels/presentation.xml.rels');
  // Layouts and masters are shared by many slides: read each once.
  const chains = new Map<string, Chain>();
  const masters = new Map<string, { master: PptxPart | null; theme: XmlNode | null }>();

  const chainOf = async (layoutPath: string | null): Promise<Chain> => {
    if (layoutPath === null) return { layout: null, master: null, theme: null };
    const known = chains.get(layoutPath);
    if (known !== undefined) return known;
    const layoutRoot = await loadRoot(pkg, layoutPath, 'p:sldLayout');
    const masterPath = layoutRoot !== null ? await relTarget(pkg, layoutPath, MASTER_REL) : null;
    let m = masterPath !== null ? masters.get(masterPath) : undefined;
    if (m === undefined) {
      const masterRoot = await loadRoot(pkg, masterPath, 'p:sldMaster');
      const themePath = masterRoot !== null && masterPath !== null ? await relTarget(pkg, masterPath, THEME_REL) : null;
      m = {
        master: masterRoot !== null ? { root: masterRoot, shapes: spTreeShapes(masterRoot) } : null,
        theme: await loadRoot(pkg, themePath, 'a:theme'),
      };
      if (masterPath !== null) masters.set(masterPath, m);
    }
    const chain: Chain = {
      layout: layoutRoot !== null ? { root: layoutRoot, shapes: spTreeShapes(layoutRoot) } : null,
      master: m.master,
      theme: m.theme,
    };
    chains.set(layoutPath, chain);
    return chain;
  };

  // First every slide's own parts (shapes, notes), then the layout/master/theme
  // chains: a part of a chain that cannot be read (a decompression bomb in a
  // theme, say) leaves that slide without a template, never without its own
  // shapes and notes (code review).
  const read: { shapes: PptxShape[]; notesText: string | null; slide: XmlNode; layoutPath: string | null }[] = [];
  for (const sldId of childrenNamed(sldIdLst, 'p:sldId')) {
    const rId = attr(sldId, 'r:id');
    if (rId === undefined) continue;
    const rel = presRels.get(rId);
    if (rel === undefined) continue;
    const slidePath = resolvePath('ppt', rel.target); // base dir of ppt/presentation.xml
    const slideXml = await loadRoot(pkg, slidePath, 'p:sld');
    if (slideXml === null) continue;

    const shapes = spTreeShapes(slideXml);
    const slideRels = await readRels(pkg, relsOf(slidePath));

    // notes: slide rels → notesSlide target
    let notesText: string | null = null;
    const notesXml = await loadRoot(pkg, targetIn(slideRels, slidePath, NOTES_REL), 'p:notes');
    if (notesXml !== null) notesText = notesBodyText(notesXml);

    read.push({ shapes, notesText, slide: slideXml, layoutPath: targetIn(slideRels, slidePath, LAYOUT_REL) });
  }
  const slides: PptxSlide[] = [];
  for (const r of read) {
    let chain: Chain = { layout: null, master: null, theme: null };
    try {
      chain = await chainOf(r.layoutPath);
    } catch {
      // keep the slide, judged without its template
    }
    slides.push({ shapes: r.shapes, notesText: r.notesText, slide: r.slide, ...chain });
  }
  return { slides, size, defaultTextStyle };
}
