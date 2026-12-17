// What is drawn behind a DOCX run (step 5). Mirrors layers/_docx_color.py.
//
// A white run is concealed only when it does not stand out from its real
// background: shading (run, paragraph, table cell/row/table), highlight, the fill
// of its text box, or the page colour. Every colour here is a float RGB triple;
// the arithmetic is written out the same way in both engines so the results are
// bit-identical. A fill we cannot read is treated as transparent (null): the run
// is then judged against what is under it, which fails toward detection.
import { attr, firstChild, type XmlNode } from '../xml';

export type Rgb = readonly [number, number, number];

export const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

export function distance(a: Rgb, b: Rgb): number {
  return Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
}

/** "RRGGBB" → RGB, anything else (auto, short, non-hex) → null. */
export function hexRgb(val: string | undefined): Rgb | null {
  if (val === undefined || !/^[0-9a-fA-F]{6}$/.test(val)) return null;
  return [parseInt(val.slice(0, 2), 16), parseInt(val.slice(2, 4), 16), parseInt(val.slice(4, 6), 16)];
}

export function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Integer RGB for `details` (round half up, the same in both engines). */
export function rgbInts(c: Rgb): [number, number, number] {
  return [Math.floor(c[0] + 0.5), Math.floor(c[1] + 0.5), Math.floor(c[2] + 0.5)];
}

/** ST_Shd percentages; pct12/37/62/87 are 12.5 / 37.5 / 62.5 / 87.5 %. */
const PCT_EXACT: Record<string, number> = { '12': 0.125, '37': 0.375, '62': 0.625, '87': 0.875 };

/** ST_ThemeColor (WordprocessingML) → theme key (after clrSchemeMapping, see parseTheme). */
const WORD_THEME: Record<string, string> = {
  dark1: 'dk1',
  light1: 'lt1',
  dark2: 'dk2',
  light2: 'lt2',
  background1: 'bg1',
  text1: 'tx1',
  background2: 'bg2',
  text2: 'tx2',
  accent1: 'accent1',
  accent2: 'accent2',
  accent3: 'accent3',
  accent4: 'accent4',
  accent5: 'accent5',
  accent6: 'accent6',
  hyperlink: 'hlink',
  followedHyperlink: 'folHlink',
};

function byteAttr(node: XmlNode, name: string): number | null {
  const v = attr(node, name);
  return v !== undefined && /^[0-9a-fA-F]{2}$/.test(v) ? parseInt(v, 16) / 255 : null;
}

/**
 * A WordprocessingML colour that may name a theme colour (`w:themeColor`,
 * `w:themeFill`). Word paints the theme colour (with its tint / shade) and
 * ignores the hex value then. undefined = the attribute is absent (use the hex);
 * null = a theme colour we cannot resolve.
 */
export function wordThemeColor(node: XmlNode, prefix: 'themeColor' | 'themeFill', theme: Theme): Rgb | null | undefined {
  const name = attr(node, `w:${prefix}`);
  if (name === undefined) return undefined;
  const key = WORD_THEME[name];
  const base = key !== undefined && Object.hasOwn(theme, key) ? (theme[key] as Rgb) : null;
  if (base === null) return null;
  const stem = prefix === 'themeColor' ? 'theme' : 'themeFill';
  const tint = byteAttr(node, `w:${stem}Tint`);
  const shade = byteAttr(node, `w:${stem}Shade`);
  let c: Rgb = base;
  if (tint !== null) c = mix(WHITE, c, tint);
  if (shade !== null) c = [c[0] * shade, c[1] * shade, c[2] * shade];
  return c;
}

/** `w:color` of a run: its theme colour when it names one we can read, else its hex. */
export function runColor(color: XmlNode, theme: Theme): Rgb | null {
  const t = wordThemeColor(color, 'themeColor', theme);
  return t ?? hexRgb(attr(color, 'w:val'));
}

/**
 * A `w:shd` that is present but paints nothing (`nil`, fill `auto`: Word's "No
 * Color", or a theme fill we cannot resolve). Where direct formatting overrides a
 * style, this still overrides it: the style's shading does not show.
 */
export const NO_PAINT = 'none';
export type Shd = Rgb | typeof NO_PAINT | null;

