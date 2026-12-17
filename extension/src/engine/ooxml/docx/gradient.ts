// A text box filled with a gradient (Session 30). Mirrors layers/_docx_gradient.py.
//
// A gradient has no one colour, and before it was read the page was assumed to be white: white text that anyone can
// see on a dark gradient was taken for hidden (Word's own ready-made styles are saved that way), and white text in a
// nearly white gradient was not shown at the yellow level. A run is hidden only when it matches EVERY colour the box
// paints where the run can be; one matching colour somewhere in the box proves nothing.
//
// Where the text can be is known only for a plain upright box with a vertical or horizontal gradient: inside the
// box's margins, and down to a generous guess of how far the paragraphs reach. Anything else is judged against the
// whole gradient. Known limit: text set on the matching part of a mixed gradient whose place is not known this way
// (a diagonal or radial one, a turned box, the far end of a horizontal one) is not reported.
import { attr, firstChild, type XmlNode } from '../xml';
import { COLOR_NAMES, STANDS_OUT, distance, dmlColor, mix, over, vmlColor, vmlFraction, type Painted, type Rgb, type Theme } from './color';

/** The box in points: its size, and the margins its text keeps. */
interface Frame {
  width: number;
  height: number;
  left: number;
  top: number;
  right: number;
}

const unit = (v: number): number => Math.min(1, Math.max(0, v));

/** A place (0..1) and what is painted there over the page. */
type Stop = readonly [number, Painted];
/** As the file states it: place, colour, opacity. */
type Raw = readonly [number, Rgb, number];

export interface Gradient {
  /** Colours by place (0..1), from the top ('y') or from the left ('x'); null: the direction is not known. */
  stops: readonly Stop[];
  axis: 'x' | 'y' | null;
  frame: Frame | null;
}

/** The colours that can be behind a text, in their order; what lies between two neighbours can be too. */
export interface Colours {
  any: readonly Painted[];
  /** Of a gradient, not of a plain fill. */
  gradient: boolean;
}

const colours = (any: readonly Painted[]): Colours => ({ any, gradient: true });

/** Whether something other than the page under the box could make text of colour `rgb` show on one of the colours. */
export const mayShow = ({ any }: Colours, rgb: Rgb): boolean => any.some((c) => c.sway > 0 && distance(c.rgb, rgb) + c.sway >= STANDS_OUT);

/** What is behind a text: one colour, any of several, or nothing (the page). */
export type Ground = Rgb | Colours | null;

const MAX_STOPS = 64;
const EMU = 12700;

export const isColours = (g: Ground): g is Colours => g !== null && 'any' in g;

/** The colour of `ground` that shows text of colour `rgb` best. */
export function bestSeen(ground: Ground, rgb: Rgb | null): Rgb | null {
  if (!isColours(ground)) return ground;
  let best = (ground.any[0] as Painted).rgb;
  if (rgb !== null) for (const c of ground.any) if (distance(c.rgb, rgb) > distance(best, rgb)) best = c.rgb;
  return best;
}

/** Whether a colour that can be behind a text does not stand out from it. */
export function someHides({ any }: Colours, rgb: Rgb): boolean {
  return any.some(({ rgb: a }, i) => {
    const b = any[i + 1]?.rgb ?? a;
    const along = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
    const length = along[0] ** 2 + along[1] ** 2 + along[2] ** 2;
    const t = length === 0 ? 0 : unit(((rgb[0] - a[0]) * along[0] + (rgb[1] - a[1]) * along[1] + (rgb[2] - a[2]) * along[2]) / length);
    return distance(mix(a, b, t), rgb) < STANDS_OUT;
  });
}

