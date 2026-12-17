// Vitest setup — make the Node test env look like the browser Worker the engine
// actually runs in, so the SAME engine code path is exercised. pdf.js v6 assumes
// APIs that are native in target Chrome/Edge but missing in Node 24:
//   * DOMMatrix / Path2D / ImageData / OffscreenCanvas — backed by @napi-rs/canvas
//     (prebuilt, Windows-friendly) so pdf.js can parse AND render (z_index).
// The recent JavaScript functions pdf.js also needs are NOT filled here: the engine brings them itself (src/engine/pdf/platform.ts),
// so every PDF test runs that file. In the production Worker the canvas classes are native; this file is test-only.
import { createCanvas, DOMMatrix, Path2D, ImageData } from '@napi-rs/canvas';

const g = globalThis as unknown as Record<string, unknown>;

g.DOMMatrix = DOMMatrix;
g.Path2D = Path2D;
g.ImageData = ImageData;
g.OffscreenCanvas = class {
  constructor(width: number, height: number) {
    // pdf.js turns every decoded picture into an ImageBitmap this way; without it pictures were never drawn in tests.
    const canvas = createCanvas(width, height);
    return Object.assign(canvas, {
      transferToImageBitmap: () => {
        bitmaps.add(canvas);
        return Object.assign(canvas, { close: () => undefined });
      },
    });
  }
};
// Node cannot transfer that stand-in between pdf.js's two halves, which share one realm here: hand it over as it is.
const bitmaps = new WeakSet<object>();
const clone = globalThis.structuredClone;
g.structuredClone = (value: unknown, options?: StructuredSerializeOptions): unknown =>
  options?.transfer?.some((t) => bitmaps.has(t)) ? value : clone(value, options);
