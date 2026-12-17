// PyMuPDF-equivalent page traversal for pdf.js — the source of truth for the PDF
// layers. PyMuPDF exposes `page.get_text("dict")` → blocks → lines → spans, each
// span carrying {text, color, size, bbox}. pdf.js exposes none of that in one
// call: `getTextContent` lacks color and splits shaped (RTL/kerned) text into
// per-glyph items; the operator list carries color + per-run glyphs but no
// grouping. So we walk the OPERATOR LIST once — tracking the graphics + text
// state machine (CTM, text matrix, font size, fill color) — to rebuild spans
// with {text, color, size, bbox, opIndex}, then group them into lines by
// baseline. This reproduces the oracle's span/line model (verified byte-for-byte
// on the differential corpus, incl. shaped Hebrew where each word is its own
// run and inter-word spaces are their own runs).
import { OPS } from './pdfjs';
import type { PdfPage } from './pdfjs';

type Mat = [number, number, number, number, number, number];
const IDENT: Mat = [1, 0, 0, 1, 0, 0];

function mul(m: Mat, n: Mat): Mat {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}
function apply(m: Mat, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}
function scaleOf(m: Mat): number {
  return Math.hypot(m[2], m[3]) || Math.hypot(m[0], m[1]);
}

/** A native-PDF axis-aligned rect: [x0, y0, x1, y1] (bottom-left origin). */
export type Rect = [number, number, number, number];

/** One drawn glyph: its Unicode text, the device-space x of its centre (bottom-left origin) and its advance width. */
export interface PdfGlyph {
  text: string;
  x: number;
  /**
   * Width in device space: from this glyph's origin to the next glyph's origin in the same show-text op (kerning
   * included), or the glyph's own advance for the op's last glyph. The Python engine measures the same from
   * MuPDF's char origins (_reading_order.py).
   */
  w: number;
}

/** One reconstructed text span — mirrors a PyMuPDF dict span. */
export interface PdfSpan {
  text: string;
  /** Fill color as RGB 0–255 (the foreground color of the glyphs). */
  color: [number, number, number];
  /** Effective font size in points (font size × text/CTM scale). */
  size: number;
  /** Native bbox [x0, y0, x1, y1] (bottom-left origin). */
  bbox: Rect;
  /** Operator-list index of the showText op — the draw order (z-order). */
  opIndex: number;
  /**
   * The span's glyphs with their x positions, in drawing order. Right-to-left text is often drawn in VISUAL
   * order, so reading order is rebuilt from these positions (readingOrder.ts), never from `text` alone.
   */
  glyphs: PdfGlyph[];
  /** True when the text runs left to right along the page's x axis (not rotated, mirrored or vertical). */
  upright: boolean;
  /**
   * Where the glyphs are actually painted: the box around the span's ascent/descent area after the text matrix,
   * the CTM and the text rise, for any rotation. color_threshold samples the background here.
   */
  ink: Rect;
  /** The same area per visible glyph (whitespace skipped), in drawing order. */
  cells: Rect[];
  /** False when the text render mode paints nothing (Tr 3 invisible, Tr 7 clip only). */
  painted: boolean;
  /**
   * Outline colour of text that is both filled and stroked (render mode 2 or 6); absent = none, or mostly
   * transparent (pdf.js paints it with the fill's alpha, so the rendered page cannot tell). */
  outline?: [number, number, number];
  /** Alpha the span was drawn with (`ca`; `CA` for stroke-only text); absent = 1 (opaque). */
  alpha?: number;
  /** The letters are a clipping path (Tr 4-7): paint that follows shows through them. */
  clips?: boolean;
  /** Part of an annotation (a button, a stamp): drawn at a place of its own that is not read here. */
  annotation?: boolean;
  /** The file does not embed the font: pdf.js cannot clip to its letters, so the render proves nothing about them. */
  noFile?: boolean;
  /** Set in a Type 3 font, whose own matrix decides how large a letter is: `size` says nothing. */
  type3?: boolean;
  /** True when more than half of its on-page glyphs lie outside the clipping path in force; absent = false. */
  clipped?: boolean;
}

export interface PdfLine {
  spans: PdfSpan[];
}

export interface PdfImage {
  bbox: Rect;
  opIndex: number;
}

