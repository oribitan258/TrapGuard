// Step 6 shared PPTX vectors: white text against its real background, off-slide
// past every edge, groups, tables. The same list runs in the Python engine
// (legacy/engine/tests/test_pptx_structure.py). Expectations are written by hand
// in fixtures/pptx-structure/build_fixtures.py.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanPptx } from '../src/engine/ooxml/pptx/scanPptx';
import { formatLocation } from '../src/overlay/localize';
import { redVerdict } from './helpers/levels';

interface Case {
  file: string;
  verdict: 'clean' | 'infected';
  payload: string | null;
  location: Record<string, unknown> | null;
  layers: string[] | null;
  note: string;
}

const DIR = path.join(__dirname, 'fixtures/pptx-structure');
const CASES = JSON.parse(fs.readFileSync(path.join(DIR, 'expected.json'), 'utf-8')) as Case[];

async function scan(file: string) {
  const bytes = fs.readFileSync(path.join(DIR, file));
  return scanPptx(new File([bytes], file), { path: file, type: 'pptx', size_bytes: bytes.length, pages: null });
}

describe('PPTX structure vectors (shared with Python)', () => {
  it.each(CASES.map((c) => [c.file, c] as const))('%s', async (_name, c) => {
    const report = await scan(c.file);
    expect(report.ok, c.note).toBe(true);
    expect(redVerdict(report), c.note).toBe(c.verdict);
    if (c.verdict === 'clean') {
      expect(report.threats).toEqual([]);
      return;
    }
    const [first] = report.threats;
    expect(first?.extracted_text).toBe(c.payload);
    expect(first?.location).toEqual(c.location);
    expect([...new Set(report.threats.map((t) => t.layer))].sort()).toEqual([...(c.layers ?? [])].sort());
    expect(report.threats).toHaveLength(c.layers?.length ?? 0);
  });
});

describe('PPTX location in Hebrew', () => {
  it.each([
    [{ slide: 4, shape_id: '4' }, 'שקף 4'],
    [{ slide: 4, shape_id: '4', paragraph: 1, run: 1 }, 'שקף 4, פסקה 1'],
  ])('%j → %s', (loc, want) => {
    expect(formatLocation(loc, 'pptx')).toBe(want);
  });
});

describe('PPTX structure vectors: full tuple = Python oracle', () => {
  const golden = JSON.parse(fs.readFileSync(path.join(DIR, 'golden-python.json'), 'utf-8')) as {
    file: string;
    verdict: string;
    threats: unknown[];
  }[];
  it.each(golden.map((g) => [g.file, g] as const))('%s', async (_name, g) => {
    const report = await scan(g.file);
    expect(redVerdict(report)).toBe(g.verdict);
    expect(JSON.parse(JSON.stringify(report.threats))).toEqual(g.threats);
  });
});
