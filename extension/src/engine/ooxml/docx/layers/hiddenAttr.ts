// Hidden runs via the `w:vanish` attribute (DOCX hidden-text injection).
// Port of layers/hidden_attr.py. Step 5: this file says which runs are
// concealed; conceal.ts joins concealed runs and applies the second condition
// (is_adversarial) to the joined text.
import type { DocxRun } from '../model';

export function hiddenAttrDetails(run: DocxRun): Record<string, unknown> | null {
  return run.hidden === true ? { attribute: 'w:vanish' } : null;
}