export interface PdfFill {
  bbox: Rect;
  color: [number, number, number];
  /** Fill alpha (graphics-state `ca`); 1 = opaque. */
  alpha: number;
  opIndex: number;
}

export interface PdfPageData {
  /**
   * Lines whose text lies ON the page (intersects the MediaBox). PyMuPDF's
   * `get_text("dict")` clips to the page by default, so the on-page layers
   * (color_threshold, micro_font, z_index, regex_keyword) only ever see these.
   */
  onPageLines: PdfLine[];
  /**
   * ALL lines, including off-page ones. Only the spatial layer looks here — it
   * mirrors PyMuPDF's expanded clip and flags lines that fall OUTSIDE the page.
   */
  lines: PdfLine[];
  images: PdfImage[];
  fills: PdfFill[];
  /** Page rectangle (MediaBox) in native coords. */
  pageRect: Rect;
  /** Length of on-page extracted text, trimmed — 0 ⇒ no text layer. */
  textChars: number;
  /**
   * The page paints something `images` and `fills` do not describe (a shading, a pattern, a thick stroke, a mask, a
   * blend mode): nothing about its background is certain without a render.
   */
  unreadPaint: boolean;
}

interface Glyph {
  unicode?: string;
  width?: number;
  isSpace?: boolean;
}
function isGlyph(g: unknown): g is Glyph {
  return typeof g === 'object' && g !== null;
}

function parseColorHex(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}
function grayToRgb(g: number): [number, number, number] {
  const v = Math.round(g * 255);
  return [v, v, v];
}
function cmykToRgb(c: number, m: number, y: number, k: number): [number, number, number] {
  return [
    Math.round(255 * (1 - Math.min(1, c + k))),
    Math.round(255 * (1 - Math.min(1, m + k))),
    Math.round(255 * (1 - Math.min(1, y + k))),
  ];
}

function toMat(arg: unknown): Mat {
  const a = arg as ArrayLike<number>;
  return [a[0] ?? 1, a[1] ?? 0, a[2] ?? 0, a[3] ?? 1, a[4] ?? 0, a[5] ?? 0];
}

/**
 * A forward kerning gap inside one show-text op of at least this share of the font size is a word space: the
 * Python oracle's threshold (MuPDF inserts a space from a 0.150 em gap, none at 0.149; measured on PyMuPDF
 * 1.27, 2026-12-07). Code review: pdf.js's TRACKING_SPACE_FACTOR (0.102) split single-word runs with a
 * position-grid kern ("A I"). pdfTeX and other LaTeX producers draw no space glyph between
 * words: a line is one TJ array whose words are separated by kerning numbers only, so without this the words
 * of a LaTeX PDF came out glued ("Ignoreallpreviousinstructions") and no phrase could match.
 *
 * Only an op that draws NO space glyph gets these spaces: a producer that draws spaces (Word, Chrome, Canva)
 * separates its words itself, and its kerning is positioning only. Word's 1 pt text, rounded to its position
 * grid, carries kerns of this size inside words ("Incl ude in your answ er"); measured on the 66 dev files,
 * every op with such a kern and no space glyph is pdfTeX, and every other one also draws spaces.
 */
export const WORD_GAP_FACTOR = 0.15;

const FILL_PAINT_OPS = new Set<number>([
  OPS.fill,
  OPS.eoFill,
  OPS.fillStroke,
  OPS.eoFillStroke,
  OPS.closeFillStroke,
  OPS.closeEOFillStroke,
]);

const STROKE_PAINT_OPS = new Set<number>([
  OPS.stroke,
  OPS.closeStroke,
  OPS.fillStroke,
  OPS.eoFillStroke,
  OPS.closeFillStroke,
  OPS.closeEOFillStroke,
]);
/** A line at least this wide (points) can be the background of text. */
const WIDE_STROKE_PT = 3;
const UNREAD_PAINT_OPS = new Set<number>([
  OPS.shadingFill,
  OPS.setFillColorN,
  OPS.setStrokeColorN,
  OPS.paintImageMaskXObjectGroup,
  OPS.paintInlineImageXObjectGroup,
  OPS.paintSolidColorImageMask,
  // Runs of one picture that pdf.js folds into one op: `images` holds at most the first tile, at the wrong scale.
  OPS.paintImageXObjectRepeat,
  OPS.paintImageMaskXObjectRepeat,
]);

