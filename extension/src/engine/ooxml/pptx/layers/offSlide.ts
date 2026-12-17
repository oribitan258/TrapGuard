// Detect shapes positioned off-slide in PPTX.
// Port of engine/trapguard_engine/layers/off_slide.py.
//
// Two-condition AND gate: structural anomaly AND is_adversarial(shape text).
// The anomaly: a negative left or top (the original rule), or (step 6) text that
// starts at or beyond the slide's right or bottom edge: the shape's left plus its
// left text inset (a:bodyPr lIns, 91440 EMU by default) at or past the slide
// width, or its top plus the top inset (tIns, 45720) at or past the height. A box
// whose edge sits 1 EMU inside the slide still draws its text outside (code
// review). Coordinates are in slide space, through any groups. Shapes without an
// a:off (None coords) or without text are skipped.
import { plantedInstruction } from '../../../planted';
import { steeringEvidenceInParagraphs } from '../../../evidence';
import { isAdversarial } from '../../../keywords';
import type { ThreatItem } from '../../../schema';
import { firstChild } from '../../xml';
import { num, type PptxShape, type PptxSlide } from '../model';

const L_INS = 91440;
const T_INS = 45720;

/** The text insets of a shape's a:bodyPr (defaults when absent); 0 for a table or picture. */
export function insets(shape: PptxShape): { l: number; t: number } {
  if (shape.node.name !== 'p:sp') return { l: 0, t: 0 };
  const txBody = firstChild(shape.node, 'p:txBody');
  const bodyPr = txBody !== undefined ? firstChild(txBody, 'a:bodyPr') : undefined;
  return { l: num(bodyPr, 'lIns') ?? L_INS, t: num(bodyPr, 'tIns') ?? T_INS };
}

/** Text that starts left of or above the slide, or at or beyond its right or bottom edge. */
export function isOffSlide(sh: PptxShape, size: { cx: number; cy: number } | null): boolean {
  if (sh.left === null || sh.top === null) return false;
  const i = insets(sh);
  return sh.left < 0 || sh.top < 0 || (size !== null && (sh.left + i.l >= size.cx || sh.top + i.t >= size.cy));
}

/** Wholly outside the slide: none of the shape is seen (one that merely starts left of it is). */
export function isOutside(sh: PptxShape, size: { cx: number; cy: number } | null): boolean {
  if (sh.left === null || sh.top === null) return false;
  const i = insets(sh);
  if (size !== null && (sh.left + i.l >= size.cx || sh.top + i.t >= size.cy)) return true;
  const b = sh.box;
  return b !== null && (b.x + b.cx <= 0 || b.y + b.cy <= 0);
}

/** `shown`: the slide's plainly shown text (whiteOnWhite.ts `shownText`), for the rules of frames.ts. */
export function scanOffSlide(
  slide: PptxSlide,
  slideNum: number,
  size: { cx: number; cy: number } | null,
  found?: Set<PptxShape>,
  shown?: () => string,
): ThreatItem[] {
  const threats: ThreatItem[] = [];
  // Session 15 (planted.ts): the slide's text that is neither hidden nor off the slide.
  const visible = slide.shapes
    .filter((sh) => sh.text !== null && !sh.hidden && !isOffSlide(sh, size))
    .map((sh) => sh.text)
    .join('\n');
  for (const shape of slide.shapes) {
    const { left, top } = shape;
    if (left === null || top === null) continue;
    const ins = insets(shape);
    const beyond = size !== null && (left + ins.l >= size.cx || top + ins.t >= size.cy);
    if (left < 0 || top < 0 || beyond) {
      const text = shape.text;
      if (text === null) continue;
      let evidence: string | null = null;
      if (!isAdversarial(text, shown) && !plantedInstruction(text, visible)) {
        // A1 (evidence.ts): only a shape that is WHOLLY outside; one that merely starts left of the slide is seen.
        const b = shape.box;
        const outside = beyond || (b !== null && (b.x + b.cx <= 0 || b.y + b.cy <= 0));
        evidence = outside ? steeringEvidenceInParagraphs(text, visible, shown ?? '') : null;
        if (evidence === null) continue;
      }
      found?.add(shape);
      const details: Record<string, unknown> = { left_emu: left, top_emu: top };
      if (beyond && size !== null) {
        details['slide_cx_emu'] = size.cx;
        details['slide_cy_emu'] = size.cy;
      }
      if (evidence !== null) details['evidence'] = evidence;
      threats.push({
        layer: 'off_slide',
        severity: 'high',
        location: { slide: slideNum, shape_id: shape.shapeId },
        extracted_text: text,
        details,
      });
    }
  }
  return threats;
}
