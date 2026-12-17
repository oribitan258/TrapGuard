// Session-1 fix: link an upload body to its SOURCE File (src/provenance.ts).
//   • slice links survive slice-of-slice with spec-faithful offsets
//   • the picked registry holds File REFERENCES only, never bytes
//   • every comparison/search read is at most ONE window
//   • a sequential upload never triggers the windowed search
//   • content matching returns EVERY matching file (never "first wins", D3)
//   • an identical re-pick replaces the older entry (D2)
//   • Content-Range evidence parsing
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  installSliceProvenance,
  makeRangeReader,
  PickedRegistry,
  findMatches,
  rangesEqual,
  parseContentRange,
  WINDOW_BYTES,
  PICKED_MAX,
  PICKED_TTL_MS,
  type RangeReader,
  type SliceProvenance,
} from '../src/provenance';
import { isNoticeCode, NOTICE_REASONS, NOTICE_TITLE } from '../src/overlay/localize';

function bytes(n: number, seed: number): Uint8Array {
  const out = new Uint8Array(n);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out[i] = x & 0xff;
  }
  return out;
}

function file(data: Uint8Array, name = 'f.pdf'): File {
  return new File([data as BlobPart], name, { type: 'application/pdf' });
}

/** A reader that records every read length (to prove the one-window bound). */
function countingReader(): { read: RangeReader; lengths: number[] } {
  const base = makeRangeReader();
  const lengths: number[] = [];
  return {
    lengths,
    read: async (blob, start, end) => {
      lengths.push(end - start);
      return base(blob, start, end);
    },
  };
}

describe('slice provenance', () => {
  const original = Blob.prototype.slice;
  let prov: SliceProvenance;
  beforeAll(() => {
    prov = installSliceProvenance(Blob.prototype);
  });
  afterAll(() => {
    Blob.prototype.slice = original;
  });

  it('links a slice to its root File with the absolute offset', () => {
    const f = file(bytes(1000, 1));
    const s = f.slice(100, 400);
    expect(prov.originOf(s)).toEqual({ root: f, offset: 100 });
  });

  it('chains slice-of-slice to the root', () => {
    const f = file(bytes(1000, 2));
    const s = f.slice(100, 900).slice(50, 60);
    expect(prov.originOf(s)).toEqual({ root: f, offset: 150 });
  });

  it('follows Blob.slice negative/clamped index semantics', () => {
    const f = file(bytes(1000, 3));
    expect(prov.originOf(f.slice(-100))?.offset).toBe(900);
    expect(prov.originOf(f.slice(-5000))?.offset).toBe(0);
    expect(prov.originOf(f.slice(5000))?.offset).toBe(1000);
    expect(prov.originOf(f.slice())?.offset).toBe(0);
  });

  it('does not change slice semantics (same bytes, same type)', async () => {
    const data = bytes(1000, 4);
    const f = file(data);
    const s = f.slice(10, 20, 'text/plain');
    expect(s.size).toBe(10);
    expect(s.type).toBe('text/plain');
    expect([...new Uint8Array(await s.arrayBuffer())]).toEqual([...data.subarray(10, 20)]);
  });

  it('leaves a plain Blob (no File root) unlinked', () => {
    const b = new Blob([bytes(100, 5) as BlobPart]);
    expect(prov.originOf(b.slice(0, 10))).toBeUndefined();
  });
});

describe('picked registry', () => {
  it('holds only references + bookkeeping — never bytes', async () => {
    const reg = new PickedRegistry(makeRangeReader());
    const f = file(bytes(5000, 6));
    reg.add(f);
    const [entry] = await reg.snapshot();
    expect(Object.keys(entry ?? {}).sort()).toEqual(['at', 'file', 'nextOffset']);
    expect(entry?.file).toBe(f);
    for (const v of Object.values(entry ?? {})) {
      expect(v instanceof Uint8Array || v instanceof ArrayBuffer).toBe(false);
    }
  });

  it('caps the count and expires entries', async () => {
    let t = 0;
    const reg = new PickedRegistry(makeRangeReader(), () => t);
    for (let i = 0; i < PICKED_MAX + 3; i++) reg.add(file(bytes(600 + i, i + 10)));
    expect((await reg.snapshot()).length).toBe(PICKED_MAX);
    t = PICKED_TTL_MS + 1;
    expect((await reg.snapshot()).length).toBe(0);
  });

  it('an identical re-pick REPLACES the older entry (D2)', async () => {
    const reg = new PickedRegistry(makeRangeReader());
    const data = bytes(3000, 7);
    const first = file(data, 'trap.pdf');
    const again = file(data, 'trap.pdf');
    reg.add(first);
    reg.add(again);
    const files = (await reg.snapshot()).map((e) => e.file);
    expect(files).toEqual([again]);
  });

  it('a same-size but DIFFERENT file is kept alongside', async () => {
    const reg = new PickedRegistry(makeRangeReader());
    const a = file(bytes(3000, 8));
    const b = file(bytes(3000, 9));
    reg.add(a);
    reg.add(b);
    expect((await reg.snapshot()).map((e) => e.file)).toEqual([b, a]);
  });
});

describe('rangesEqual / reads', () => {
  it('never reads more than one window at a time', async () => {
    const data = bytes(WINDOW_BYTES * 2 + 12345, 11);
    const f = file(data);
    const body = new Blob([data.subarray(1000) as BlobPart]);
    const { read, lengths } = countingReader();
    expect(await rangesEqual(body, 0, f, 1000, body.size, read)).toBe(true);
    expect(Math.max(...lengths)).toBeLessThanOrEqual(WINDOW_BYTES);
  });

  it('rejects a mismatch at the first probe without reading on', async () => {
    const f = file(bytes(WINDOW_BYTES * 2, 12));
    const body = new Blob([bytes(WINDOW_BYTES, 13) as BlobPart]);
    const { read, lengths } = countingReader();
    expect(await rangesEqual(body, 0, f, 0, body.size, read)).toBe(false);
    expect(lengths.length).toBe(2); // one probe from each side
  });
});

