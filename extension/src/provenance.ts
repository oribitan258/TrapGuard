// Upload-body provenance: which PICKED source File does a request body belong to?
//
// The unit of decision is the SOURCE File, not the request body. A site that
// uploads in parts (a PUT per 64 KB slice, a resumable chunk protocol, …) sends
// bodies that are only a fragment of the file the user picked. Scanning a
// fragment as if it were a whole file is wrong both ways: a PDF prefix never
// opens (a false "corrupt" alarm on a valid file), and a "block" decided on the
// whole file was never applied to its fragments (a trap uploaded anyway).
//
// Two ways to link a body to its source, strongest first:
//   1. SLICE link (certain): `Blob.prototype.slice` is wrapped so every slice
//      remembers its root File and absolute offset, also through slice-of-slice.
//   2. CONTENT link (fallback): a body whose origin was not recorded (a Request
//      body, an ArrayBuffer, `new Blob([file])`, a binary string) is compared
//      byte-for-byte with the recently PICKED Files.
//
// MEMORY: the picked registry holds File REFERENCES only, never their bytes.
// A comparison reads at most ONE window (≤ WINDOW_BYTES) per step, from the
// file and from the body, so several large picks never inflate memory.
//
// No content is ever logged or stored here.

/** The largest single read during a comparison or search step. */
export const WINDOW_BYTES = 4 * 1024 * 1024;
/** Cheap first comparison before a full verify (rejects a wrong offset fast). */
export const PROBE_BYTES = 4 * 1024;
/** Needle length used by the windowed search. */
export const NEEDLE_BYTES = 64;
/** Bodies smaller than this are never content-matched (too little evidence). */
export const MIN_CONTENT_MATCH_BYTES = 512;
/** Picked-registry bounds: at most this many files, each for this long. */
export const PICKED_MAX = 10;
export const PICKED_TTL_MS = 10 * 60 * 1000;
/** Time budget for the windowed search (the cheap probes always run). */
export const SEARCH_BUDGET_MS = 1500;

/** Reads bytes [start, end) of a blob. Callers keep end - start ≤ WINDOW_BYTES. */
export type RangeReader = (blob: Blob, start: number, end: number) => Promise<Uint8Array>;

type SliceFn = (this: Blob, start?: number, end?: number, contentType?: string) => Blob;

/** A RangeReader over a given (unwrapped) slice function. */
export function makeRangeReader(slice: SliceFn = Blob.prototype.slice): RangeReader {
  return async (blob, start, end) => new Uint8Array(await slice.call(blob, start, end).arrayBuffer());
}

// ── 1. slice provenance ──────────────────────────────────────────────────────

export interface SliceOrigin {
  /** The File the bytes were cut from (chained through slice-of-slice). */
  root: File;
  /** Absolute offset of the slice's first byte inside `root`. */
  offset: number;
}

/** Spec-faithful relative index for Blob.slice (ToIntegerOrInfinity + clamp). */
function relativeIndex(value: number | undefined, size: number, fallback: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (Number.isNaN(n)) return 0;
  const i = Math.trunc(n);
  return i < 0 ? Math.max(size + i, 0) : Math.min(i, size);
}

export interface SliceProvenance {
  /** The recorded origin of a slice, or undefined for an unlinked blob. */
  originOf(blob: Blob): SliceOrigin | undefined;
  /** The UNWRAPPED slice, for internal reads that must not record origins. */
  rawSlice: SliceFn;
}

/**
 * Wrap `proto.slice` so each slice records its root File + offset. The slice
 * itself is returned unchanged (same object, same bytes, same type): the wrap
 * only observes. Any bookkeeping error is swallowed so a page's slice() can
 * never break because of TrapGuard.
 */
export function installSliceProvenance(proto: { slice: SliceFn } = Blob.prototype): SliceProvenance {
  const rawSlice = proto.slice;
  const origins = new WeakMap<Blob, SliceOrigin>();

  proto.slice = function (this: Blob, start?: number, end?: number, contentType?: string): Blob {
    const out = rawSlice.call(this, start, end, contentType);
    try {
      const base: SliceOrigin | undefined =
        this instanceof File ? { root: this, offset: 0 } : origins.get(this);
      if (base !== undefined) {
        const rel = relativeIndex(start, this.size, 0);
        origins.set(out, { root: base.root, offset: base.offset + rel });
      }
    } catch {
      /* observation only — never break the page */
    }
    return out;
  };

  return { originOf: (blob) => origins.get(blob), rawSlice };
}

