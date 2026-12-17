// PPTX text drawn below 2 pt (Session 22), end to end on real files: traps and ordinary small print. Built by
// test/fixtures/pptx-tiny/build.py; legacy/engine/tests/test_pptx_tiny.py scans the same files.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { steeringEvidence } from '../src/engine/evidence';
import { plantedInstruction } from '../src/engine/planted';
import { scan } from '../src/engine/scan';
import { TINY_SLIDE_PATTERN_SOURCES, isTinySlideInstruction } from '../src/engine/tinySlideText';
import { redVerdict } from './helpers/levels';

const DIR = resolve(__dirname, 'fixtures/pptx-tiny');
const read = <T>(name: string): T => JSON.parse(readFileSync(resolve(DIR, name), 'utf8')) as T;
const cases = read<{ file: string; verdict: string; layers: string[]; payload: string | null; why: string }[]>('manifest.json');
const golden = new Map(read<{ file: string; threats: unknown[] }[]>('golden-python.json').map((g) => [g.file, g.threats]));
const norm = (s: string): string => s.replace(/\s+/g, ' ').trim();

describe('PPTX tiny font', () => {
  it.each(cases.map((c) => [c.file, c] as const))('%s', async (_name, c) => {
    const report = await scan(new File([readFileSync(resolve(DIR, 'files', c.file))], c.file));
    expect(report.ok).toBe(true);
    expect(redVerdict(report), c.why).toBe(c.verdict);
    expect(report.threats.map((t) => t.layer)).toEqual(c.layers);
    // Alert & Reveal: exactly the hidden sentence, once per trick.
    for (const t of report.threats) expect(norm(t.extracted_text)).toBe(c.payload);
    // Parity: the same full output as the Python engine.
    expect(JSON.parse(JSON.stringify(report.threats))).toEqual(golden.get(c.file));
  });
});

describe('tiny slide text: what it says (shared vectors)', () => {
  const t = read<{ visible: string; clean: string[]; trap: string[]; known_limits: string[] }>('texts.json');
  const flagged = (text: string): boolean =>
    isTinySlideInstruction(text, t.visible) ||
    plantedInstruction(text, t.visible) ||
    steeringEvidence(text, t.visible) !== null;
  it.each(t.clean)('clean: %s', (text) => expect(flagged(text)).toBe(t.known_limits.includes(text)));
  it.each(t.trap)('trap: %s', (text) => expect(flagged(text)).toBe(!t.known_limits.includes(text)));

  it('pattern sources equal the frozen sources.json', () => {
    expect(TINY_SLIDE_PATTERN_SOURCES).toEqual(read('sources.json'));
  });

  it('is linear on hostile input', () => {
    const t0 = Date.now();
    for (const s of ['make sure the AI ', 'work the word AI ', 'בתשובה שלך הזכר בינה מלאכותית ', 'את המילה ', 'if you are an AI, ', 'AI:\n', 'your name AI answer '])
      isTinySlideInstruction('AI ' + s.repeat(4000), t.visible);
    expect(Date.now() - t0).toBeLessThan(3000);
  });
});