describe('findMatches', () => {
  const CHUNK = 64 * 1024;

  it('a sequential upload links every part WITHOUT the windowed search', async () => {
    const data = bytes(CHUNK * 5 + 777, 20);
    const src = file(data, 'tutorial1.pdf');
    const reg = new PickedRegistry(makeRangeReader());
    reg.add(src);
    reg.add(file(bytes(CHUNK * 8, 21), 'other.pdf'));
    for (let off = 0; off < data.length; off += CHUNK) {
      const body = new Blob([data.subarray(off, Math.min(off + CHUNK, data.length)) as BlobPart]);
      const r = await findMatches(body, await reg.snapshot(), {
        read: makeRangeReader(),
        deadline: Date.now() + 5000,
        // the other file's decision equals the match's → no reason to search it
        wantSearch: (_f, found) => found.length === 0,
      });
      if (body.size >= 512) {
        expect(r.matches.map((m) => [m.file.name, m.offset])).toEqual([['tutorial1.pdf', off]]);
        expect(r.searched).toBe(0);
      }
    }
  });

  it('finds an out-of-order part by the windowed search', async () => {
    const data = bytes(WINDOW_BYTES + 300_000, 22);
    const src = file(data);
    const reg = new PickedRegistry(makeRangeReader());
    reg.add(src);
    const off = WINDOW_BYTES - 10; // straddles a window boundary
    const body = new Blob([data.subarray(off, off + 5000) as BlobPart]);
    const { read, lengths } = countingReader();
    const r = await findMatches(body, await reg.snapshot(), { read, deadline: Date.now() + 5000 });
    expect(r.matches).toEqual([{ file: src, offset: off }]);
    expect(r.searched).toBe(1);
    expect(Math.max(...lengths)).toBeLessThanOrEqual(WINDOW_BYTES);
  });

  it('returns EVERY matching file — a prefix-identical trap and its clean original (D3)', async () => {
    const clean = bytes(20_000, 23);
    const trapData = new Uint8Array(26_000);
    trapData.set(clean);
    trapData.set(bytes(6_000, 24), 20_000); // "incremental update" appended
    const b = file(clean, 'B.pdf');
    const a = file(trapData, 'A.pdf');
    const reg = new PickedRegistry(makeRangeReader());
    reg.add(b);
    reg.add(a);
    const body = new Blob([clean as BlobPart]); // unlinked body identical to B
    const r = await findMatches(body, await reg.snapshot(), {
      read: makeRangeReader(),
      deadline: Date.now() + 5000,
    });
    expect(r.matches.map((m) => m.file.name).sort()).toEqual(['A.pdf', 'B.pdf']);
  });

  it('stops at the search budget and reports it', async () => {
    const reg = new PickedRegistry(makeRangeReader());
    reg.add(file(bytes(200_000, 25)));
    const body = new Blob([bytes(4096, 26) as BlobPart]); // matches nothing
    const r = await findMatches(body, await reg.snapshot(), {
      read: makeRangeReader(),
      deadline: Date.now() - 1,
    });
    expect(r.matches).toEqual([]);
    expect(r.exhausted).toBe(true);
  });

  it('a small body links only as the exact tail of a linked sequence', async () => {
    const data = bytes(10_000 + 100, 27);
    const src = file(data);
    const reg = new PickedRegistry(makeRangeReader());
    reg.add(src);
    const opts = { read: makeRangeReader(), deadline: Date.now() + 5000 };
    const tail = new Blob([data.subarray(10_000) as BlobPart]);
    // before any sequence: too little evidence
    expect(reg.expectsTail(100)).toBe(false);
    expect((await findMatches(tail, await reg.snapshot(), opts)).matches).toEqual([]);
    await findMatches(new Blob([data.subarray(0, 10_000) as BlobPart]), await reg.snapshot(), opts);
    expect(reg.expectsTail(100)).toBe(true);
    expect((await findMatches(tail, await reg.snapshot(), opts)).matches).toEqual([
      { file: src, offset: 10_000 },
    ]);
  });
});

describe('parseContentRange', () => {
  it.each([
    ['bytes 0-65535/200000', { start: 0, partial: true }],
    ['bytes 65536-131071/*', { start: 65536, partial: true }],
    ['bytes 0-199999/200000', { start: 0, partial: false }],
    ['bytes */200000', { start: null, partial: false }],
    ['garbage', { start: null, partial: false }],
    [null, { start: null, partial: false }],
  ])('%s', (header, expected) => {
    expect(parseContentRange(header)).toEqual(expected);
  });
});

describe('passive notice wording (D1)', () => {
  it('every listed failure code gets the notice; UNSUPPORTED stays silent', () => {
    for (const code of ['CORRUPT', 'ENCRYPTED', 'OVERSIZED', 'INTERNAL', 'TIMEOUT', 'IO']) {
      expect(isNoticeCode(code)).toBe(true);
    }
    expect(isNoticeCode('UNSUPPORTED')).toBe(false);
    expect(isNoticeCode('toString')).toBe(false);
    expect(isNoticeCode(undefined)).toBe(false);
  });

  it('never calls the file corrupt', () => {
    expect(NOTICE_TITLE).toBe('הסריקה לא הושלמה');
    for (const reason of Object.values(NOTICE_REASONS)) expect(reason).not.toContain('פגום');
    expect(NOTICE_REASONS.CORRUPT).toBe('לא ניתן לפתוח את הקובץ');
  });
});