// ── 2. byte comparison (windowed) ────────────────────────────────────────────

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Are bytes a[aOff, aOff+len) equal to b[bOff, bOff+len)? A PROBE-sized head is
 * compared first; the rest is compared one window at a time.
 */
export async function rangesEqual(
  a: Blob,
  aOff: number,
  b: Blob,
  bOff: number,
  len: number,
  read: RangeReader,
): Promise<boolean> {
  if (aOff < 0 || bOff < 0 || aOff + len > a.size || bOff + len > b.size) return false;
  let pos = 0;
  let step = Math.min(PROBE_BYTES, len);
  while (pos < len) {
    const n = Math.min(step, len - pos);
    const [x, y] = await Promise.all([
      read(a, aOff + pos, aOff + pos + n),
      read(b, bOff + pos, bOff + pos + n),
    ]);
    if (!bytesEqual(x, y)) return false;
    pos += n;
    step = WINDOW_BYTES;
  }
  return true;
}

// ── 3. picked registry (references only) ─────────────────────────────────────

export interface PickedEntry {
  readonly file: File;
  /** When the file was picked, or last matched (activity extends its life). */
  at: number;
  /** Where the next sequential part is expected (end of the last match). */
  nextOffset: number;
}

function isExpectedTail(entry: PickedEntry, size: number): boolean {
  return size > 0 && entry.nextOffset > 0 && entry.nextOffset + size === entry.file.size;
}

export class PickedRegistry {
  private entries: PickedEntry[] = [];
  private settling: Promise<void> = Promise.resolve();

