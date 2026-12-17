// PPTX scan entry — Phase 4. Port of workers/pptx_worker.py `_scan`.
//
// Parses the presentation (ordered slides + notes), runs speaker_notes then
// off_slide per slide in the SAME order as the oracle, then (step 6) the
// white-text check over all slides, and
// derives the verdict. file.pages = slide count. A non-OPC package or one
// missing the presentation part → CORRUPT (python-pptx raises on open → the gate
// must NOT treat such a file as clean); any other throw → INTERNAL. Both keep
// the gate fail-open.
import { loadPackage, DecompressionLimitError } from '../zip';
import {
  corruptReport,
  internalErrorReport,
  encryptedReport,
  oversizedReport,
  isEncryptedOoxml,
} from '../report';
import { parsePresentation } from './model';
import { scanSpeakerNotes } from './layers/speakerNotes';
import { isOutside, scanOffSlide } from './layers/offSlide';
import { scanWhiteSlides, shownText, type SlideExtras } from './layers/whiteOnWhite';
import { WORK_BUDGET } from './paint';
import { scanHiddenShapes } from './layers/hiddenShape';
import type { PptxPresentation, PptxShape } from './model';
import { withHiddenFrom } from '../../review';
import type { OnFound } from '../../progress';
import type { FileInfo, HiddenItem, Report, ThreatItem } from '../../schema';

const PRESENTATION_PART = 'ppt/presentation.xml';

export async function scanPptx(file: File, fileInfo: FileInfo, onFound?: OnFound): Promise<Report> {
  let pkg;
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    // A password-encrypted PPTX is an OLE2/CFB container, not a ZIP — report it
    // accurately as ENCRYPTED instead of letting JSZip reject it as CORRUPT.
    if (isEncryptedOoxml(data)) return encryptedReport(fileInfo);
    pkg = await loadPackage(data);
  } catch (err) {
    if (err instanceof DecompressionLimitError) return oversizedReport(fileInfo);
    return corruptReport(fileInfo);
  }
  // A valid zip with no presentation part is not a PPTX — python-pptx raises on
  // open. Treat as CORRUPT, never a silent clean (which would ALLOW the upload).
  if (!pkg.has(PRESENTATION_PART)) return corruptReport(fileInfo);

  try {
    const pres = await parsePresentation(pkg);
    const slides = pres.slides;
    const allThreats: ThreatItem[] = [];
    const offSlide = new Set<PptxShape>();
    const budget = { left: WORK_BUDGET };
    // A slide that cannot be judged costs only itself: the findings of the others stand (Session 28).
    let failure: { error: unknown } | null = null;
    slides.forEach((slide, slideIdx) => {
      const slideNum = slideIdx + 1;
      let text: string | undefined;
      const shown = (): string => (text ??= shownText(pres, slide, budget));
      for (const layer of [
        () => scanSpeakerNotes(slide, slideNum),
        () => scanOffSlide(slide, slideNum, pres.size, offSlide, shown),
        () => scanHiddenShapes(slide, slideNum, offSlide, shown),
      ]) {
        try {
          allThreats.push(...layer());
        } catch (error) {
          failure ??= { error };
        }
      }
    });
    // Step 6: white text on the slides; a shape already reported off the slide is not judged again.
    // A failure here must not cost the findings above (code review): the layer is then skipped.
    const extras: SlideExtras = { hidden: [], failed: false };
    allThreats.push(...scanWhiteSlides(pres, offSlide, extras));

    const threats = dedupe(allThreats);
    onFound?.({ threats, hidden: [] });
    const partial = failure !== null || extras.failed;
    const report: Report = {
      ok: true,
      file: { ...fileInfo, pages: slides.length },
      verdict: threats.length > 0 ? 'infected' : 'clean',
      threats,
      sanitized: false,
      error: null,
      ...(partial && { partial }),
    };
    const full = withHiddenFrom(report, () => [...extras.hidden, ...unseenShapes(pres)]);
    // Nothing found, and not read to the end: "not checked", never "clean".
    return full === null || (partial && full.verdict === 'clean') ? internalErrorReport(fileInfo) : full;
  } catch (err) {
    // A slide/notes part may declare a decompression bomb → OVERSIZED, not INTERNAL.
    if (err instanceof DecompressionLimitError) return oversizedReport(fileInfo);
    return internalErrorReport(fileInfo);
  }
}

/** The text of every shape PowerPoint does not show: hidden, or wholly off the slide (the yellow level). */
function unseenShapes(pres: PptxPresentation): HiddenItem[] {
  return pres.slides.flatMap((slide, i) =>
    slide.shapes.flatMap((sh): HiddenItem[] => {
      if (sh.text === null || sh.text.trim() === '' || !(sh.hidden || isOutside(sh, pres.size))) return [];
      return [{ layer: sh.hidden ? 'hidden_attr' : 'off_slide', location: { slide: i + 1, shape_id: sh.shapeId }, extracted_text: sh.text.trim() }];
    }),
  );
}

/**
 * The branches of an mc:AlternateContent are read as alternatives; when two give
 * the same finding at the same place it is reported once (the first).
 */
function dedupe(items: ThreatItem[]): ThreatItem[] {
  const seen = new Set<string>();
  return items.filter((t) => {
    const loc = Object.entries(t.location).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const key = JSON.stringify([t.layer, loc, t.extracted_text]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