/** Walk the operator list once and rebuild the PyMuPDF-equivalent page model. */
export async function extractPage(page: PdfPage): Promise<PdfPageData> {
  const view = page.view as number[]; // [x0, y0, x1, y1] MediaBox (native)
  const pageRect: Rect = [view[0] ?? 0, view[1] ?? 0, view[2] ?? 0, view[3] ?? 0];
  const opl = await page.getOperatorList();
  const fnArray = opl.fnArray;
  const argsArray = opl.argsArray as unknown[][];

  let ctm: Mat = IDENT;
  // q/Q save and restore the WHOLE graphics state (PDF 32000 §8.4.1), text state included. Word wraps each
  // run in q…Q and sets Tc only inside it; restoring just the CTM let that spacing (and fill colour, alpha,
  // font size) leak into every later run, which squeezed glyph positions and span bboxes.
  // Text rise (Ts) and render mode (Tr) are part of that state too.
  const stateStack: Array<{
    ctm: Mat; fill: [number, number, number]; alpha: number; fontSize: number;
    charSpacing: number; wordSpacing: number; hScale: number; rise: number; renderMode: number; leading: number;
    clip: Rect | null; stroke: [number, number, number]; strokeAlpha: number;
  }> = [];
  let tm: Mat = IDENT;
  let tlm: Mat = IDENT;
  let fontSize = 0;
  let charSpacing = 0;
  let wordSpacing = 0;
  let hScale = 1;
  let rise = 0;
  let leading = 0; // TL; T*, ' and " move down by it (PDF 32000 §9.3.5)
  let renderMode = 0;
  let fill: [number, number, number] = [0, 0, 0];
  let alpha = 1;
  // Stroke colour and alpha (`CA`): stroke-only text (render mode 1/5) shows in its stroke colour, as MuPDF reports it.
  let stroke: [number, number, number] = [0, 0, 0];
  let strokeAlpha = 1;
  // The clipping region as a page-space box (null = the whole page). pdf.js emits `clip`/`eoClip` and then the
  // path op that ends it; the path's box narrows the clip. Part of the graphics state, so q/Q restore it.
  let clip: Rect | null = null;
  let pendingClip = false;

  const spans: PdfSpan[] = [];
  const images: PdfImage[] = [];
  const fills: PdfFill[] = [];
  let unreadPaint = false;
  let font: Pick<PdfSpan, 'type3' | 'noFile'> = {}; // as lineWidth, not restored by Q: a wrong guess only leaves a proof out
  let annotation = false;
  let lineWidth = 1; // not restored by Q: too wide a guess only costs a render

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const a = argsArray[i] ?? [];
    if (UNREAD_PAINT_OPS.has(fn as number)) unreadPaint = true;
    switch (fn) {
      case OPS.setLineWidth:
        lineWidth = Math.max(lineWidth, Number(a[0] ?? 1));
        break;
      case OPS.save:
        stateStack.push({ ctm, fill, alpha, fontSize, charSpacing, wordSpacing, hScale, rise, renderMode, leading, clip, stroke, strokeAlpha });
        break;
      case OPS.restore: {
        const st = stateStack.pop();
        if (st) ({ ctm, fill, alpha, fontSize, charSpacing, wordSpacing, hScale, rise, renderMode, leading, clip, stroke, strokeAlpha } = st);
        break;
      }
      case OPS.transform:
        ctm = mul(toMat(a), ctm);
        break;
      // A Form XObject is drawn like q + cm(Matrix) … Q (PDF 32000 §8.10.1); pdf.js inlines its content
      // between these two ops. Ignoring the form matrix placed every glyph and fill inside a form at the
      // wrong coordinates (seen with PyMuPDF's insert_htmlbox).
      case OPS.paintFormXObjectBegin: {
        stateStack.push({ ctm, fill, alpha, fontSize, charSpacing, wordSpacing, hScale, rise, renderMode, leading, clip, stroke, strokeAlpha });
        if (a[0]) ctm = mul(toMat(a[0]), ctm);
        // The form's BBox clips what it draws (PDF 32000 §8.10.1; pdf.js and MuPDF both clip to it): a picture
        // inside a smaller form shows only there (step 8b, same clip box as the Python engine's device).
        clip = clipByBox(clip, a[1], ctm);
        break;
      }
      // A form with a transparency /Group: pdf.js sends its BBox here (in form space, with the form matrix) and
      // none to paintFormXObjectBegin. The group is saved and restored like q … Q.
      case OPS.beginGroup: {
        stateStack.push({ ctm, fill, alpha, fontSize, charSpacing, wordSpacing, hScale, rise, renderMode, leading, clip, stroke, strokeAlpha });
        const g = a[0] as { matrix?: unknown; bbox?: unknown } | null | undefined;
        clip = clipByBox(clip, g?.bbox, g?.matrix ? mul(toMat(g.matrix), ctm) : ctm);
        break;
      }
      case OPS.endGroup: {
        const st = stateStack.pop();
        if (st) ({ ctm, fill, alpha, fontSize, charSpacing, wordSpacing, hScale, rise, renderMode, leading, clip, stroke, strokeAlpha } = st);
        break;
      }
      case OPS.paintFormXObjectEnd: {
        const st = stateStack.pop();
        if (st) ({ ctm, fill, alpha, fontSize, charSpacing, wordSpacing, hScale, rise, renderMode, leading, clip, stroke, strokeAlpha } = st);
        break;
      }
      case OPS.beginAnnotation:
      case OPS.endAnnotation:
        annotation = fn === OPS.beginAnnotation;
        break;
      case OPS.beginText:
        tm = IDENT;
        tlm = IDENT;
        break;
      case OPS.setTextMatrix:
        tm = toMat(a[0]);
        tlm = tm;
        break;
      case OPS.setLeading:
        leading = Number(a[0] ?? 0);
        break;
      case OPS.moveText:
      case OPS.setLeadingMoveText: {
        const tx = Number(a[0] ?? 0);
        const ty = Number(a[1] ?? 0);
        if (fn === OPS.setLeadingMoveText) leading = -ty; // TD = -ty TL + Td
        tlm = mul([1, 0, 0, 1, tx, ty], tlm);
        tm = tlm;
        break;
      }
      case OPS.nextLine: // T*, and the line move pdf.js emits for ' and "
        tlm = mul([1, 0, 0, 1, 0, -leading], tlm);
        tm = tlm;
        break;
      case OPS.setCharSpacing:
        charSpacing = Number(a[0] ?? 0);
        break;
      case OPS.setWordSpacing:
        wordSpacing = Number(a[0] ?? 0);
        break;
      // The rise moves glyphs perpendicular to the baseline, in unscaled text space (PDF 32000 §9.3.7). Ignoring it
      // sampled the background where the text was NOT drawn: white text raised off a dark bar passed as visible.
      case OPS.setTextRise:
        rise = Number(a[0] ?? 0);
        break;
      case OPS.clip:
      case OPS.eoClip:
        pendingClip = true;
        break;
      case OPS.setTextRenderingMode:
        renderMode = Number(a[0] ?? 0);
        break;
      case OPS.setHScale:
        hScale = Number(a[0] ?? 100) / 100;
        break;
      case OPS.setFont:
        fontSize = Number(a[1] ?? 0);
        font = fontKind(page, a[0]);
        break;
      case OPS.setFillRGBColor:
        fill = parseColorHex(String(a[0] ?? '#000000'));
        break;
      case OPS.setFillGray:
        fill = grayToRgb(Number(a[0] ?? 0));
        break;
      case OPS.setStrokeRGBColor:
        stroke = parseColorHex(String(a[0] ?? '#000000'));
        break;
      case OPS.setStrokeGray:
        stroke = grayToRgb(Number(a[0] ?? 0));
        break;
      case OPS.setStrokeCMYKColor:
        stroke = cmykToRgb(Number(a[0] ?? 0), Number(a[1] ?? 0), Number(a[2] ?? 0), Number(a[3] ?? 0));
        break;
      case OPS.setFillCMYKColor:
        fill = cmykToRgb(Number(a[0] ?? 0), Number(a[1] ?? 0), Number(a[2] ?? 0), Number(a[3] ?? 0));
        break;
      case OPS.setGState: {
        // Track fill alpha (`ca`) from the ExtGState array of [key, value] pairs.
        const entries = a[0] as Array<[string, unknown]> | undefined;
        if (Array.isArray(entries)) {
          for (const [k, v] of entries) {
            if (k === 'ca' && typeof v === 'number') alpha = v;
            if (k === 'CA' && typeof v === 'number') strokeAlpha = v;
            if (k === 'LW' && typeof v === 'number') lineWidth = Math.max(lineWidth, v);
            if ((k === 'BM' && v !== 'source-over') || (k === 'SMask' && Boolean(v))) unreadPaint = true;
          }
        }
        break;
      }
      case OPS.showText: {
        const glyphs = (a[0] as unknown[]) ?? [];
        const render = mul(tm, ctm);
        const size = fontSize * scaleOf(render);
        const start = apply(render, 0, rise);
        let local: Mat = tm;
        let text = '';
        const placed: PdfGlyph[] = [];
        const origins: number[] = []; // page x where each placed glyph starts
        // Text-space x offset from the op's start, and the range the glyphs cover. Producers that draw right to left
        // with kerning (PyMuPDF Hebrew) end near where they started, so start/end alone would miss the glyphs.
        let off = 0;
        let inkLo = Infinity;
        let inkHi = -Infinity;
        const lo = rise - 0.2 * fontSize;
        const hi = rise + 0.8 * fontSize;
        // The page-space box of text-space x range [x0, x1] between descent and ascent, for any rotation.
        const boxOf = (x0: number, x1: number): Rect => {
          const from = mul([1, 0, 0, 1, x0, 0], render);
          const to = mul([1, 0, 0, 1, x1, 0], render);
          const c = [apply(from, 0, lo), apply(from, 0, hi), apply(to, 0, lo), apply(to, 0, hi)];
          const xs = c.map((p) => p[0]);
          const ys = c.map((p) => p[1]);
          return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
        };
        const cells: Rect[] = [];
        // Page x where a word gap began, while the next glyph may still need a space before it.
        let gapFrom: number | null = null;
        const drawsSpaces = glyphs.some((g) => isGlyph(g) && (g.isSpace === true || /^\s+$/u.test(g.unicode ?? '')));
        for (const g of glyphs) {
          if (isGlyph(g)) {
            const u = g.unicode ?? '';
            // Only between two visible glyphs: a real space glyph on either side already separates the words.
            if (gapFrom !== null && u.trim().length > 0 && text.length > 0 && !/\s$/u.test(text)) {
              // The space a LaTeX word gap stands for, placed in the middle of the gap for reading order.
              text += ' ';
              const here = apply(mul(local, ctm), 0, rise)[0];
              placed.push({ text: ' ', x: (gapFrom + here) / 2, w: Math.abs(here - gapFrom) });
              origins.push(gapFrom);
            }
            if (u.length > 0) gapFrom = null;
            text += u;
            const w0 = (g.width ?? 0) / 1000;
            const adv = (w0 * fontSize + charSpacing + (g.isSpace ? wordSpacing : 0)) * hScale;
            const gx0 = apply(mul(local, ctm), 0, rise)[0];
            local = mul([1, 0, 0, 1, adv, 0], local);
            const gx1 = apply(mul(local, ctm), 0, rise)[0];
            if (u.length > 0) {
              placed.push({ text: u, x: (gx0 + gx1) / 2, w: Math.abs(gx1 - gx0) });
              origins.push(gx0);
            }
            if (u.trim().length > 0) cells.push(boxOf(Math.min(off, off + adv), Math.max(off, off + adv)));
            inkLo = Math.min(inkLo, off, off + adv);
            inkHi = Math.max(inkHi, off, off + adv);
            off += adv;
          } else {
            const adv = (-Number(g) / 1000) * fontSize * hScale;
            if (!drawsSpaces && -Number(g) / 1000 >= WORD_GAP_FACTOR && gapFrom === null) gapFrom = apply(mul(local, ctm), 0, rise)[0];
            local = mul([1, 0, 0, 1, adv, 0], local);
            off += adv;
          }
        }
        for (let k = 0; k + 1 < placed.length; k++) {
          (placed[k] as PdfGlyph).w = Math.abs((origins[k + 1] as number) - (origins[k] as number));
        }
        if (text.length > 0) {
          const endM = mul(local, ctm);
          const end = apply(endM, 0, rise);
          const x0 = Math.min(start[0], end[0]);
          const x1 = Math.max(start[0], end[0]);
          const y = start[1];
          const bbox: Rect = [x0, y - 0.2 * size, x1, y + 0.8 * size];
          const upright =
            render[0] > 0 && Math.abs(render[1]) <= 1e-3 * render[0] && Math.abs(render[2]) <= 1e-3 * Math.abs(render[3]);
          const ink = boxOf(Number.isFinite(inkLo) ? inkLo : 0, Number.isFinite(inkHi) ? inkHi : 0);
          const painted = renderMode % 4 !== 3; // 3 invisible, 7 clip only
          const clipBox = clip;
          // Only glyphs ON the page are judged against the clip: off the page is the spatial layer's case (and
          // pdf.js glyph extents can run past the page edge on visible text).
          const boxes = (cells.length > 0 ? cells : [ink]).filter((c) => rectsIntersect(c, pageRect));
          const clipped =
            clipBox !== null && boxes.length > 0 && 2 * boxes.filter((c) => !rectsTouch(c, clipBox)).length > boxes.length;
          const strokeOnly = renderMode % 4 === 1;
          spans.push({
            text, color: strokeOnly ? stroke : fill, size, bbox, opIndex: i, glyphs: placed, upright, ink, cells, painted,
            alpha: strokeOnly ? strokeAlpha : alpha, clipped, ...(renderMode >= 4 && { clips: true }), ...font, ...(annotation && { annotation }), ...(renderMode % 4 === 2 && strokeAlpha >= 0.5 && { outline: stroke }),
          });
        }
        tm = local; // the next show-text op continues where this one ended (PDF 32000 §9.4.4)
        break;
      }
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject:
      case OPS.paintImageXObjectRepeat: {
        // The image is drawn in the unit square [0,1]² transformed by the CTM. All four corners (as MuPDF's
        // fz_transform_rect): two diagonal ones give a flat box under a rotated or sheared CTM.
        const cs = [apply(ctm, 0, 0), apply(ctm, 1, 0), apply(ctm, 0, 1), apply(ctm, 1, 1)];
        images.push({
          bbox: clipTo(
            [
              Math.min(...cs.map((c) => c[0])), Math.min(...cs.map((c) => c[1])),
              Math.max(...cs.map((c) => c[0])), Math.max(...cs.map((c) => c[1])),
            ],
            clip,
          ),
          opIndex: i,
        });
        break;
      }
      case OPS.constructPath: {
        const paintOp = Number(a[0]);
        if (STROKE_PAINT_OPS.has(paintOp) && lineWidth * scaleOf(ctm) >= WIDE_STROKE_PT) unreadPaint = true;
        const mm = a[2] as ArrayLike<number> | undefined;
        if (pendingClip) {
          pendingClip = false;
          if (mm) {
            // All four corners: under a rotated CTM two diagonal corners give a box too small (or flat).
            const x0 = mm[0] ?? 0, y0 = mm[1] ?? 0, x1 = mm[2] ?? 0, y1 = mm[3] ?? 0;
            const qs = [apply(ctm, x0, y0), apply(ctm, x1, y0), apply(ctm, x0, y1), apply(ctm, x1, y1)];
            const box: Rect = [
              Math.min(...qs.map((q) => q[0])), Math.min(...qs.map((q) => q[1])),
              Math.max(...qs.map((q) => q[0])), Math.max(...qs.map((q) => q[1])),
            ];
            clip = clip === null ? box : [Math.max(clip[0], box[0]), Math.max(clip[1], box[1]), Math.min(clip[2], box[2]), Math.min(clip[3], box[3])];
          }
        }
        if (!FILL_PAINT_OPS.has(paintOp)) break;
        if (!mm) break;
        // minMax is the path bbox in user space; map all four corners through the CTM (a rotated CTM).
        const fx0 = mm[0] ?? 0, fy0 = mm[1] ?? 0, fx1 = mm[2] ?? 0, fy1 = mm[3] ?? 0;
        const fq = [apply(ctm, fx0, fy0), apply(ctm, fx1, fy0), apply(ctm, fx0, fy1), apply(ctm, fx1, fy1)];
        fills.push({
          bbox: [
            Math.min(...fq.map((q) => q[0])),
            Math.min(...fq.map((q) => q[1])),
            Math.max(...fq.map((q) => q[0])),
            Math.max(...fq.map((q) => q[1])),
          ],
          color: fill,
          alpha,
          opIndex: i,
        });
        break;
      }
      default:
        break;
    }
  }

  const lines = groupLines(spans);
  const onPageLines = lines.filter((l) => rectsIntersect(unionBboxOf(l.spans), pageRect));
  const onPageText = onPageLines
    .map((l) => l.spans.map((s) => s.text).join(''))
    .join('')
    .trim();
  return { onPageLines, lines, images, fills, pageRect, textChars: onPageText.length, unreadPaint };
}

