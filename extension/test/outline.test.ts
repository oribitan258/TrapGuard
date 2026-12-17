// Session 21: letters filled in the page's colour but outlined in another are visible. Shared with test_outline.py.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/engine/scan';

const DIR = resolve(__dirname, 'fixtures/outline');
const manifest = JSON.parse(readFileSync(resolve(DIR, 'manifest.json'), 'utf8')) as { file: string; verdict: string; payload: string }[];

describe('outlined text', () => {
  it.each(manifest.map((e) => [e.file, e] as const))('%s', async (_file, e) => {
    const report = await scan(new File([readFileSync(resolve(DIR, e.file))], e.file));
    expect(report.verdict).toBe(e.verdict);
    if (e.verdict === 'infected') expect(report.threats[0]).toMatchObject({ layer: 'color_threshold', extracted_text: e.payload });
  });
});
