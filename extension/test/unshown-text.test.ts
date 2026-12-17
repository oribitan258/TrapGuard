// Security review of plan step 2: text that cannot show (render mode 3/7, fill alpha 0, wholly outside the clip
// path) is hidden in its own right, so regex_keyword judges it, as it did before step 2. Controls: a visible quote,
// a quote inside a page-sized clip, and OCR scans (an image of the page with the recognised text in render mode 3
// over it) stay clean. Fixtures and expectations shared with legacy/engine/tests/test_unshown_text.py.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { scan } from '../src/engine/scan';

const DIR = path.resolve(__dirname, 'fixtures/unshown');
type Expect = { verdict: string; payload?: string; concealed_by?: string; layer?: string };
const EXPECTED = JSON.parse(readFileSync(path.join(DIR, 'expected.json'), 'utf8')) as Record<string, Expect | string>;

describe('text that cannot show', () => {
  for (const [name, exp] of Object.entries(EXPECTED)) {
    if (typeof exp === 'string') continue;
    it(`${name} → ${exp.verdict}`, async () => {
      const r = await scan(new File([readFileSync(path.join(DIR, name))], name, { type: 'application/pdf' }));
      expect(r.verdict).toBe(exp.verdict);
      if (exp.verdict === 'clean') {
        expect(r.threats).toEqual([]);
        return;
      }
      if (exp.layer) expect(r.threats.map((t) => t.layer)).toContain(exp.layer);
      if (exp.payload === undefined) return;
      const hit = r.threats.find((t) => t.layer === 'regex_keyword');
      expect(hit?.extracted_text).toBe(exp.payload);
      if (exp.concealed_by) expect(hit?.details?.concealed_by).toBe(exp.concealed_by);
    });
  }
});