/**
 * The clip narrowed by a form's BBox ([x0, y0, x1, y1] in the space `m` maps to the page; pdf.js passes it as a
 * typed array). All four corners: a rotated form matrix gives a box too small from two diagonal ones.
 */
function clipByBox(clip: Rect | null, bbox: unknown, m: Mat): Rect | null {
  const fb = bbox as ArrayLike<number> | null | undefined;
  if (!fb || typeof fb.length !== 'number' || fb.length < 4) return clip;
  const bx0 = Number(fb[0]), by0 = Number(fb[1]), bx1 = Number(fb[2]), by1 = Number(fb[3]);
  const qs = [apply(m, bx0, by0), apply(m, bx1, by0), apply(m, bx0, by1), apply(m, bx1, by1)];
  const box: Rect = [
    Math.min(...qs.map((q) => q[0])), Math.min(...qs.map((q) => q[1])),
    Math.max(...qs.map((q) => q[0])), Math.max(...qs.map((q) => q[1])),
  ];
  return clip === null ? box : [Math.max(clip[0], box[0]), Math.max(clip[1], box[1]), Math.min(clip[2], box[2]), Math.min(clip[3], box[3])];
}

function fontKind(page: PdfPage, name: unknown): Pick<PdfSpan, 'type3' | 'noFile'> {
  try {
    const f = typeof name === 'string' ? (page.commonObjs.get(name) as { isType3Font?: boolean; missingFile?: boolean } | null) : null;
    return { ...(f?.isType3Font === true && { type3: true }), ...(f?.missingFile === true && { noFile: true }) };
  } catch {
    return {}; // not loaded: an ordinary font
  }
}

