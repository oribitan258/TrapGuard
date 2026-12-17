// Four recent JavaScript functions that pdf.js calls on the way of every PDF and does not bring along. In a browser
// without them each PDF failed to open and went out as "not checked". Imported before pdf.js, in the engine's own realm
// (Worker or background), never in a page. pdf.js's "legacy" build fills many more, at about 70 KB compressed for each copy of the engine.
type Insert = (key: unknown, make: (key: unknown) => unknown) => unknown;

function getOrInsertComputed(this: Map<unknown, unknown>, key: unknown, make: (key: unknown) => unknown): unknown {
  if (!this.has(key)) this.set(key, make(key));
  return this.get(key);
}
for (const proto of [Map.prototype, WeakMap.prototype] as unknown as { getOrInsertComputed?: Insert }[]) {
  proto.getOrInsertComputed ??= getOrInsertComputed as Insert;
}

// pdf.js adds up glyph widths and byte counts: a plain sum is exact enough for the first and exact for the second.
(Math as { sumPrecise?: (values: Iterable<number>) => number }).sumPrecise ??= (values) => {
  let sum = 0;
  for (const v of values) sum += v;
  return sum;
};

(Uint8Array.prototype as { toHex?: () => string }).toHex ??= function (this: Uint8Array): string {
  let out = '';
  for (const b of this) out += b.toString(16).padStart(2, '0');
  return out;
};

(Promise as { try?: (run: (...args: unknown[]) => unknown, ...args: unknown[]) => Promise<unknown> }).try ??= (run, ...args) =>
  new Promise((resolve) => resolve(run(...args)));

export {};
