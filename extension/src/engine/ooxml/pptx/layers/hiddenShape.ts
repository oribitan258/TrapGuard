// Text in a shape PowerPoint does not draw (step 6, security review).
// Mirrors layers/pptx_hidden.py.
//
// Two-condition AND gate: structural anomaly (hidden="1" or "true" on the
// shape's own non-visual properties, or on an enclosing group: the Selection
// Pane's "hide") AND is_adversarial(shape text). Reported as hidden_attr, the
// layer of Word's hidden text (w:vanish), at the slide and shape.
import { steeringEvidenceInParagraphs } from '../../../evidence';
import { isAdversarial } from '../../../keywords';
import { plantedInstruction } from '../../../planted';
import type { ThreatItem } from '../../../schema';
import type { PptxShape, PptxSlide } from '../model';

/** `shown`: the slide's plainly shown text (whiteOnWhite.ts `shownText`), for the rules of frames.ts. */
export function scanHiddenShapes(slide: PptxSlide, slideNum: number, found?: Set<PptxShape>, shown?: () => string): ThreatItem[] {
  const threats: ThreatItem[] = [];
  // Session 15 (planted.ts): the slide's text that is not in a hidden shape.
  const visible = slide.shapes
    .filter((sh) => !sh.hidden && sh.text !== null)
    .map((sh) => sh.text)
    .join('\n');
  for (const shape of slide.shapes) {
    if (!shape.hidden || shape.text === null || found?.has(shape) === true) continue;
    const known = isAdversarial(shape.text, shown) || plantedInstruction(shape.text, visible);
    const evidence = known ? null : steeringEvidenceInParagraphs(shape.text, visible, shown ?? ''); // A1
    if (!known && evidence === null) continue;
    found?.add(shape);
    threats.push({
      layer: 'hidden_attr',
      severity: 'high',
      location: { slide: slideNum, shape_id: shape.shapeId },
      extracted_text: shape.text,
      details: { hidden_shape: true, ...(evidence !== null && { evidence }) },
    });
  }
  return threats;
}