function at(stops: readonly Stop[], p: number): Painted {
  const i = stops.findIndex((s) => s[0] >= p);
  if (i < 0) return (stops[stops.length - 1] as Stop)[1];
  const [p1, c1] = stops[i] as Stop;
  if (i === 0) return c1;
  const [p0, c0] = stops[i - 1] as Stop;
  return { rgb: mix(c0.rgb, c1.rgb, (p - p0) / (p1 - p0)), sway: c0.sway + (c1.sway - c0.sway) * ((p - p0) / (p1 - p0)) };
}

/** The end colours of every stretch between two places: what lies between two of them is never further from a text. */
const between = (g: Gradient, from: number, to: number): Colours =>
  colours([at(g.stops, from), ...g.stops.filter(([p]) => p >= from && p <= to).map(([, c]) => c), at(g.stops, to)]);

/** Every colour that can be behind some text of the box. */
export function wholeGround(g: Gradient): Colours {
  const f = g.frame;
  if (g.axis === null || f === null) return colours(g.stops.map(([, c]) => c));
  return g.axis === 'x' ? between(g, unit(f.left / f.width), unit(1 - f.right / f.width)) : between(g, unit(f.top / f.height), 1);
}

/** Reads the paragraphs of a box from the top down, and gives what is behind each. */
export class Flow {
  private least = 0;
  private most = 0;
  private lost: boolean;
  private readonly g: Gradient;

  /** `ordinary`: what the document says of all text leaves the guess valid (ordinaryText). */
  constructor(g: Gradient, ordinary: boolean) {
    this.g = g;
    this.lost = !ordinary || g.axis !== 'y' || g.frame === null;
  }

  /** Something other than a paragraph stands here: from now on the place is not known. */
  lose(): void {
    this.lost = true;
  }

  next(p: XmlNode): Colours {
    const f = this.g.frame;
    const height = this.lost || f === null ? null : paragraphHeight(p, f.width - f.left - f.right);
    if (height === null || f === null) {
      this.lost = true;
      return wholeGround(this.g);
    }
    const from = unit((f.top + this.least) / f.height);
    this.least += height[0];
    this.most += height[1];
    return between(this.g, from, unit((f.top + this.most) / f.height));
  }
}

const PLAIN_PPR = new Set(['w:jc', 'w:bidi', 'w:rPr', 'w:keepNext', 'w:keepLines', 'w:widowControl']);
const PLAIN_RPR = new Set(['w:color', 'w:sz', 'w:szCs', 'w:rtl', 'w:rFonts', 'w:b', 'w:bCs', 'w:i', 'w:iCs', 'w:lang', 'w:u', 'w:shd', 'w:highlight', 'w:noProof']);
const SILENT = new Set(['w:proofErr', 'w:bookmarkStart', 'w:bookmarkEnd']);
/** Font sizes (points) a run may have when it names none. */
const UNSAID: readonly [number, number] = [6, 16];
const LETTER_EM = 1; // the widest letters
const LINE_EM = 1.8; // line spacing and font height, generous
const AFTER = 24; // space after a paragraph

/** The least and the most height of a paragraph in points, or null when it holds more than plain text. */
function paragraphHeight(p: XmlNode, width: number): readonly [number, number] | null {
  if (!(width > 0)) return null;
  const sizes: number[] = [];
  const size = (rPr: XmlNode | undefined): boolean => {
    for (const name of ['w:sz', 'w:szCs']) {
      const el = rPr !== undefined ? firstChild(rPr, name) : undefined;
      const v = el !== undefined ? attr(el, 'w:val') : undefined;
      if (v === undefined) sizes.push(...UNSAID);
      else if (/^[0-9]{1,4}$/.test(v)) sizes.push(Number(v) / 2);
      else return false;
    }
    return true;
  };
  let chars = 0;
  let breaks = 0;
  for (const c of p.children) {
    if (SILENT.has(c.name)) continue;
    if (c.name === 'w:pPr') {
      if (!c.children.every((x) => PLAIN_PPR.has(x.name)) || !size(firstChild(c, 'w:rPr'))) return null;
      continue;
    }
    if (c.name !== 'w:r') return null;
    const rPr = firstChild(c, 'w:rPr');
    if (rPr !== undefined && !rPr.children.every((x) => PLAIN_RPR.has(x.name))) return null;
    if (!size(rPr)) return null;
    for (const x of c.children) {
      if (x.name === 'w:t') chars += [...x.text].length;
      else if (x.name === 'w:br' && attr(x, 'w:type') === undefined) breaks++;
      else if (x.name !== 'w:rPr') return null;
    }
  }
  if (sizes.length === 0) sizes.push(...UNSAID);
  const least = Math.min(...sizes);
  const most = Math.max(...sizes);
  return [least, (Math.ceil((chars * most * LETTER_EM) / width) + breaks + 1) * most * LINE_EM + AFTER];
}