  constructor(
    private readonly read: RangeReader,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private prune(): void {
    const t = this.now();
    this.entries = this.entries.filter((e) => t - e.at < PICKED_TTL_MS);
  }

  /**
   * Record an explicit pick. A re-pick of an IDENTICAL file (same size, same
   * bytes) REPLACES the older entry, so only the new pick (and its new
   * decision) answers content matches. Slices already cut from the old File
   * keep its decision through their slice link.
   */
  add(file: File): void {
    this.prune();
    const same = this.entries.find((e) => e.file === file);
    if (same !== undefined) {
      same.at = this.now();
      return;
    }
    const twins = this.entries.filter((e) => e.file.size === file.size);
    this.entries.unshift({ file, at: this.now(), nextOffset: 0 });
    if (this.entries.length > PICKED_MAX) this.entries.length = PICKED_MAX;
    if (twins.length === 0) return;
    this.settling = this.settling.then(async () => {
      for (const twin of twins) {
        let identical = false;
        try {
          identical = await rangesEqual(twin.file, 0, file, 0, file.size, this.read);
        } catch {
          identical = false; // unreadable → keep both (a conflict card, never a silent pick)
        }
        if (identical) this.entries = this.entries.filter((e) => e !== twin);
      }
    });
  }

  has(file: File): boolean {
    this.prune();
    return this.entries.some((e) => e.file === file);
  }

  get size(): number {
    this.prune();
    return this.entries.length;
  }

  /**
   * Is a body of `size` bytes exactly the remaining tail of a sequential upload
   * already in progress? (Synchronous, so the XHR fast path can ask it.) Only
   * then is a body below MIN_CONTENT_MATCH_BYTES worth a byte match.
   */
  expectsTail(size: number): boolean {
    this.prune();
    return this.entries.some((e) => isExpectedTail(e, size));
  }

  /** Live entries (newest first), after any pending re-pick replacement. */
  async snapshot(): Promise<PickedEntry[]> {
    await this.settling;
    this.prune();
    return [...this.entries];
  }
}

// ── 4. content match ─────────────────────────────────────────────────────────

export interface ContentMatch {
  file: File;
  offset: number;
}

export interface MatchOptions {
  read: RangeReader;
  /** Offset suggested by the request itself (e.g. a Content-Range start). */
  hintOffset?: number | null;
  /** Absolute deadline (ms, same clock as `now`) for the windowed search. */
  deadline: number;
  now?: () => number;
  /**
   * Should `file` get the expensive windowed search, given the matches found so
   * far? (The gate skips it when the file's decision is already known to equal
   * the matched files' decision, so it cannot change the outcome.)
   */
  wantSearch?: (file: File, found: readonly ContentMatch[]) => boolean;
}

export interface MatchResult {
  matches: ContentMatch[];
  /** How many files needed the windowed search (0 for a sequential upload). */
  searched: number;
  /** The search budget ran out before every wanted file was searched. */
  exhausted: boolean;
}

function indexOfNeedle(hay: Uint8Array, needle: Uint8Array, from: number): number {
  const first = needle[0];
  if (first === undefined) return -1;
  let i = hay.indexOf(first, from);
  while (i !== -1 && i + needle.length <= hay.length) {
    let ok = true;
    for (let j = 1; j < needle.length; j++) {
      if (hay[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return i;
    i = hay.indexOf(first, i + 1);
  }
  return -1;
}

/**
 * Find EVERY picked file whose bytes contain `body` (never "first match wins").
 * Per file: cheap probes at the hinted offset, the expected next offset, 0 and
 * the tail; then, only if wanted and within the budget, a windowed search.
 */
export async function findMatches(
  body: Blob,
  entries: readonly PickedEntry[],
  opts: MatchOptions,
): Promise<MatchResult> {
  const now = opts.now ?? (() => Date.now());
  const read = opts.read;
  const result: MatchResult = { matches: [], searched: 0, exhausted: false };
  if (body.size === 0) return result;

  // A small body is too little evidence on its own: it may only CONTINUE a
  // sequential upload already linked to a file, as that file's exact tail.
  if (body.size < MIN_CONTENT_MATCH_BYTES) {
    for (const entry of entries) {
      if (!isExpectedTail(entry, body.size)) continue;
      if (await rangesEqual(body, 0, entry.file, entry.nextOffset, body.size, read)) {
        result.matches.push({ file: entry.file, offset: entry.nextOffset });
        entry.nextOffset = entry.file.size;
        entry.at = now();
      }
    }
    return result;
  }

  const fits = entries.filter((e) => e.file.size >= body.size);
  const unmatched: PickedEntry[] = [];

  // Phase 1: cheap probes, every candidate.
  for (const entry of fits) {
    const last = entry.file.size - body.size;
    const offsets: number[] = [];
    for (const o of [opts.hintOffset ?? -1, entry.nextOffset, 0, last]) {
      if (o >= 0 && o <= last && !offsets.includes(o)) offsets.push(o);
    }
    let hit = -1;
    for (const o of offsets) {
      if (await rangesEqual(body, 0, entry.file, o, body.size, read)) {
        hit = o;
        break;
      }
    }
    if (hit >= 0) {
      result.matches.push({ file: entry.file, offset: hit });
      entry.nextOffset = hit + body.size;
      entry.at = now();
    } else {
      unmatched.push(entry);
    }
  }

  // Phase 2: windowed search, only where it can change the outcome.
  const needleLen = Math.min(NEEDLE_BYTES, body.size);
  let needle: Uint8Array | null = null;
  for (const entry of unmatched) {
    if (opts.wantSearch && !opts.wantSearch(entry.file, result.matches)) continue;
    if (now() >= opts.deadline) {
      result.exhausted = true;
      break;
    }
    result.searched++;
    needle ??= await read(body, 0, needleLen);
    const last = entry.file.size - body.size;
    let found = -1;
    // Windows overlap by needleLen - 1 so a needle across a boundary is seen.
    for (let win = 0; win <= last && found < 0; win += WINDOW_BYTES - needleLen + 1) {
      if (now() >= opts.deadline) {
        result.exhausted = true;
        break;
      }
      const end = Math.min(entry.file.size, win + WINDOW_BYTES);
      const hay = await read(entry.file, win, end);
      let i = indexOfNeedle(hay, needle, 0);
      while (i !== -1) {
        const o = win + i;
        if (o > last) break;
        if (await rangesEqual(body, 0, entry.file, o, body.size, read)) {
          found = o;
          break;
        }
        if (now() >= opts.deadline) {
          result.exhausted = true;
          break;
        }
        i = indexOfNeedle(hay, needle, i + 1);
      }
    }
    if (found >= 0) {
      result.matches.push({ file: entry.file, offset: found });
      entry.nextOffset = found + body.size;
      entry.at = now();
    }
    if (result.exhausted) break;
  }
  return result;
}

// ── 5. request evidence ──────────────────────────────────────────────────────

export interface RangeEvidence {
  /** First byte offset the request claims to carry, or null. */
  start: number | null;
  /** True only for a PARTIAL range (the body is a part of a larger whole). */
  partial: boolean;
}

/** Parse a `Content-Range: bytes a-b/total` header. Never throws. */
export function parseContentRange(header: string | null | undefined): RangeEvidence {
  const none: RangeEvidence = { start: null, partial: false };
  if (!header) return none;
  const m = /^\s*bytes\s+(\d+)-(\d+)\/(\d+|\*)\s*$/i.exec(header);
  if (!m) return none;
  const start = Number(m[1]);
  const end = Number(m[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return none;
  if (m[3] === '*') return { start, partial: true };
  const total = Number(m[3]);
  return { start, partial: Number.isSafeInteger(total) && end - start + 1 < total };
}