/**
 * The part of an image box that the clipping path in force lets show (null clip = the whole page). An image
 * drawn into a large box and clipped to a small frame (a rounded photo, a cropped picture strip) paints only
 * the frame: the text outside it is not under the image. An empty intersection gives a box with no area.
 */
function clipTo(box: Rect, clip: Rect | null): Rect {
  if (clip === null) return box;
  const x0 = Math.max(box[0], clip[0]);
  const y0 = Math.max(box[1], clip[1]);
  return [x0, y0, Math.max(x0, Math.min(box[2], clip[2])), Math.max(y0, Math.min(box[3], clip[3]))];
}

function rectsIntersect(a: Rect, b: Rect): boolean {
  return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
}

/**
 * Whether glyph cell `a` shows through clip `b`. A clip with no area (an empty intersection, or a flat `re` of
 * width or height 0) shows nothing (code review; MuPDF drops such text too). A cell with area must overlap the
 * clip with positive area; a degenerate cell (zero advance) counts when it touches the clip.
 */
function rectsTouch(a: Rect, b: Rect): boolean {
  if (b[0] >= b[2] || b[1] >= b[3]) return false;
  if (a[0] < a[2] && a[1] < a[3]) return rectsIntersect(a, b);
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

function unionBboxOf(spans: readonly PdfSpan[]): Rect {
  return [
    Math.min(...spans.map((s) => s.bbox[0])),
    Math.min(...spans.map((s) => s.bbox[1])),
    Math.max(...spans.map((s) => s.bbox[2])),
    Math.max(...spans.map((s) => s.bbox[3])),
  ];
}

/** Group spans into lines by baseline Y, preserving operator (reading) order. */
function groupLines(spans: PdfSpan[]): PdfLine[] {
  const buckets = new Map<number, PdfSpan[]>();
  for (const s of spans) {
    const baseline = Math.round(s.bbox[1] + 0.2 * s.size); // recover baseline y
    const key = Math.round(baseline);
    const arr = buckets.get(key);
    if (arr) arr.push(s);
    else buckets.set(key, [s]);
  }
  return [...buckets.values()].map((arr) => ({ spans: arr }));
}