const DEFAULT_PPR = new Set([...PLAIN_PPR, 'w:spacing']);
const DEFAULT_RPR = new Set([...PLAIN_RPR, 'w:kern', 'w14:ligatures']);

/** Whether the document's defaults (`w:docDefaults`, the default paragraph style) keep text within the guesses above. */
export function ordinaryText(styles: XmlNode | undefined): boolean {
  if (styles === undefined) return true;
  const upTo = (node: XmlNode, name: string, least: number, most: number): boolean => {
    const v = attr(node, name);
    return v === undefined || (/^[0-9]{1,4}$/.test(v) && Number(v) >= least && Number(v) <= most);
  };
  const pPr = (node: XmlNode | undefined): boolean =>
    node === undefined ||
    node.children.every((c) => DEFAULT_PPR.has(c.name) && (c.name !== 'w:spacing' ||
      (Object.keys(c.attrs).every((k) => ['w:before', 'w:after', 'w:line', 'w:lineRule'].includes(k)) &&
        upTo(c, 'w:before', 0, 0) && upTo(c, 'w:after', 0, AFTER * 20) && upTo(c, 'w:line', 0, 360) && (attr(c, 'w:lineRule') ?? 'auto') === 'auto')));
  const rPr = (node: XmlNode | undefined): boolean =>
    node === undefined ||
    node.children.every((c) => DEFAULT_RPR.has(c.name) && (!['w:sz', 'w:szCs'].includes(c.name) || upTo(c, 'w:val', UNSAID[0] * 2, UNSAID[1] * 2)));
  for (const s of styles.children) {
    if (s.name === 'w:docDefaults') {
      const p = firstChild(s, 'w:pPrDefault');
      const r = firstChild(s, 'w:rPrDefault');
      if (!pPr(p && firstChild(p, 'w:pPr')) || !rPr(r && firstChild(r, 'w:rPr'))) return false;
    } else if (s.name === 'w:style' && attr(s, 'w:type') === 'paragraph' && ['1', 'true', 'on'].includes(attr(s, 'w:default') ?? '')) {
      if (firstChild(s, 'w:basedOn') !== undefined || !pPr(firstChild(s, 'w:pPr')) || !rPr(firstChild(s, 'w:rPr'))) return false;
    }
  }
  return true;
}

const reversed = (stops: readonly Stop[]): Stop[] => stops.map(([p, c]): Stop => [1 - p, c]).reverse();

/** Steps read between two places of different opacity: the colour over the page does not change evenly there. */
const STEPS = 8;

/** What is painted over the page, by place; equal places keep their order, as they are painted. */
function painted(raw: readonly Raw[], under: Rgb): Stop[] {
  const out: Stop[] = [];
  let last: Raw | null = null;
  for (const stop of [...raw].sort((x, y) => x[0] - y[0])) {
    const [p, c, alpha] = stop;
    if (last !== null && last[2] !== alpha && last[0] !== p) {
      for (let k = 1; k < STEPS; k++) {
        const t = k / STEPS;
        out.push([last[0] + (p - last[0]) * t, over(under, mix(last[1], c, t), last[2] + (alpha - last[2]) * t)]);
      }
    }
    out.push([p, over(under, c, alpha)]);
    last = stop;
  }
  return out;
}