/**
 * `w:shd` (run, paragraph, cell, row exception, table, styles): the colour it
 * paints, NO_PAINT when present but painting nothing, or null when absent. `clear` paints the fill; `solid` the pattern colour;
 * `pctN` mixes the two; any other pattern is read as its fill. A theme fill or
 * theme pattern colour replaces the hex value; one we cannot resolve is read as
 * NO_PAINT, so neither it nor a style under it can hide the text (fails toward
 * detection).
 */
export function shdColor(shd: XmlNode | undefined, theme: Theme): Shd {
  if (shd === undefined) return null;
  const val = attr(shd, 'w:val') ?? 'clear';
  if (val === 'nil') return NO_PAINT;
  const tf = wordThemeColor(shd, 'themeFill', theme);
  const tc = wordThemeColor(shd, 'themeColor', theme);
  const fill = tf !== undefined ? tf : hexRgb(attr(shd, 'w:fill'));
  const color = tc !== undefined ? tc : hexRgb(attr(shd, 'w:color'));
  if (val === 'solid') return tc === null ? NO_PAINT : (color ?? BLACK);
  const pct = /^pct(\d{1,2})$/.exec(val);
  if (pct !== null) {
    if (tf === null || tc === null) return NO_PAINT;
    const digits = pct[1] as string;
    const t = PCT_EXACT[digits] ?? Number(digits) / 100;
    return mix(fill ?? WHITE, color ?? BLACK, t);
  }
  return fill ?? NO_PAINT;
}

/** A shading that paints nothing as a layer: what is under it shows. */
export const paint = (s: Shd): Rgb | null => (s === NO_PAINT ? null : s);

const HIGHLIGHT: Record<string, Rgb> = {
  black: [0, 0, 0],
  blue: [0, 0, 255],
  cyan: [0, 255, 255],
  green: [0, 255, 0],
  magenta: [255, 0, 255],
  red: [255, 0, 0],
  yellow: [255, 255, 0],
  white: [255, 255, 255],
  darkBlue: [0, 0, 128],
  darkCyan: [0, 128, 128],
  darkGreen: [0, 128, 0],
  darkMagenta: [128, 0, 128],
  darkRed: [128, 0, 0],
  darkYellow: [128, 128, 0],
  darkGray: [128, 128, 128],
  lightGray: [192, 192, 192],
};

/** `w:highlight`: the marker colour, or null for none / unknown. */
export function highlightColor(hl: XmlNode | undefined): Rgb | null {
  if (hl === undefined) return null;
  const val = attr(hl, 'w:val');
  return val !== undefined && Object.hasOwn(HIGHLIGHT, val) ? (HIGHLIGHT[val] as Rgb) : null;
}

// ---------------------------------------------------------------------------
// DrawingML (text-box fills) and the theme
// ---------------------------------------------------------------------------

export type Theme = Readonly<Record<string, Rgb>>;

/** Office theme defaults, used for any slot the document's theme does not give. */
const DEFAULT_THEME: Record<string, Rgb> = {
  dk1: [0, 0, 0],
  lt1: [255, 255, 255],
  dk2: [0x44, 0x54, 0x6a],
  lt2: [0xe7, 0xe6, 0xe6],
  accent1: [0x44, 0x72, 0xc4],
  accent2: [0xed, 0x7d, 0x31],
  accent3: [0xa5, 0xa5, 0xa5],
  accent4: [0xff, 0xc0, 0x00],
  accent5: [0x5b, 0x9b, 0xd5],
  accent6: [0x70, 0xad, 0x47],
  hlink: [0x05, 0x63, 0xc1],
  folHlink: [0x95, 0x4f, 0x72],
};
/** `a:sysClr` without `lastClr`: the system colours Word resolves. */
const SYS_DEFAULT: Record<string, Rgb> = { window: [255, 255, 255], windowText: [0, 0, 0] };

const THEME_SLOTS = ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
const PRESET: Record<string, Rgb> = { white: [255, 255, 255], black: [0, 0, 0] };

const MAP_VALUE: Record<string, string> = {
  dark1: 'dk1',
  light1: 'lt1',
  dark2: 'dk2',
  light2: 'lt2',
  accent1: 'accent1',
  accent2: 'accent2',
  accent3: 'accent3',
  accent4: 'accent4',
  accent5: 'accent5',
  accent6: 'accent6',
  hyperlink: 'hlink',
  followedHyperlink: 'folHlink',
};

