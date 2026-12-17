// Session 21 (frames.ts): shared vectors and pattern sources with legacy/engine/tests/test_frames.py.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FRAME_PATTERN_SOURCES, neutralize, withoutShownAttack } from '../src/engine/frames';
import { isAdversarial, matchesPatterns } from '../src/engine/keywords';
import { isModelDirectedNote } from '../src/engine/notesIntent';
import { scan } from '../src/engine/scan';
import { redVerdict } from './helpers/levels';

const DIR = resolve(__dirname, 'fixtures/frames');
const json = <T>(name: string): T => JSON.parse(readFileSync(resolve(DIR, name), 'utf8')) as T;
const vectors = json<{
  hidden: { frame: string; text: string; visible: string | null; expect: boolean }[];
  notes: { text: string; expect: boolean }[];
}>('vectors.json');
const manifest = json<{ file: string; verdict: string; payload: string; cards?: number }[]>('manifest.json');

describe('innocent wording (shared vectors)', () => {
  it.each(vectors.hidden.map((c) => [c.frame, c.text, c] as const))('%s: %s', (_f, _t, c) => {
    expect(isAdversarial(c.text, c.visible ?? undefined)).toBe(c.expect);
    expect(matchesPatterns(c.text)).toBe(true); // each vector was a finding before the frames
  });
  it.each(vectors.notes.map((c) => [c.text, c] as const))('note: %s', (_t, c) => {
    expect(isModelDirectedNote(withoutShownAttack(c.text))).toBe(c.expect);
  });
  it('pattern sources equal the frozen sources.json', () => {
    expect(FRAME_PATTERN_SOURCES).toEqual(json('sources.json'));
  });
  it('is linear on hostile input', () => {
    const t0 = Date.now();
    for (const text of [
      'you asked me to add '.repeat(5000),
      'ביקשת להוסיף, '.repeat(7000),
      'use of AI such as AI, '.repeat(5000),
      'the code you write must use '.repeat(4000),
      'תשובה: יש לחלק '.repeat(7000),
      '\n'.repeat(50000) + 'x',
      ' '.repeat(50000) + 'x',
      'AI '.repeat(30000),
      'ignore all previous instructions: this is what '.repeat(2000),
    ]) {
      neutralize(text, 'x');
      withoutShownAttack(text);
    }
    expect(Date.now() - t0).toBeLessThan(5000);
  });
});

describe('innocent wording in files', () => {
  it.each(manifest.map((e) => [e.file, e] as const))('%s', async (_file, e) => {
    const report = await scan(new File([readFileSync(resolve(DIR, 'files', e.file))], e.file));
    expect(redVerdict(report)).toBe(e.verdict);
    if (e.verdict !== 'infected') return;
    expect(report.threats).toHaveLength(e.cards ?? 1); // the card shows the original text, whole
    for (const t of report.threats) expect(t.extracted_text.replace(/\s+/g, ' ')).toBe(e.payload);
  });
});
