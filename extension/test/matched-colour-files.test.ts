// Text hidden by a colour that matches its background, in any colour (Session 19), end to end on real files. The
// same files and expectations are scanned by legacy/engine/tests/test_matched_colour_files.py. Built by
// test/fixtures/matched-colour/build.py.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/engine/scan';

const DIR = resolve(__dirname, 'fixtures/matched-colour');
interface Entry {
  file: string;
  verdict: 'infected' | 'clean';
  layer: string | null;
  payload: string | null;
}
const manifest = JSON.parse(readFileSync(resolve(DIR, 'manifest.json'), 'utf8')) as Entry[];
const norm = (s: string): string => s.replace(/\s+/g, ' ').trim();

describe('matched-colour files', () => {
  for (const e of manifest) {
    it(`${e.file} -> ${e.verdict}${e.layer ? ' / ' + e.layer : ''}`, async () => {
      const bytes = readFileSync(resolve(DIR, 'files', e.file));
      const report = await scan(new File([bytes], e.file));
      expect(report.verdict).toBe(e.verdict);
      if (e.layer !== null) {
        const hits = report.threats.filter((t) => t.layer === e.layer);
        expect(hits.length).toBeGreaterThan(0);
        // Alert & Reveal: the card shows the whole hidden sentence.
        if (e.payload !== null) expect(hits.map((t) => norm(t.extracted_text))).toContain(norm(e.payload));
      }
    });
  }
});