/**
 * `a:clrScheme` of the document's theme: slot name → colour, plus bg1/tx1/bg2/tx2
 * mapped by `w:clrSchemeMapping` in settings (default bg1→lt1, tx1→dk1,
 * bg2→lt2, tx2→dk2).
 */
export function parseTheme(root: XmlNode | undefined, mapping?: XmlNode): Theme {
  const theme = schemeSlots(root);
  const defaults: [string, string, string][] = [
    ['bg1', 'w:bg1', 'lt1'],
    ['tx1', 'w:t1', 'dk1'],
    ['bg2', 'w:bg2', 'lt2'],
    ['tx2', 'w:t2', 'dk2'],
  ];
  for (const [key, attrName, dflt] of defaults) {
    const v = mapping !== undefined ? attr(mapping, attrName) : undefined;
    const slot = v !== undefined ? MAP_VALUE[v] : dflt;
    if (slot !== undefined && Object.hasOwn(theme, slot)) theme[key] = theme[slot] as Rgb;
  }
  return theme;
}

/** The twelve colour slots of a theme part (`a:theme`), Office defaults for any it lacks. */
export function schemeSlots(root: XmlNode | undefined): Record<string, Rgb> {
  const theme: Record<string, Rgb> = {};
  const elements = root !== undefined ? firstChild(root, 'a:themeElements') : undefined;
  const scheme = elements !== undefined ? firstChild(elements, 'a:clrScheme') : undefined;
  if (scheme !== undefined) {
    for (const slot of THEME_SLOTS) {
      const el = firstChild(scheme, `a:${slot}`);
      if (el === undefined) continue;
      const srgb = firstChild(el, 'a:srgbClr');
      const sys = firstChild(el, 'a:sysClr');
      const c = srgb !== undefined ? hexRgb(attr(srgb, 'val')) : sys !== undefined ? sysColor(sys) : null;
      if (c !== null) theme[slot] = c;
    }
  }
  for (const slot of THEME_SLOTS) if (!Object.hasOwn(theme, slot)) theme[slot] = DEFAULT_THEME[slot] as Rgb;
  return theme;
}

function sysColor(sys: XmlNode): Rgb | null {
  const last = hexRgb(attr(sys, 'lastClr'));
  if (last !== null) return last;
  const v = attr(sys, 'val');
  return v !== undefined && Object.hasOwn(SYS_DEFAULT, v) ? (SYS_DEFAULT[v] as Rgb) : null;
}

function toHsl(c: Rgb): [number, number, number] {
  const r = c[0] / 255;
  const g = c[1] / 255;
  const b = c[2] / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h / 6, s, l];
}

function hue(p: number, q: number, t0: number): number {
  let t = t0;
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function fromHsl(h: number, s: number, l: number): Rgb {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hue(p, q, h + 1 / 3) * 255, hue(p, q, h) * 255, hue(p, q, h - 1 / 3) * 255];
}

function pctAttr(node: XmlNode): number | null {
  const v = attr(node, 'val');
  return v !== undefined && /^-?[0-9]+$/.test(v) ? Number(v) / 100000 : null;
}

const unit = (v: number): number => Math.min(1, Math.max(0, v));

function intAttr(node: XmlNode, name: string): number | null {
  const v = attr(node, name);
  return v !== undefined && /^-?[0-9]{1,9}$/.test(v) ? Number(v) : null;
}

/** scRGB linear component (100000ths) → sRGB 0..255. */
function gamma(v: number): number {
  const c = unit(v / 100000);
  return (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055) * 255;
}

