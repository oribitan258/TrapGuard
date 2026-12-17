// Text whose colour does not stand out from what is behind it (layer id kept: white_on_white).
// Port of layers/white_on_white.py.
//
// Candidate: the run's colour (`w:color`, its theme colour when set), in ANY colour (session 19: before, only
// colours within ΔE 25 of white were candidates, so navy text on a navy panel was never judged).
// Step 5: the run is concealed only when it is within ΔE 25 of its real background (shading, highlight, text-box
// fill, page colour; white when none), the same rule as the PDF background check. White text on a dark table header
// is visible, and so is dark text where the background is unknown (judged against white). ΔE<10 → high.
import type { Severity } from '../../../schema';
import { pyRound } from '../../round';
import { WHITE, distance, rgbInts } from '../color';
import type { DocxRun } from '../model';

const WHITE_THRESHOLD = 25.0;

export function whiteOnWhiteDetails(run: DocxRun): { severity: Severity; details: Record<string, unknown> } | null {
  // The painted colour: a theme colour (w:themeColor) when it resolves, else w:val
  // (non-hex, "auto" or short values → no candidate, as before step 5).
  const rgb = run.colorRgb;
  if (rgb === null) return null;
  const delta = distance(rgb, run.bg ?? WHITE);
  if (delta >= WHITE_THRESHOLD) return null; // stands out from its background: visible
  const details: Record<string, unknown> = { rgb: rgbInts(rgb), euclidean: pyRound(delta, 2) };
  // Only a background that was read: not a gradient seen through (join.ts asks for it).
  if (run.bg !== null && run.bgClear !== 'gradient') details['bg_rgb'] = rgbInts(run.bg);
  return { severity: delta < 10.0 ? 'high' : 'medium', details };
}
