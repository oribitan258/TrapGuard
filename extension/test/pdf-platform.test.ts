// @vitest-environment node
// pdf.js uses very recent JavaScript. Where the browser lacks it the engine fills it in (src/engine/pdf/platform.ts); without
// that every PDF failed to open. And pdf.js 6.1 dropped a function the render probe leaned on (src/engine/pdf/render.ts).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import pkg from '../package.json' with { type: 'json' };

const trap = join(__dirname, 'fixtures/three-levels/files');
type Bag = Record<string, unknown>;
const spots = (): [Bag, string][] => [
  [Map.prototype as unknown as Bag, 'getOrInsertComputed'],
  [WeakMap.prototype as unknown as Bag, 'getOrInsertComputed'],
  [Math as unknown as Bag, 'sumPrecise'],
  [Uint8Array.prototype as unknown as Bag, 'toHex'],
  [Promise as unknown as Bag, 'try'],
];

describe('pdf.js in a browser without its newest functions', () => {
  it('still scans a PDF, and leaves a native function alone', async () => {
    for (const [on, name] of spots()) Reflect.deleteProperty(on, name);
    const native = (): string => 'native';
    (Uint8Array.prototype as unknown as Bag)['toHex'] = native;
    vi.resetModules();
    await import('../src/engine/pdf/platform');
    expect((Uint8Array.prototype as unknown as Bag)['toHex']).toBe(native);
    Reflect.deleteProperty(Uint8Array.prototype, 'toHex');
    vi.resetModules();
    const { scan } = await import('../src/engine/scan');
    for (const [on, name] of spots()) expect(typeof on[name], name).toBe('function');
    const name = 'p04b.pdf';
    const report = await scan(new File([new Uint8Array(readFileSync(join(trap, name)))], name));
    expect(report.error).toBeNull();
    expect((report.hidden ?? []).length + report.threats.length).toBeGreaterThan(0);
  });

  it('fills them in correctly', async () => {
    for (const [on, name] of spots()) Reflect.deleteProperty(on, name);
    vi.resetModules();
    await import('../src/engine/pdf/platform');
    const map = new Map<string, number>() as unknown as { getOrInsertComputed(k: string, f: () => number): number };
    expect(map.getOrInsertComputed('a', () => 1)).toBe(1);
    expect(map.getOrInsertComputed('a', () => 2)).toBe(1);
    expect((Math as unknown as { sumPrecise(v: number[]): number }).sumPrecise([1, 2, 3.5])).toBe(6.5);
    expect((new Uint8Array([0, 15, 255]) as unknown as { toHex(): string }).toHex()).toBe('000fff');
    const P = Promise as unknown as { try(f: (n: number) => number, n: number): Promise<number> };
    await expect(P.try((n) => n + 1, 1)).resolves.toBe(2);
    await expect(P.try(() => { throw new Error('x'); }, 1)).rejects.toThrow('x');
  });
});

describe('the parsers are pinned', () => {
  it('to exact versions: a later pdf.js changed the result of 86 of 427 files', () => {
    expect(pkg.dependencies['pdfjs-dist']).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.dependencies['fast-xml-parser']).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe('toViewport', () => {
  it('turns a page rectangle the way the viewport does', async () => {
    const { toViewport } = await import('../src/engine/pdf/render');
    expect(toViewport([10, 20, 30, 40], [1, 0, 0, -1, 0, 800])).toEqual([10, 780, 30, 760]);
    expect(toViewport([10, 20, 30, 40], [0, 1, 1, 0, 5, 6])).toEqual([25, 16, 45, 36]); // turned by 90 degrees
  });
});
