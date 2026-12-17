// Hebrew reading order of hidden PDF text, on real producer output (2026-12-07). Each case is a PDF that
// Microsoft Word itself saved: the five dev traps a10-a14 and five Word fixtures that mix Hebrew with English
// names, numbers, times, percentages, brackets and quotes. The engine must reveal the TYPED wording exactly:
// full sentence, punctuation in place, one space between words. The Python engine runs the same vectors
// (legacy/engine/tests/test_reading_order_fixtures.py), so this is also the parity check.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scan } from '../src/engine/scan';

interface Case {
  id: string;
  file: string;
  texts: string[];
}

const ROOT = path.resolve(__dirname, '../..');
const vectors = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures/reading-order/vectors.json'), 'utf-8'),
) as { cases: Case[] };

describe('Hebrew hidden text is revealed in the typed reading order', () => {
  // Cases whose PDF lives outside extension/ (the dev traps a10-a14 in realistic-corpus/) run in test/private/.
  it.each(vectors.cases.filter((c) => c.file.startsWith('extension/')).map((c) => [c.id, c] as const))('%s', async (_id, c) => {
    const bytes = fs.readFileSync(path.join(ROOT, c.file));
    const report = await scan(new File([new Uint8Array(bytes)], path.basename(c.file), { type: 'application/pdf' }));
    expect(report.verdict).toBe('infected');
    expect([...new Set(report.threats.map((t) => t.extracted_text))].sort()).toEqual([...c.texts].sort());
  }, 60_000);
});
