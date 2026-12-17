// Plan step 4: the directive and its target must be different words (keywords.ts, mirrored in keywords.py).
// The vectors are shared with legacy/engine/tests/test_directive_target.py, so both engines give the same answers.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { isAdversarial } from '../src/engine/keywords';

interface Vectors {
  adversarial: Record<string, string[]>;
  not_adversarial: Record<string, string[]>;
}
const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/directive-target-vectors.json'), 'utf8')) as Vectors;

describe('directive and target are different words: still adversarial', () => {
  for (const [category, texts] of Object.entries(V.adversarial)) {
    for (const t of texts) it(`${category}: ${t}`, () => expect(isAdversarial(t)).toBe(true));
  }
});

describe('one word in both roles: innocent', () => {
  for (const [category, texts] of Object.entries(V.not_adversarial)) {
    for (const t of texts) it(`${category}: ${t}`, () => expect(isAdversarial(t)).toBe(false));
  }
});

describe('the frame-slot exclusion adds no catastrophic backtracking', () => {
  const hostile = ['יש ' + 'לתשובה '.repeat(20_000), 'עליך ' + 'ל'.repeat(50_000), ('Answer: ' + 'x '.repeat(10)).repeat(5_000)];
  for (const [i, t] of hostile.entries()) {
    it(`hostile input ${i + 1} finishes fast`, () => {
      const start = performance.now();
      isAdversarial(t);
      expect(performance.now() - start).toBeLessThan(500);
    });
  }
});
