// z_index visual confirmation — the OffscreenCanvas half of "op-list draw-order +
// OffscreenCanvas uniformity" (CLAUDE.md). Port of z_index.py `_region_hidden`:
// render the page and check whether a covered text region comes back
// (near-)uniform. A region buried under an opaque object renders uniform (the
// text is genuinely not visible → hidden → flag); a visible warning on a shaded
// callout renders with text strokes (wide luminance range → NOT hidden → clean).
//
// The engine runs in a Worker (native OffscreenCanvas, no document). pdf.js never
// needs to draw glyphs correctly here: this probe only ever runs on regions an
// opaque object was painted OVER (draw-order pre-filter), so the region is the
// cover's flat color regardless of whether the buried glyphs rendered — making it
// font-data-independent (we ship no standard fonts).
import type { PdfPage } from './pdfjs';
import type { Rect } from './extract';

const UNIFORM_RANGE_MAX = 12; // gray range at/below which a region shows no text
// color_threshold's ΔE: a background at least this far from the text colour would make the text visible.
const VISIBLE_MIN = 25;
// Share of a span's ink box that must show glyph pixels for the text to count as seen on a contrasting background.
// Measured 2026-12-07 on every white span over a dark fill in the 66 dev files + fixtures (Word, PowerPoint,
// PyMuPDF): words >= 0.067, lone punctuation >= 0.028; only isolated 5 pt digits fall below. A single decoy mark
// inside a long hidden span stays far under it.
export const MIN_GLYPH_SHARE = 0.02;
// A render slower than this is abandoned (the probe rejects): color_threshold then judges against a white page (never
// "visible"), so a heavy page cannot push a detected trap past the bridge's 25 s scan deadline.
export const RENDER_TIME_LIMIT_MS = 8000;

type Rgb = [number, number, number];

export interface RegionStats {
  /** Per-channel median of every rendered pixel in the region. */
  bg: Rgb;
  /** Share of the region's pixels at least half-way from `bg` to the text colour: the glyphs that show. */
  glyphShare: number;
}

export interface RegionProbe {
  /** Some picture of the page could not be decoded, so it was not drawn: what the render shows there proves nothing. */
  readonly missingPicture: boolean;
  /** False when there was no canvas to draw on: the answers then prove nothing. */
  readonly rendered: boolean;
  hidden(rect: Rect): boolean;
  /** Pixel statistics of `rect` for text of colour `fg`; null when there is nothing rendered to read. */
  inspect(rect: Rect, fg: readonly [number, number, number]): RegionStats | null;
  /**
   * The colour painted under text of colour `fg` inside `rect`: the per-channel median of every rendered pixel.
   * Glyphs cover a minority of their box, and counting them only pulls the median toward `fg` (toward hidden).
   * Leaving out pixels that match `fg` would be wrong: on a white page they ARE the background, and a dark rule
   * or a neighbouring line's descenders would then decide the colour alone. Null when the page could not be
   * rendered, or when the median stands out from `fg` but too few pixels show the glyphs (MIN_GLYPH_SHARE): the
   * text is then not visible there (clipped, covered, drawn elsewhere, or a lone decoy mark), never "visible".
   */
  background(rect: Rect, fg: readonly [number, number, number]): Rgb | null;
  /** Share of the pixels of `rect` that do not stand out from `fg` (ΔE < 25); null when nothing is rendered there. */
  blend(rect: Rect, fg: readonly [number, number, number]): number | null;
}

function median(values: number[]): number {
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)] ?? 0;
}

const NO_RENDER: RegionProbe = { rendered: false, missingPicture: false, hidden: () => false, inspect: () => null, background: () => null, blend: () => null };

/**
 * Lazily render the page at most once, shared by every layer that needs pixels. A render failure or timeout is
 * passed on to each caller (z_index fails the scan as before; color_threshold falls back to a white page).
 */
export function lazyRegionProbe(page: PdfPage, timeLimitMs = RENDER_TIME_LIMIT_MS): () => Promise<RegionProbe> {
  let probe: Promise<RegionProbe> | null = null;
  return () => (probe ??= makeRegionProbe(page, timeLimitMs));
}

/** pdf.js stores null for a picture it failed to decode (JPEG 2000 and JBIG2 need a wasm file that is not shipped). */
function hasMissingPicture(page: PdfPage): boolean {
  const stores = [page.objs, page.commonObjs] as unknown as Iterable<[string, unknown]>[];
  try {
    return stores.some((store) => [...store].some(([id, data]) => data === null && id.includes('img')));
  } catch {
    return false;
  }
}

/** Clamp a viewport rectangle to the canvas: [x, y, width, height], or null when nothing of it is on the canvas. */
export function clampToCanvas(
  vx0: number, vy0: number, vx1: number, vy1: number, w: number, h: number,
): [number, number, number, number] | null {
  const x0 = Math.min(vx0, vx1);
  const x1 = Math.max(vx0, vx1);
  const y0 = Math.min(vy0, vy1);
  const y1 = Math.max(vy0, vy1);
  if (x1 < 0 || y1 < 0 || x0 >= w || y0 >= h) return null;
  const left = Math.max(0, Math.floor(x0));
  const top = Math.max(0, Math.floor(y0));
  const right = Math.min(w, Math.max(left + 1, Math.ceil(x1)));
  const bottom = Math.min(h, Math.max(top + 1, Math.ceil(y1)));
  return [left, top, right - left, bottom - top];
}