/** A DrawingML colour element with its modifiers, or null when it cannot be read. */
export function dmlColor(el: XmlNode, theme: Theme): { rgb: Rgb; alpha: number } | null {
  let base: Rgb | null = null;
  if (el.name === 'a:srgbClr') base = hexRgb(attr(el, 'val'));
  else if (el.name === 'a:sysClr') base = sysColor(el);
  else if (el.name === 'a:prstClr') {
    const v = attr(el, 'val');
    base = v !== undefined && Object.hasOwn(PRESET, v) ? (PRESET[v] as Rgb) : null;
  } else if (el.name === 'a:schemeClr') {
    const v = attr(el, 'val') ?? '';
    base = Object.hasOwn(theme, v) ? (theme[v] as Rgb) : null;
  } else if (el.name === 'a:scrgbClr') {
    // Linear-light percentages (100000 = 100 %), gamma-encoded to sRGB.
    const r = intAttr(el, 'r');
    const g = intAttr(el, 'g');
    const b = intAttr(el, 'b');
    if (r !== null && g !== null && b !== null) base = [gamma(r), gamma(g), gamma(b)];
  } else if (el.name === 'a:hslClr') {
    // Hue in 60000ths of a degree; saturation and luminance in 100000ths.
    const h = intAttr(el, 'hue');
    const s = intAttr(el, 'sat');
    const l = intAttr(el, 'lum');
    if (h !== null && s !== null && l !== null) {
      base = fromHsl((((h / 21600000) % 1) + 1) % 1, unit(s / 100000), unit(l / 100000));
    }
  }
  if (base === null) return null;
  let rgb: Rgb = base;
  let alpha = 1;
  let lumMod: number | null = null;
  let lumOff: number | null = null;
  for (const m of el.children) {
    const v = pctAttr(m);
    if (v === null) continue;
    if (m.name === 'a:alpha') alpha = Math.min(1, Math.max(0, v));
    else if (m.name === 'a:lumMod') lumMod = v;
    else if (m.name === 'a:lumOff') lumOff = v;
    else if (m.name === 'a:shade') rgb = [rgb[0] * v, rgb[1] * v, rgb[2] * v];
    else if (m.name === 'a:tint') rgb = mix(rgb, WHITE, 1 - v);
  }
  if (lumMod !== null || lumOff !== null) {
    const [h, s, l] = toHsl(rgb);
    const nl = Math.min(1, Math.max(0, l * (lumMod ?? 1) + (lumOff ?? 0)));
    rgb = fromHsl(h, s, nl);
  }
  return { rgb, alpha };
}

export const FILL_NAMES = new Set(['a:noFill', 'a:solidFill', 'a:gradFill', 'a:blipFill', 'a:pattFill', 'a:grpFill']);
export const COLOR_NAMES = new Set(['a:srgbClr', 'a:sysClr', 'a:prstClr', 'a:schemeClr', 'a:scrgbClr', 'a:hslClr']);

/** A fill over the page. `sway`: how far (ΔE) something else under it, instead of the page, could move its colour. */
export interface Painted {
  rgb: Rgb;
  sway: number;
}

/** Colours closer than this do not stand out from each other (layers/whiteOnWhite.ts). */
export const STANDS_OUT = 25;

/** `c` at opacity `alpha` over `under`. */
export function over(under: Rgb, c: Rgb, alpha: number): Painted {
  return { rgb: alpha >= 1 ? c : mix(under, c, alpha), sway: alpha >= 1 ? 0 : (1 - alpha) * distance(BLACK, WHITE) };
}

function solid(colorParent: XmlNode, theme: Theme, under: Rgb): Painted | null {
  const el = colorParent.children.find((c) => COLOR_NAMES.has(c.name));
  if (el === undefined) return null;
  const c = dmlColor(el, theme);
  if (c === null || c.alpha <= 0) return null;
  return over(under, c.rgb, c.alpha);
}

/**
 * The fill of a DrawingML shape (`wps:wsp`) that holds a text box, or null when
 * it paints no one colour we can read (no fill, a picture, an unknown colour; a gradient: gradient.ts).
 * `under` is what a part-transparent fill is blended over.
 */
export function shapeFill(wsp: XmlNode, theme: Theme, under: Rgb): Painted | null {
  const spPr = firstChild(wsp, 'wps:spPr');
  const fill = spPr?.children.find((c) => FILL_NAMES.has(c.name));
  if (fill !== undefined) return fill.name === 'a:solidFill' ? solid(fill, theme, under) : null;
  const style = firstChild(wsp, 'wps:style');
  const ref = style !== undefined ? firstChild(style, 'a:fillRef') : undefined;
  if (ref === undefined || attr(ref, 'idx') === '0') return null;
  return solid(ref, theme, under);
}

/** Whether the colour in a fill is wholly transparent. */
const invisible = (fill: XmlNode): boolean =>
  fill.children.some((c) => COLOR_NAMES.has(c.name) && c.children.some((m) => m.name === 'a:alpha' && Number(attr(m, 'val') ?? NaN) === 0));

