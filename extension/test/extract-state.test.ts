// extract.ts keeps the PDF graphics state the way a renderer does:
//  - q/Q save and restore the whole state (char spacing, fill colour, …), not only the CTM. Word sets Tc
//    inside q…Q for each space run; leaking it squeezed every later word.
//  - a Form XObject's matrix applies to everything drawn inside the form.
//  - the text rise (Ts) moves where glyphs are drawn, and it is restored by Q too.
import { describe, expect, it } from 'vitest';
import { openPdf } from '../src/engine/pdf/pdfjs';
import { extractPage, type PdfSpan } from '../src/engine/pdf/extract';
import { tinyPdf as pdf } from './helpers/tinyPdf';

async function spansOf(bytes: Uint8Array): Promise<PdfSpan[]> {
  const task = openPdf(bytes);
  const doc = await task.promise;
  const data = await extractPage(await doc.getPage(1));
  await task.destroy();
  return data.lines.flatMap((l) => l.spans);
}

const advance = (s: PdfSpan): number => (s.glyphs[1]?.x ?? 0) - (s.glyphs[0]?.x ?? 0);

describe('extract.ts graphics state', () => {
  it('char spacing set inside q…Q does not leak into later text', async () => {
    const spans = await spansOf(
      pdf('q BT /F1 12 Tf -5 Tc 100 700 Td (ab) Tj ET Q BT /F1 12 Tf 100 650 Td (ab) Tj ET'),
    );
    const [inside, after] = spans;
    expect(inside?.text).toBe('ab');
    expect(after?.text).toBe('ab');
    // Helvetica 'a' is 556/1000 em: 6.672 pt at 12 pt; the leaked Tc would have made it 1.672.
    expect(advance(after as PdfSpan)).toBeCloseTo(6.672, 2);
    expect(advance(inside as PdfSpan)).toBeCloseTo(6.672 - 5, 2);
  });

  it('fill colour set inside q…Q does not leak into later text', async () => {
    const spans = await spansOf(pdf('q 1 1 1 rg Q BT /F1 12 Tf 100 650 Td (visible) Tj ET'));
    expect(spans[0]?.color).toEqual([0, 0, 0]);
  });

  it("applies a form XObject's matrix to the text drawn inside it", async () => {
    const spans = await spansOf(
      pdf('q /Fm1 Do Q BT /F1 12 Tf 100 100 Td (page) Tj ET', {
        matrix: '1 0 0 1 0 500',
        content: 'BT /F1 12 Tf 100 100 Td (form) Tj ET',
      }),
    );
    const form = spans.find((s) => s.text === 'form');
    const page = spans.find((s) => s.text === 'page');
    // Baseline = bbox y0 + 0.2 × size.
    expect((form?.bbox[1] ?? 0) + 0.2 * 12).toBeCloseTo(600, 1);
    expect((page?.bbox[1] ?? 0) + 0.2 * 12).toBeCloseTo(100, 1);
  });

  it('places risen text where it is drawn, and Q restores the rise', async () => {
    const spans = await spansOf(pdf('q BT /F1 10 Tf 300 Ts 50 400 Td (up) Tj ET Q BT /F1 10 Tf 50 100 Td (flat) Tj ET'));
    const up = spans.find((s) => s.text === 'up');
    const flat = spans.find((s) => s.text === 'flat');
    expect((up?.bbox[1] ?? 0) + 0.2 * 10).toBeCloseTo(700, 1);
    expect(up?.ink[1]).toBeCloseTo(698, 1);
    expect((flat?.bbox[1] ?? 0) + 0.2 * 10).toBeCloseTo(100, 1);
  });

  it('ink covers rotated text; render mode 3 paints nothing', async () => {
    const spans = await spansOf(pdf('BT /F1 10 Tf 0 1 -1 0 100 100 Tm (rotated) Tj ET BT /F1 10 Tf 3 Tr 50 50 Td (gone) Tj ET'));
    const rot = spans.find((s) => s.text === 'rotated');
    // Rotated 90°: the glyphs run up from (100, 100); their ascent lies to the left of x = 100.
    expect(rot?.ink[0]).toBeCloseTo(92, 1);
    expect(rot?.ink[2]).toBeCloseTo(102, 1);
    expect((rot?.ink[3] ?? 0) - (rot?.ink[1] ?? 0)).toBeGreaterThan(30);
    expect(rot?.painted).toBe(true);
    expect(spans.find((s) => s.text === 'gone')?.painted).toBe(false);
  });
});