const whole = (node: XmlNode | undefined, name: string): number | null => {
  const v = node !== undefined ? attr(node, name) : undefined;
  return v !== undefined && /^[0-9]{1,9}$/.test(v) ? Number(v) : null;
};

/** The gradient of a DrawingML shape (`wps:wsp`), or null when it has none that can be read. */
export function shapeGradient(wsp: XmlNode, theme: Theme, under: Rgb, sized: boolean): Gradient | null {
  const spPr = firstChild(wsp, 'wps:spPr');
  const fill = spPr !== undefined ? firstChild(spPr, 'a:gradFill') : undefined;
  const list = fill !== undefined ? firstChild(fill, 'a:gsLst') : undefined;
  if (spPr === undefined || fill === undefined || list === undefined) return null;
  const raw: Raw[] = [];
  for (const gs of list.children) {
    if (gs.name !== 'a:gs') continue;
    const pos = whole(gs, 'pos');
    const el = gs.children.find((c) => COLOR_NAMES.has(c.name));
    const c = el !== undefined ? dmlColor(el, theme) : null;
    if (pos === null || c === null || raw.length >= MAX_STOPS) return null;
    raw.push([unit(pos / 100000), c.rgb, c.alpha]);
  }
  if (raw.length === 0) return null;
  const sorted = painted(raw, under);
  const frame = sized ? shapeFrame(wsp, spPr) : null;
  const lin = firstChild(fill, 'a:lin');
  const tile = firstChild(fill, 'a:tileRect');
  if (firstChild(fill, 'a:path') !== undefined || (tile !== undefined && Object.keys(tile.attrs).length > 0)) return { stops: sorted, axis: null, frame };
  // Word paints a gradient with no direction from left to right.
  const angle = lin === undefined ? 0 : whole(lin, 'ang');
  if (angle === 0) return { stops: sorted, axis: 'x', frame };
  if (angle === 5400000) return { stops: sorted, axis: 'y', frame };
  if (angle === 10800000) return { stops: reversed(sorted), axis: 'x', frame };
  if (angle === 16200000) return { stops: reversed(sorted), axis: 'y', frame };
  return { stops: sorted, axis: null, frame };
}

/** The plain upright rectangle a text box is, or null for any other shape. */
function shapeFrame(wsp: XmlNode, spPr: XmlNode): Frame | null {
  const xfrm = firstChild(spPr, 'a:xfrm');
  const ext = xfrm !== undefined ? firstChild(xfrm, 'a:ext') : undefined;
  const geom = firstChild(spPr, 'a:prstGeom');
  const body = firstChild(wsp, 'wps:bodyPr');
  const cx = whole(ext, 'cx');
  const cy = whole(ext, 'cy');
  if (xfrm === undefined || body === undefined || !cx || !cy || geom === undefined || attr(geom, 'prst') !== 'rect') return null;
  if (['rot', 'flipH', 'flipV'].some((k) => (attr(xfrm, k) ?? '0') !== '0')) return null;
  if ((attr(body, 'rot') ?? '0') !== '0' || (attr(body, 'vert') ?? 'horz') !== 'horz' || (attr(body, 'anchor') ?? 't') !== 't' || (attr(body, 'numCol') ?? '1') !== '1') return null;
  if (firstChild(body, 'a:spAutoFit') !== undefined || firstChild(body, 'a:normAutofit') !== undefined) return null;
  const inset = (name: string, dflt: number): number | null => (attr(body, name) === undefined ? dflt : whole(body, name));
  const left = inset('lIns', 91440);
  const top = inset('tIns', 45720);
  const right = inset('rIns', 91440);
  if (left === null || top === null || right === null) return null;
  return { width: cx / EMU, height: cy / EMU, left: left / EMU, top: top / EMU, right: right / EMU };
}

