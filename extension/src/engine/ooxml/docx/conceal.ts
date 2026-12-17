// DOCX concealment marks per run, joined and classified by ../join.ts (step 5).
// Mirrors layers/_docx_conceal.py.
//
// Within a paragraph the findings keep the oracle's layer order (hidden_attr,
// white_on_white, tiny_font). See ../join.ts for the phrase, paragraph and block
// rules.
import type { HiddenItem, ThreatItem } from '../../schema';
import { concealedTexts, isBlank, joinConcealed, type RunMarks } from '../join';
import type { XmlNode } from '../xml';
import { hiddenAttrDetails } from './layers/hiddenAttr';
import { tinyFontDetails } from './layers/tinyFont';
import { whiteOnWhiteDetails } from './layers/whiteOnWhite';
import type { Backdrops, DocxParagraph, DocxRun, Path } from './model';

/** An average letter's width in ems, and the width (two inches) from which a picture can carry a line of text. */
const LETTER_WIDTH = 0.45;
const CARRIES_TEXT_PT = 144;

const LAYERS = ['hidden_attr', 'white_on_white', 'tiny_font'] as const;

function marksOf(run: DocxRun): RunMarks {
  const marks: RunMarks = {};
  const hidden = hiddenAttrDetails(run);
  if (hidden !== null) marks.hidden_attr = { severity: 'high', details: hidden };
  const white = whiteOnWhiteDetails(run);
  if (white !== null) marks.white_on_white = white;
  const tiny = tinyFontDetails(run);
  if (tiny !== null) marks.tiny_font = { severity: 'high', details: tiny };
  return marks;
}

export function scanConcealed(paragraphs: DocxParagraph[]): ThreatItem[] {
  return joinConcealed(paragraphs, marksOf, LAYERS);
}

/** As `marksOf`, but a background seen through was not read: what lies behind the box decides. */
function marksRead(run: DocxRun): RunMarks {
  const marks = marksOf(run);
  if (run.bgClear !== null) delete marks.white_on_white?.details['bg_rgb'];
  return marks;
}

const words = (p: DocxParagraph): string => p.runs.map((r) => r.text).join('').replace(/\s+/g, ' ').trim();

/**
 * Word saves a text box in two versions and shows the first. A copy in the other version of text that the first shows
 * in full hides nothing from the reader, so it is read as shown; any other hidden text of that version
 * stays. It keeps its place, so that the texts before and after it are not joined.
 */
function withoutCopies(paragraphs: DocxParagraph[], shown: ReadonlySet<XmlNode>): DocxParagraph[] {
  const visible = new Map<XmlNode, Set<string>>();
  for (const p of paragraphs) {
    if (p.path.length === 0 || p.path.some(([ac, i]) => i !== 0 || !shown.has(ac))) continue;
    if (p.runs.some((r) => !isBlank(r.text) && (r.bgMixed || Object.keys(marksOf(r)).length > 0))) continue;
    for (const [ac] of p.path) visible.set(ac, (visible.get(ac) ?? new Set()).add(words(p)));
  }
  const copy = (p: DocxParagraph): boolean => p.path.some(([ac, i]) => i !== 0 && visible.get(ac)?.has(words(p)) === true);
  return paragraphs.map((p) => (copy(p) ? { ...p, runs: p.runs.map((r) => ({ ...r, hidden: null, sizePt: null, colorRgb: null })) } : p));
}

/** Every concealed text of the document, for the yellow level (review.ts). */
export function docxHidden(all: DocxParagraph[], behindOf: (path: Path, own?: XmlNode) => Backdrops, shown: ReadonlySet<XmlNode>): HiddenItem[] {
  return concealedTexts(withoutCopies(all, shown), marksRead, LAYERS, (p) => {
    const inBox = p.boxed === true;
    // A box whose own fill we cannot read is only assumed white; one with no fill, or seen through, shows the page.
    if (inBox && p.unfilledBox !== true) return false;
    // Nothing behind the text is wide enough to carry its first words: the white page is what lies there.
    const width = p.runs.reduce((n, r) => n + r.text.length * (r.sizePt ?? 11) * LETTER_WIDTH, 0);
    const own = p.location['part'] !== undefined;
    const behind = behindOf(p.path, p.shape);
    return (inBox || own ? behind.box : behind.body) < Math.min(width, CARRIES_TEXT_PT);
  });
}