/** Whether a shape paints no fill at all, as opposed to one we cannot read (a picture). */
export function isUnfilled(shape: XmlNode): boolean {
  if (shape.name === 'wps:wsp') {
    const fill = firstChild(shape, 'wps:spPr')?.children.find((c) => FILL_NAMES.has(c.name));
    if (fill?.name === 'a:gradFill') return firstChild(fill, 'a:gsLst')?.children.every(invisible) === true;
    if (fill !== undefined) return fill.name === 'a:noFill' || (fill.name === 'a:solidFill' && invisible(fill));
    const style = firstChild(shape, 'wps:style');
    const ref = style !== undefined ? firstChild(style, 'a:fillRef') : undefined;
    return ref === undefined || attr(ref, 'idx') === '0';
  }
  const off = (v: string | undefined): boolean => v === 'f' || v === 'false';
  const sub = firstChild(shape, 'v:fill');
  const end = attr(sub ?? shape, 'type')?.startsWith('gradient') === true ? attr(sub ?? shape, 'o:opacity2') : '0';
  return off(attr(shape, 'filled')) || (sub !== undefined && (off(attr(sub, 'on')) || (vmlOpacity(attr(sub, 'opacity')) === 0 && vmlOpacity(end) === 0)));
}

/** The sixteen colour names VML knows; Word writes them for the plain ones ("red"). */
const VML_NAMED: Record<string, Rgb> = {
  white: [255, 255, 255], black: [0, 0, 0], gray: [128, 128, 128], silver: [192, 192, 192],
  red: [255, 0, 0], maroon: [128, 0, 0], yellow: [255, 255, 0], olive: [128, 128, 0],
  lime: [0, 255, 0], green: [0, 128, 0], aqua: [0, 255, 255], teal: [0, 128, 128],
  blue: [0, 0, 255], navy: [0, 0, 128], fuchsia: [255, 0, 255], purple: [128, 0, 128],
};

/** A VML colour: "#1f3864", "#fff", a name, each with an optional palette note ("black [3212]"); null when unreadable. */
export function vmlColor(raw: string): Rgb | null {
  const val = raw.trim().split(/\s+/)[0] ?? '';
  if (/^#[0-9a-fA-F]{6}$/.test(val)) return hexRgb(val.slice(1));
  if (/^#[0-9a-fA-F]{3}$/.test(val)) return hexRgb(val.slice(1).replace(/./g, (ch) => ch + ch));
  return Object.hasOwn(VML_NAMED, val) ? (VML_NAMED[val] as Rgb) : null;
}

const vmlOpacity = (raw: string | undefined): number | null => (raw === undefined ? 1 : vmlFraction(raw));

/** A VML share: "0.5", ".5", "50%", "32768f" (1/65536 units); null when unreadable. */
export function vmlFraction(raw: string): number | null {
  const v = raw.trim();
  let n: number;
  if (/^[0-9]{1,9}f$/.test(v)) n = Number(v.slice(0, -1)) / 65536;
  else if (/^[0-9]{0,6}(\.[0-9]{1,9})?%$/.test(v) && v !== '%') n = Number(v.slice(0, -1)) / 100;
  else if (/^[0-9]{0,6}(\.[0-9]{1,9})?$/.test(v) && v !== '') n = Number(v);
  else return null;
  return Math.min(1, Math.max(0, n));
}

/**
 * The fill of a VML shape that holds a `v:textbox` (VML defaults to a white
 * fill), or null when it paints nothing we can read: no fill, a non-solid fill
 * type, an unreadable colour or opacity. Part-transparent fills blend over `under`.
 */
export function vmlFill(shape: XmlNode, under: Rgb): Painted | null {
  const filled = attr(shape, 'filled');
  if (filled === 'f' || filled === 'false') return null;
  const sub = firstChild(shape, 'v:fill');
  let opacity: number | null = 1;
  if (sub !== undefined) {
    const on = attr(sub, 'on');
    if (on === 'f' || on === 'false') return null;
    const type = attr(sub, 'type');
    if (type !== undefined && type !== 'solid') return null;
    opacity = vmlOpacity(attr(sub, 'opacity'));
  }
  if (opacity === null || opacity <= 0) return null;
  const raw = attr(shape, 'fillcolor');
  const c = raw === undefined ? WHITE : vmlColor(raw);
  if (c === null) return null;
  return over(under, c, opacity);
}