/** The gradient of a VML shape that holds a `v:textbox`, or null when it has none that can be read. */
export function vmlGradient(shape: XmlNode, under: Rgb, sized: boolean): Gradient | null {
  const sub = firstChild(shape, 'v:fill');
  if (sub === undefined || !(attr(sub, 'type') ?? '').startsWith('gradient')) return null;
  const off = (v: string | undefined): boolean => v === 'f' || v === 'false';
  if (off(attr(shape, 'filled')) || off(attr(sub, 'on'))) return null;
  const o1 = vmlFraction(attr(sub, 'opacity') ?? '1');
  const o2 = vmlFraction(attr(sub, 'o:opacity2') ?? '1');
  const first = vmlColor(attr(shape, 'fillcolor') ?? 'white');
  const second = vmlColor(attr(sub, 'color2') ?? 'white');
  if (o1 === null || o2 === null || first === null || second === null) return null;
  let raw: Raw[] = [[0, first, o1], [1, second, o2]];
  const list = attr(sub, 'colors');
  if (list !== undefined) {
    raw = [];
    for (const item of list.split(';')) {
      const m = /^\s*(\S+)\s+(\S.*)$/.exec(item);
      const pos = m !== null ? vmlFraction(m[1] as string) : null;
      const c = m !== null ? vmlColor(m[2] as string) : null;
      if (pos === null || c === null || raw.length >= MAX_STOPS) return null;
      raw.push([pos, c, o1]);
    }
  }
  let stops = painted(raw, under);
  // Which end each opacity belongs to is not certain once `colors` is given: read both, at no known place.
  if (list !== undefined && o1 !== o2) return { stops: [...stops, ...painted(raw.map(([p, c]): Raw => [p, c, o2]), under).reverse()], axis: null, frame: null };
  const frame = sized ? vmlFrame(shape) : null;
  // `focus` folds or turns the colours round; Word then paints them from the bottom (angle 0) or from the right (90).
  const focus = attr(sub, 'focus') ?? '0';
  if (focus === '100%') stops = reversed(stops);
  else if (focus === '50%') stops = [...stops.map(([p, c]): Stop => [p / 2, c]), ...reversed(stops).map(([p, c]): Stop => [0.5 + p / 2, c])];
  else if (focus !== '0' && focus !== '0%') return { stops, axis: null, frame };
  const angle = attr(sub, 'type') === 'gradient' ? (attr(sub, 'angle') ?? '0') : '';
  if (angle === '0') return { stops: reversed(stops), axis: 'y', frame };
  if (angle === '180') return { stops, axis: 'y', frame };
  if (angle === '90') return { stops: reversed(stops), axis: 'x', frame };
  if (angle === '270') return { stops, axis: 'x', frame };
  return { stops, axis: null, frame };
}

const points = (style: string, name: string): number => {
  const m = new RegExp(`(?:^|;)\\s*${name}:\\s*([0-9]{1,5}(?:\\.[0-9]{1,6})?)pt\\s*(?:;|$)`).exec(style);
  return m === null ? 0 : Number(m[1]);
};

/** Anything in a VML style that moves the text or resizes the box. */
const MOVED = /rotation:|flip:|layout-flow:|fit-shape-to-text|v-text-anchor:(?!top)|mso-(?:height|width)-percent:\s*[1-9]/;

function vmlFrame(shape: XmlNode): Frame | null {
  const style = attr(shape, 'style') ?? '';
  const box = firstChild(shape, 'v:textbox');
  const width = points(style, 'width');
  const height = points(style, 'height');
  const square = shape.name === 'v:rect' || (shape.name === 'v:shape' && attr(shape, 'type') === '#_x0000_t202');
  if (!square || box === undefined || width === 0 || height === 0 || attr(box, 'inset') !== undefined || MOVED.test(style) || MOVED.test(attr(box, 'style') ?? '')) return null;
  return { width, height, left: 7.2, top: 3.6, right: 7.2 };
}
