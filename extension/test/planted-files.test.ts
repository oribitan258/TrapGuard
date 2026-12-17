// Planted-item instructions, end to end on real files (Session 15). The same files and expectations are scanned by
// legacy/engine/tests/test_planted_files.py. Built by test/fixtures/planted/build.py.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/engine/scan';
import { PLANTED_PATTERN_SOURCES } from '../src/engine/planted';
import { redVerdict } from './helpers/levels';

const DIR = resolve(__dirname, 'fixtures/planted');
interface Entry {
  file: string;
  verdict: 'infected' | 'clean';
  layer: string | null;
}
const manifest = JSON.parse(readFileSync(resolve(DIR, 'manifest.json'), 'utf8')) as Entry[];

describe('planted-item files', () => {
  for (const e of manifest) {
    it(`${e.file} -> ${e.verdict}${e.layer ? ' / ' + e.layer : ''}`, async () => {
      const bytes = readFileSync(resolve(DIR, 'files', e.file));
      const report = await scan(new File([bytes], e.file));
      expect(redVerdict(report)).toBe(e.verdict);
      if (e.layer !== null) {
        expect(report.threats.map((t) => t.layer)).toContain(e.layer);
        for (const t of report.threats) expect(t.extracted_text.length).toBeGreaterThan(0);
      }
    });
  }
  it('pattern sources equal the frozen sources.json (the Python engine is checked against the same file)', () => {
    const frozen = JSON.parse(readFileSync(resolve(DIR, 'sources.json'), 'utf8')) as Record<string, string>;
    expect(PLANTED_PATTERN_SOURCES).toEqual(frozen);
  });
});
