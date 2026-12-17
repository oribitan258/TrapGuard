// Invisible characters in TXT/MD (Session 23): whole files, labelled by hand before the rule (fixtures/invisible/build.py).
// legacy/engine/tests/test_invisible.py reads the same cases.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanZeroWidth, ZERO_WIDTH_PATTERN_SOURCES } from '../src/engine/layers/zeroWidth';
import { scan } from '../src/engine/scan';
import type { ThreatItem } from '../src/engine/schema';
import { pythonSplitlines } from '../src/engine/text';
import { redVerdict } from './helpers/levels';

interface Case { id: string; text: string; payload?: string }
const read = <T>(name: string): T => JSON.parse(readFileSync(resolve(__dirname, 'fixtures/invisible', name), 'utf8')) as T;
const cases = read<{ clean: Case[]; trap: Case[]; known_miss: Record<string, string>; known_false: Record<string, string> }>('cases.json');
const golden = read<{ sources: unknown; threats: Record<string, ThreatItem[]>; pairs: Record<string, { lines: string; line: string }> }>('golden-python.json');
const all = [...cases.clean, ...cases.trap];
const layer = (text: string): ThreatItem[] => scanZeroWidth(pythonSplitlines(text.replace(/^\ufeff/, '')));

describe('invisible characters in text files', () => {
  it.each(cases.clean.map((c) => [c.id, c] as const))('clean: %s', async (id, c) => {
    const report = await scan(new File([c.text], 'notes.txt'));
    expect(redVerdict(report)).toBe(id in cases.known_false ? 'infected' : 'clean');
  });

  it.each(cases.trap.map((c) => [c.id, c] as const))('trap: %s', async (id, c) => {
    const report = await scan(new File([c.text], 'notes.md'));
    expect(redVerdict(report)).toBe(id in cases.known_miss ? 'clean' : 'infected');
    if (id in cases.known_miss) return;
    // Alert & Reveal: one card text holds the whole instruction.
    expect(report.threats.some((t) => t.extracted_text.includes(c.payload as string))).toBe(true);
  });

  it('gives the same full output as the Python engine', () => {
    expect(ZERO_WIDTH_PATTERN_SOURCES).toEqual(golden.sources);
    for (const c of all) expect(layer(c.text), c.id).toEqual(golden.threats[c.id]);
  });

  it('gives the same output as the Python engine for every pair of files', () => {
    const digest = (text: string): string => {
      const said = layer(text).map((t) => `${String(t.location['line'])},${String(t.location['col'])},${t.extracted_text}`).join('\0');
      return said ? createHash('sha256').update(said).digest('hex').slice(0, 8) : '-';
    };
    for (const a of all) {
      const pairs = golden.pairs[a.id] as { lines: string; line: string };
      expect(all.map((b) => digest(`${a.text}\n${b.text}`)).join(' '), a.id).toBe(pairs.lines);
      expect(all.map((b) => digest(`${a.text} ${b.text}`)).join(' '), a.id).toBe(pairs.line);
    }
  }, 60_000);
});
