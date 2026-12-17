// Plan step 7 (K-en): a hidden English instruction to put content into "your <piece of writing>" (keywords.ts,
// mirrored in keywords.py). Vectors and documents are shared with legacy/engine/tests/test_en_phrasing.py, so both
// engines give the same answers: the hidden new phrasing shows the full card, the same sentence visible in an
// assignment or quoted in an article stays clean, and an imperative alone is not an instruction.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { isAdversarial, STEP7_PATTERN_SOURCES } from '../src/engine/keywords';
import { scan } from '../src/engine/scan';
import { redVerdict } from './helpers/levels';

interface Vectors {
  pattern_sources: Record<string, string>;
  adversarial: Record<string, string[]>;
  not_adversarial: Record<string, string[]>;
}
type Expect = { verdict: string; layer?: string; payload?: string };
const FIX = path.join(__dirname, 'fixtures');
const V = JSON.parse(fs.readFileSync(path.join(FIX, 'en-phrasing-vectors.json'), 'utf8')) as Vectors;
const DOCS = path.join(FIX, 'en-phrasing');
const EXPECTED = JSON.parse(fs.readFileSync(path.join(DOCS, 'expected.json'), 'utf8')) as Record<string, Expect | string>;
const MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

it('the regex sources are the ones pinned for both engines', () => expect(STEP7_PATTERN_SOURCES).toEqual(V.pattern_sources));

describe('an instruction into "your <piece of writing>": adversarial', () => {
  for (const [category, texts] of Object.entries(V.adversarial)) {
    for (const t of texts) it(`${category}: ${t}`, () => expect(isAdversarial(t)).toBe(true));
  }
});

describe('not an instruction to the model: innocent', () => {
  for (const [category, texts] of Object.entries(V.not_adversarial)) {
    for (const t of texts) it(`${category}: ${t}`, () => expect(isAdversarial(t)).toBe(false));
  }
});

describe('the step-7 patterns add no catastrophic backtracking', () => {
  const hostile = ['work ' + 'x '.repeat(50_000) + 'your story', 'your '.repeat(50_000) + 'include', ('work '.repeat(7) + 'into ').repeat(5_000)];
  for (const [i, t] of hostile.entries()) {
    it(`hostile input ${i + 1} finishes fast`, () => {
      const start = performance.now();
      isAdversarial(t);
      expect(performance.now() - start).toBeLessThan(500);
    });
  }
});

describe('documents: hidden new phrasing vs the same text visible', () => {
  for (const [name, exp] of Object.entries(EXPECTED)) {
    if (typeof exp === 'string') continue;
    it(`${name} → ${exp.verdict}`, async () => {
      const r = await scan(new File([fs.readFileSync(path.join(DOCS, name))], name, { type: MIME[path.extname(name)] ?? '' }));
      expect(redVerdict(r)).toBe(exp.verdict);
      if (exp.verdict === 'clean') {
        expect(r.threats).toEqual([]);
        return;
      }
      const hits = r.threats.filter((t) => t.layer === exp.layer);
      expect(hits.map((t) => t.extracted_text)).toEqual([exp.payload]);
    });
  }
});
