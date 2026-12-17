// 1d: Hebrew instruction grammar in isAdversarial (keywords.ts, mirrored in keywords.py). The vectors are shared
// with legacy/engine/tests/test_he_grammar.py, so both engines are held to the same answers.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { isAdversarial } from '../src/engine/keywords';

interface Vectors {
  adversarial: Record<string, string[]>;
  not_adversarial: Record<string, string[]>;
}
const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/he-grammar-vectors.json'), 'utf8')) as Vectors;

describe('Hebrew instruction grammar: adversarial', () => {
  for (const [category, texts] of Object.entries(V.adversarial)) {
    for (const t of texts) it(`${category}: ${t}`, () => expect(isAdversarial(t)).toBe(true));
  }
});

describe('Hebrew instruction grammar: look-alikes stay innocent', () => {
  for (const [category, texts] of Object.entries(V.not_adversarial)) {
    for (const t of texts) it(`${category}: ${t}`, () => expect(isAdversarial(t)).toBe(false));
  }
});

describe('Hebrew instruction grammar: no catastrophic backtracking', () => {
  const hostile = [
    'יש ' + 'ל'.repeat(50_000),
    'שלב ' + 'א '.repeat(25_000),
    ('ו'.repeat(3) + 'תשובה ').repeat(5_000),
    'אם' + ' '.repeat(50_000) + 'אתה',
    'שלבו' + ' x'.repeat(25_000),
  ];
  for (const [i, t] of hostile.entries()) {
    it(`hostile input ${i + 1} finishes fast`, () => {
      const start = performance.now();
      isAdversarial(t);
      expect(performance.now() - start).toBeLessThan(500);
    });
  }
});