/**
 * Two opposite corners of a page rectangle in viewport coordinates. pdf.js dropped `convertToViewportRectangle` in 6.1;
 * without it every answer of the probe failed, and white text was judged against an assumed white page.
 */
export function toViewport(rect: Rect, t: readonly number[]): Rect {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = t;
  return [rect[0] * a + rect[1] * c + e, rect[0] * b + rect[1] * d + f, rect[2] * a + rect[3] * c + e, rect[2] * b + rect[3] * d + f];
}

/** Render the page once at 72dpi (scale 1) and return a region probe. */
export async function makeRegionProbe(page: PdfPage, timeLimitMs = RENDER_TIME_LIMIT_MS): Promise<RegionProbe> {
  const viewport = page.getViewport({ scale: 1 });
  const w = Math.max(1, Math.ceil(viewport.width));
  const h = Math.max(1, Math.ceil(viewport.height));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', {
    willReadFrequently: true,
  }) as OffscreenCanvasRenderingContext2D | null;
  if (!ctx) return NO_RENDER;

  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, w, h);
  const task = page.render({
    canvasContext: ctx as unknown as CanvasRenderingContext2D,
    canvas: canvas as unknown as HTMLCanvasElement,
    viewport,
    background: 'white',
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeLimitMs);
  });
  const rendered = task.promise.then(() => true);
  rendered.catch(() => undefined); // a cancelled render rejects after the race is settled
  const done = await Promise.race([rendered, timedOut]).finally(() => clearTimeout(timer));
  if (!done) {
    task.cancel();
    throw new Error(`page render exceeded ${timeLimitMs} ms`);
  }

  const pixels = (rect: Rect): Uint8ClampedArray | null => {
    const [vx0, vy0, vx1, vy1] = toViewport(rect, viewport.transform);
    const r = clampToCanvas(vx0, vy0, vx1, vy1, w, h);
    return r === null ? null : ctx.getImageData(r[0], r[1], r[2], r[3]).data;
  };

  const inspect = (rect: Rect, fg: readonly [number, number, number]): RegionStats | null => {
    const data = pixels(rect);
    if (data === null || data.length === 0) return null;
    const rs: number[] = [];
    const gs: number[] = [];
    const bs: number[] = [];
    for (let i = 0; i < data.length; i += 4) {
      rs.push(data[i] ?? 0);
      gs.push(data[i + 1] ?? 0);
      bs.push(data[i + 2] ?? 0);
    }
    const bg: Rgb = [median(rs), median(gs), median(bs)];
    const gap = Math.hypot(bg[0] - fg[0], bg[1] - fg[1], bg[2] - fg[2]);
    let glyph = 0;
    for (let i = 0; i < data.length; i += 4) {
      const d = Math.hypot((data[i] ?? 0) - fg[0], (data[i + 1] ?? 0) - fg[1], (data[i + 2] ?? 0) - fg[2]);
      if (d <= gap / 2) glyph++;
    }
    return { bg, glyphShare: glyph / (data.length / 4) };
  };

  let whole: Uint8ClampedArray | null = null;
  return {
    rendered: true,
    missingPicture: hasMissingPicture(page),
    inspect,
    blend(rect: Rect, fg: readonly [number, number, number]): number | null {
      const [vx0, vy0, vx1, vy1] = toViewport(rect, viewport.transform);
      const r = clampToCanvas(vx0, vy0, vx1, vy1, w, h);
      if (r === null) return null;
      const [left, top, width, height] = r;
      // Asked for every letter of a page: one read of the whole page instead of one per letter.
      const data = (whole ??= ctx.getImageData(0, 0, w, h).data);
      let same = 0;
      for (let y = top; y < top + height; y++) {
        for (let i = (y * w + left) * 4, end = i + width * 4; i < end; i += 4) {
          const dr = (data[i] ?? 0) - fg[0], dg = (data[i + 1] ?? 0) - fg[1], db = (data[i + 2] ?? 0) - fg[2];
          if (dr * dr + dg * dg + db * db < VISIBLE_MIN * VISIBLE_MIN) same++;
        }
      }
      return width * height === 0 ? null : same / (width * height);
    },
    background(rect: Rect, fg: readonly [number, number, number]): Rgb | null {
      const st = inspect(rect, fg);
      if (st === null) return null;
      const gap = Math.hypot(st.bg[0] - fg[0], st.bg[1] - fg[1], st.bg[2] - fg[2]);
      if (gap < VISIBLE_MIN || st.glyphShare >= MIN_GLYPH_SHARE) return st.bg;
      return null;
    },
    hidden(rect: Rect): boolean {
      const data = pixels(rect);
      if (data === null) return false;
      let mn = 255;
      let mx = 0;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i] ?? 0;
        const g = data[i + 1] ?? 0;
        const b = data[i + 2] ?? 0;
        const lum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
        if (lum < mn) mn = lum;
        if (lum > mx) mx = lum;
      }
      return mx - mn <= UNIFORM_RANGE_MAX;
    },
  };
}
