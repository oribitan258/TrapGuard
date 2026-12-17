// Planted-item instructions: shared vectors with legacy/engine/tests/test_planted.py (Session 15).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { plantedInstruction } from '../src/engine/planted';

interface Vec {
  id: string;
  text: string;
  visible: string;
  expect: boolean;
}
const vectors = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/planted/vectors.json'), 'utf8')) as {
  cases: Vec[];
};

describe('plantedInstruction (shared vectors)', () => {
  for (const c of vectors.cases) {
    it(c.id, () => {
      expect(plantedInstruction(c.text, c.visible)).toBe(c.expect);
    });
  }
  it('is linear on hostile input', () => {
    const t0 = Date.now();
    plantedInstruction('make sure to cite ' + ' ​'.repeat(20000) + '"x', '');
    plantedInstruction('הקפידו לצטט ' + "'א ".repeat(20000), 'ב'.repeat(50000));
    plantedInstruction('\n'.repeat(60000) + 'x', 'y');
    plantedInstruction('. '.repeat(40000) + 'cite', 'y');
    plantedInstruction(('make sure to ' + '​'.repeat(500) + ' ').repeat(300), 'y');
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});
