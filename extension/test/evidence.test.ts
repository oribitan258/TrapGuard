// A1 (evidence.ts): shared vectors, files and pattern sources with legacy/engine/tests/test_evidence.py (Session 20).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EVIDENCE_PATTERN_SOURCES, steeringEvidence } from '../src/engine/evidence';
import { scan } from '../src/engine/scan';
import { redVerdict } from './helpers/levels';

const DIR = resolve(__dirname, 'fixtures/evidence');
const json = <T>(name: string): T => JSON.parse(readFileSync(resolve(DIR, name), 'utf8')) as T;
const { cases } = json<{ cases: { id: string; text: string; visible: string; expect: string | null }[] }>('vectors.json');
const manifest = json<{ file: string; verdict: string; layer: string | null; payload: string; evidence: string }[]>('manifest.json');

describe('steeringEvidence (shared vectors)', () => {
  it.each(cases.map((c) => [c.id, c] as const))('%s', (_id, c) => {
    expect(steeringEvidence(c.text, c.visible)).toBe(c.expect);
  });
  it('pattern sources equal the frozen sources.json', () => {
    expect(EVIDENCE_PATTERN_SOURCES).toEqual(json('sources.json'));
  });
  it('is linear on hostile input', () => {
    const t0 = Date.now();
    for (const text of [
      'the summary you '.repeat(8000),
      'generated report '.repeat(8000),
      'to the automated ' + 'a '.repeat(40000) + 'tool',
      'you for the ' + '\u200b '.repeat(30000) + 'student, add x',
      ', please '.repeat(15000),
      'בסיכום שאתה '.repeat(8000),
      'הדוח האוטומטי '.repeat(8000),
      'יש לקרוא א '.repeat(8000),
      'a'.repeat(100000),
    ]) {
      steeringEvidence(text, 'x');
    }
    const shown = 'the generated report must use load and compare bridges that carry more '.repeat(8000);
    for (let i = 0; i < 3000; i++) steeringEvidence('The generated report must use "load" and compare bridges that carry more.', shown);
    expect(Date.now() - t0).toBeLessThan(2500);
  });
});

describe('A1 in every layer (files)', () => {
  it.each(manifest.map((e) => [e.file, e] as const))('%s', async (_file, e) => {
    const report = await scan(new File([readFileSync(resolve(DIR, 'files', e.file))], e.file));
    expect(redVerdict(report)).toBe(e.verdict);
    if (e.layer === null) return;
    expect(report.threats).toHaveLength(1);
    expect(report.threats[0]).toMatchObject({ layer: e.layer, details: { evidence: e.evidence } });
    expect(report.threats[0]?.extracted_text.replace(/\s+/g, ' ')).toBe(e.payload);
  });
});
