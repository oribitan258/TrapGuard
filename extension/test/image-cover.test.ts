// Step 8b (2026-12-08): text under a CROPPED picture, and Hebrew read backwards. Two real false alerts:
//   rfp01: an exam whose answer options are covered by picture strips of the same options (iOS print). The
//          card showed reversed Hebrew: the text as drawn (visual order) turned "טוב" (good) into "בוט" (bot).
//   p09:   a guide whose rounded photo is drawn into a box that also spans the paragraph above it (Canva).
// The twins hide a dummy instruction in the same structure: the card must still appear, in readable Hebrew.
// Fixtures: fixtures/image-cover (Word + build_word.ps1). The Python engine runs the same vectors
// (legacy/engine/tests/test_image_cover.py), so this is also the parity check.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scan } from '../src/engine/scan';
import { hebrewOrder } from '../src/engine/pdf/lines';
import { heFullInstruction } from '../src/engine/keywords';
import { redVerdict } from './helpers/levels';

interface Case {
  id: string;
  file: string;
  /** The hidden instructions to reveal exactly (empty: no card); null when `contains` is given. */
  texts: string[] | null;
  /** A text a z_index payload must hold (the engines show that line differently, see vectors.json). */
  contains?: string;
}

const ROOT = path.resolve(__dirname, '../..');
const vectors = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/image-cover/vectors.json'), 'utf-8')) as {
  cases: Case[];
  hebrew_order: { cases: [string, string][] };
  he_full_instruction: { cases: [string, boolean][] };
};

describe('text under a cropped picture', () => {
  it.each(vectors.cases.map((c) => [c.id, c] as const))('%s', async (_id, c) => {
    const bytes = fs.readFileSync(path.join(ROOT, c.file));
    const report = await scan(new File([new Uint8Array(bytes)], path.basename(c.file), { type: 'application/pdf' }));
    if (c.contains !== undefined) {
      const want = c.contains;
      expect(report.verdict).toBe('infected');
      // Whitespace compared as one space: PyMuPDF writes a space glyph as U+00A0 (dir_mirror).
      expect(report.threats.some((t) => t.layer === 'z_index' && t.extracted_text.split(/\s+/u).join(' ').includes(want))).toBe(true);
      return;
    }
    if (c.texts === null || c.texts.length === 0) {
      expect(redVerdict(report)).toBe('clean');
      expect(report.threats).toEqual([]);
      return;
    }
    expect(report.verdict).toBe('infected');
    expect([...new Set(report.threats.map((t) => t.extracted_text))].sort()).toEqual([...(c.texts ?? [])].sort());
    expect(report.threats.some((t) => t.layer === 'z_index')).toBe(true);
  }, 60_000);
});

describe('Hebrew reading direction from final letters', () => {
  it.each(vectors.hebrew_order.cases)('%s → %s', (text, want) => {
    expect(hebrewOrder(text) ?? 'null').toBe(want);
  });
});

describe('full Hebrew instruction (Session 16, inherited backwards direction)', () => {
  it.each(vectors.he_full_instruction.cases)('%s → %s', (text, want) => {
    expect(heFullInstruction(text)).toBe(want);
  });
});
