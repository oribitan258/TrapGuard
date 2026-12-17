// Step 5 shared DOCX vectors: tables, text boxes, headers, shading, joined runs.
// The same list runs in the Python engine (legacy/engine/tests/test_docx_structure.py).
// Expectations are written by hand in fixtures/docx-structure/build_fixtures.py.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanDocx } from '../src/engine/ooxml/docx/scanDocx';
import { formatLocation } from '../src/overlay/localize';
import { redVerdict } from './helpers/levels';

interface Case {
  file: string;
  verdict: 'clean' | 'infected';
  payload: string | null;
  location: Record<string, unknown> | null;
  layers: string[] | null;
  note: string;
  euclidean?: number;
}

const DIR = path.join(__dirname, 'fixtures/docx-structure');
const CASES = JSON.parse(fs.readFileSync(path.join(DIR, 'expected.json'), 'utf-8')) as Case[];

async function scan(file: string) {
  const bytes = fs.readFileSync(path.join(DIR, file));
  return scanDocx(new File([bytes], file), { path: file, type: 'docx', size_bytes: bytes.length, pages: null });
}

describe('DOCX structure vectors (shared with Python)', () => {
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
    expect(report.threats.every((t) => t.extracted_text === c.payload)).toBe(true);
    if (c.euclidean !== undefined) expect(first?.details?.['euclidean']).toBe(c.euclidean);
  });
});

describe('DOCX location in Hebrew', () => {
  it.each([
    [{ paragraph: 5, run: 2 }, 'פסקה 5'],
    [{ table: 1, row: 3, cell: 2, paragraph: 1, run: 1 }, 'טבלה 1, שורה 3, תא 2, פסקה 1'],
    [{ textbox: 1, paragraph: 1, run: 1 }, 'תיבת טקסט 1, פסקה 1'],
    [{ part: 'header1', paragraph: 1, run: 1 }, 'כותרת עליונה, פסקה 1'],
    [{ part: 'footer2', table: 1, row: 1, cell: 1, paragraph: 2 }, 'כותרת תחתונה, טבלה 1, שורה 1, תא 1, פסקה 2'],
    [{ part: 'footnotes', paragraph: 3 }, 'הערות שוליים, פסקה 3'],
  ])('%j → %s', (loc, want) => {
    expect(formatLocation(loc, 'docx')).toBe(want);
  });
});

describe('DOCX structure vectors: full tuple = Python oracle', () => {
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
