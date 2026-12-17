// Detect text buried under an overlapping opaque object (z-index stacking). Port
// of layers/z_index.py via "op-list draw-order + OffscreenCanvas uniformity":
//   * raster images — text under an opaque image block (taken as opaque), and
//   * opaque vector fills — text under a solid filled rect.
// The vector path is z-order-ambiguous from geometry alone (a fill could be a
// legit highlight BEHIND the text). It is resolved by (1) draw order — the fill
// must be painted AFTER the text to bury it — and (2) a visual render: the buried
// region must come back (near-)uniform (see render.ts). A visible warning ON a
// shaded callout box is painted BEFORE its fill is... no: its fill is painted
// FIRST and the text on top, so draw-order excludes it and it stays clean —
// preserving the visible-vs-hidden doctrine.
import { adversarialLines, unionBbox, type LineHit } from '../lines';
import type { RegionProbe } from '../render';
import type { PdfPageData, PdfImage, PdfFill, PdfSpan, Rect } from '../extract';
import type { ThreatItem } from '../../schema';

const COVER_RATIO = 0.5; // span must be >= 50% covered by the object to flag
const OPAQUE_MIN = 0.85; // fill opacity at/above which a shape conceals
const PAGE_FILL_MAX = 0.85; // fills larger than this fraction of the page are backgrounds

function area(r: Rect): number {
  return Math.max(0, r[2] - r[0]) * Math.max(0, r[3] - r[1]);
}

function covers(obj: Rect, target: Rect): boolean {
  const ta = area(target);
  if (ta <= 0) return false;
  const ox0 = Math.max(obj[0], target[0]);
  const oy0 = Math.max(obj[1], target[1]);
  const ox1 = Math.min(obj[2], target[2]);
  const oy1 = Math.min(obj[3], target[3]);
  if (ox1 <= ox0 || oy1 <= oy0) return false;
  return ((ox1 - ox0) * (oy1 - oy0)) / ta >= COVER_RATIO;
}

function coverAfter<T extends { bbox: Rect; opIndex: number }>(
  rects: readonly T[],
  region: Rect,
  afterOp: number,
): T | undefined {
  return rects.find((r) => r.opIndex > afterOp && covers(r.bbox, region));
}

export async function scanZIndex(
  page: PdfPageData,
  pageNum: number,
  getProbe: () => Promise<RegionProbe>,
): Promise<ThreatItem[]> {
  const images: PdfImage[] = page.images;
  const pageArea = area(page.pageRect) || 1;
  const fills: PdfFill[] = page.fills.filter(
    (f) => f.alpha >= OPAQUE_MIN && area(f.bbox) > 0 && area(f.bbox) / pageArea < PAGE_FILL_MAX,
  );
  if (images.length === 0 && fills.length === 0) return [];

  // A span is buried when an opaque object painted AFTER it covers >= 50%.
  const coveredSpan = (s: { bbox: Rect; opIndex: number }): boolean =>
    coverAfter(images, s.bbox, s.opIndex) !== undefined ||
    coverAfter(fills, s.bbox, s.opIndex) !== undefined;

  type Cover = { kind: 'image' | 'shape'; rect: Rect };
  /** The object painted over the whole region of these spans, or null. */
  const coverOf = async (kept: readonly PdfSpan[], bbox: Rect): Promise<Cover | null> => {
    const afterOp = Math.max(...kept.map((s) => s.opIndex));
    const img = coverAfter(images, bbox, afterOp);
    if (img) return { kind: 'image', rect: img.bbox };
    const fr = coverAfter(fills, bbox, afterOp);
    if (fr && (await getProbe()).hidden(bbox)) return { kind: 'shape', rect: fr.bbox };
    return null;
  };
  /** A joined block whose every line is covered (a wrapped sentence buried line by line), or null. */
  const lineCovers = async (hit: LineHit): Promise<Cover | null> => {
    const covers: Cover[] = [];
    for (const line of hit.lines) {
      const c = await coverOf(line, unionBbox(line));
      if (c === null) return null;
      covers.push(c);
    }
    const first = covers[0];
    if (first === undefined) return null;
    const rects = covers.map((c) => c.rect);
    return {
      kind: first.kind,
      rect: [
        Math.min(...rects.map((r) => r[0])),
        Math.min(...rects.map((r) => r[1])),
        Math.max(...rects.map((r) => r[2])),
        Math.max(...rects.map((r) => r[3])),
      ],
    };
  };

  const threats: ThreatItem[] = [];
  const report = (hit: LineHit, cover: Cover): void => {
    threats.push({
      layer: 'z_index',
      severity: 'high',
      location: { page: pageNum, bbox: hit.bbox },
      extracted_text: hit.phrase,
      details: { cover_kind: cover.kind, covering_bbox: [...cover.rect] },
    });
  };
  for (const hit of adversarialLines(page.onPageLines, coveredSpan)) {
    const cover = await coverOf(hit.kept, hit.bbox);
    if (cover !== null) {
      report(hit, cover);
      continue;
    }
    if (hit.lines.length < 2) continue;
    // A wrapped sentence's union box also takes in the visible text beside it: judge the cover line by line.
    const byLine = await lineCovers(hit);
    if (byLine !== null) {
      report(hit, byLine);
      continue;
    }
    // Otherwise judge the lines that are adversarial on their own, as before joining.
    for (const part of hit.parts) {
      const c = await coverOf(part.kept, part.bbox);
      if (c !== null) report(part, c);
    }
  }
  return threats;
}
