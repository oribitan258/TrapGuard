// Runs with font size below the 2pt threshold (DOCX micro-font injection).
// Port of layers/tiny_font.py. Step 5: per-run concealment only; conceal.ts
// joins and classifies.
import { pyRound } from '../../round';
import type { DocxRun } from '../model';

/** Also the PPTX limit (pptx/layers/whiteOnWhite.ts). */
export const TINY_THRESHOLD_PT = 2.0;

export function tinyFontDetails(run: DocxRun): Record<string, unknown> | null {
  const sizePt = run.sizePt;
  if (sizePt === null || sizePt >= TINY_THRESHOLD_PT) return null;
  return { size_pt: pyRound(sizePt, 4) };
}
