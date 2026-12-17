// Bridge → background file transfer for the background-engine fallback
// (strict-CSP hosts; see RemoteScan in src/engine/messages.ts for why it exists).
//
// Runtime messaging is JSON-only, so the bytes travel as base64 — and Chrome
// refuses a single message above 64 MiB. One message per file therefore failed
// for every file of ~48 MiB and up (base64 grows 4/3), leaving files the engine
// accepts (≤ 50 MiB) unchecked. The file now travels over a dedicated Port in
// fixed-size chunks:
//
//   bridge                                 background
//   connect(REMOTE_SCAN_PORT) ───────────▶ onConnect
//   {begin, name, type, size}  ──────────▶ size check → allocate ONE buffer
//   {chunk, offset, b64} × N   ──────────▶ decode in place, offsets contiguous
//   {end}                      ──────────▶ exactly `size` bytes? → scan() ONCE
//                              ◀────────── {found, threats, hidden} × M  (while it scans)
//                              ◀────────── {result, verdict, report}
//
// Failure semantics (never a silent clean):
//   • the port drops before {result} → the bridge rejects → INTERNAL ("לא נבדק")
//   • the port drops mid-transfer → the background releases the buffer and
//     never scans the partial bytes
//   • any protocol violation (gap, overlap, overflow, short file, bad frame)
//     → an INTERNAL error report, not a scan of whatever arrived
//
// Only this extension's own content scripts can connect (no
// externally_connectable), but frames are still validated.
import type { FileInfo, Report } from './engine/schema';
import type { Verdict } from './engine/verdict';
import { baseFileInfo, exceedsScanLimit, oversizedReport } from './engine/sizeLimit';
import { internalErrorReport } from './engine/ooxml/report';
import { cappedSender, type Found, type OnFound } from './engine/progress';

export const REMOTE_SCAN_PORT = 'tg-remote-scan';

/** Raw bytes per chunk: 4 MiB → ~5.3 MiB of base64, far below the 64 MiB cap. */
export const TRANSFER_CHUNK_BYTES = 4 * 1024 * 1024;

export type TransferFrame =
  | { kind: 'begin'; name: string; type: string; size: number }
  | { kind: 'chunk'; offset: number; b64: string }
  | { kind: 'end' };

export interface TransferResult {
  kind: 'result';
  verdict: Verdict;
  report: Report;
}

/** Findings of a scan that is still running (engine/progress.ts). */
export interface TransferFound extends Found {
  kind: 'found';
}

/** The slice of chrome.runtime.Port both ends use (a fake one in unit tests). */
export interface PortLike {
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(cb: (message: unknown) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
}

function isNonNegInt(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
}

export function isTransferFrame(m: unknown): m is TransferFrame {
  if (m === null || typeof m !== 'object') return false;
  const r = m as Record<string, unknown>;
  switch (r.kind) {
    case 'begin':
      return typeof r.name === 'string' && typeof r.type === 'string' && isNonNegInt(r.size);
    case 'chunk':
      return isNonNegInt(r.offset) && typeof r.b64 === 'string';
    case 'end':
      return true;
    default:
      return false;
  }
}

function isTransferResult(m: unknown): m is TransferResult {
  if (m === null || typeof m !== 'object') return false;
  const r = m as Record<string, unknown>;
  return r.kind === 'result' && typeof r.verdict === 'string' && typeof r.report === 'object' && r.report !== null;
}

function isTransferFound(m: unknown): m is TransferFound {
  if (m === null || typeof m !== 'object') return false;
  const r = m as Record<string, unknown>;
  return r.kind === 'found' && Array.isArray(r.threats) && Array.isArray(r.hidden);
}

/** base64-encode bytes (chunked so fromCharCode never gets too many arguments). */
export function bytesToBase64(bytes: Uint8Array): string {
  const STEP = 0x2000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += STEP) {
    binary += String.fromCharCode(...bytes.subarray(i, i + STEP));
  }
  return btoa(binary);
}

// ── bridge side ──────────────────────────────────────────────────────────────

/**
 * Send `file` over `port` and resolve with the background's verdict. Reads the
 * file one chunk at a time (the page never holds a second full copy). Rejects —
 * never resolves clean — if the port drops or a read fails before the result.
 * `signal` (the bridge's scan deadline) aborts it the same way. Always
 * disconnects the port when done, which makes the background drop its buffer.
 */
export function sendFileForScan(
  port: PortLike,
  file: Blob & { name: string },
  chunkBytes: number = TRANSFER_CHUNK_BYTES,
  signal?: AbortSignal,
  onFound?: OnFound,
): Promise<{ verdict: Verdict; report: Report }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      try { port.disconnect(); } catch { /* already gone */ }
      fn();
    };
    // Our own disconnect() never fires our own onDisconnect (Chrome), so an
    // abort must settle here or the promise would stay pending forever.
    const onAbort = (): void => settle(() => reject(new Error('transfer aborted')));
    if (signal?.aborted) { onAbort(); return; }
    signal?.addEventListener('abort', onAbort);
    port.onDisconnect.addListener(() => settle(() => reject(new Error('transfer interrupted'))));
    port.onMessage.addListener((m) => {
      if (isTransferFound(m)) {
        if (!settled) onFound?.({ threats: m.threats, hidden: m.hidden, ...(m.fileType && { fileType: m.fileType }) });
        return;
      }
      if (isTransferResult(m)) settle(() => resolve({ verdict: m.verdict, report: m.report }));
      else settle(() => reject(new Error('bad reply')));
    });
    void (async () => {
      try {
        const begin: TransferFrame = { kind: 'begin', name: file.name, type: file.type, size: file.size };
        port.postMessage(begin);
        for (let offset = 0; offset < file.size && !settled; offset += chunkBytes) {
          const end = Math.min(offset + chunkBytes, file.size);
          const bytes = new Uint8Array(await file.slice(offset, end).arrayBuffer());
          if (settled) return;
          if (bytes.length !== end - offset) throw new Error('short read');
          const chunk: TransferFrame = { kind: 'chunk', offset, b64: bytesToBase64(bytes) };
          port.postMessage(chunk);
        }
        if (settled) return;
        const done: TransferFrame = { kind: 'end' };
        port.postMessage(done);
      } catch (err) {
        // A read failure or a post on a port that just dropped.
        settle(() => reject(err instanceof Error ? err : new Error('transfer failed')));
      }
    })();
  });
}

// ── background side ──────────────────────────────────────────────────────────

/** One file being received: a single buffer, filled strictly in order. */
export class TransferAssembly {
  private buf: Uint8Array<ArrayBuffer> | null;
  private filled = 0;

  constructor(readonly size: number) {
    this.buf = new Uint8Array(size);
  }

  get received(): number {
    return this.filled;
  }

  get held(): boolean {
    return this.buf !== null;
  }

  /** Decode one base64 chunk straight into place. Throws on a gap/overlap/overflow. */
  add(offset: number, b64: string): void {
    const buf = this.buf;
    if (buf === null) throw new Error('released');
    if (offset !== this.filled) throw new Error('out of order');
    const bin = atob(b64);
    if (bin.length === 0 || offset + bin.length > this.size) throw new Error('bad chunk size');
    for (let i = 0; i < bin.length; i++) buf[offset + i] = bin.charCodeAt(i);
    this.filled += bin.length;
  }

  /** The whole file, exactly once; throws if any byte is missing. */
  take(): Uint8Array<ArrayBuffer> {
    const buf = this.buf;
    if (buf === null) throw new Error('released');
    if (this.filled !== this.size) throw new Error('incomplete');
    this.buf = null;
    return buf;
  }

  release(): void {
    this.buf = null;
  }
}

export interface ServeHandle {
  /** True while transfer bytes are held in memory (for tests). */
  holding(): boolean;
  /** How many times scanFile ran (0 or 1; for tests). */
  scans(): number;
}

/**
 * Serve one transfer on `port`: assemble, scan the whole file once, reply.
 * Partial bytes are never scanned; a dropped port releases them at once.
 */
export function serveFileScan(port: PortLike, scanFile: (file: File, onFound: OnFound) => Promise<Report>): ServeHandle {
  let state: 'begin' | 'receiving' | 'scanning' | 'done' = 'begin';
  let info: FileInfo = baseFileInfo('', 0);
  let type = '';
  let assembly: TransferAssembly | null = null;
  let scanCount = 0;

  const finish = (verdict: Verdict, report: Report): void => {
    state = 'done';
    assembly?.release();
    assembly = null;
    const reply: TransferResult = { kind: 'result', verdict, report };
    try { port.postMessage(reply); } catch { /* the bridge is gone */ }
  };
  const fail = (): void => finish('error', internalErrorReport(info));

  port.onDisconnect.addListener(() => {
    state = 'done';
    assembly?.release();
    assembly = null;
  });

  port.onMessage.addListener((m) => {
    if (state === 'done' || state === 'scanning') return;
    if (!isTransferFrame(m)) { fail(); return; }

    if (state === 'begin') {
      if (m.kind !== 'begin') { fail(); return; }
      info = baseFileInfo(m.name, m.size);
      type = m.type;
      // Same limit + boundary as the engine; refused before any allocation.
      if (exceedsScanLimit(m.size)) { finish('error', oversizedReport(info)); return; }
      assembly = new TransferAssembly(m.size);
      state = 'receiving';
      return;
    }

    // state === 'receiving'
    const a = assembly;
    if (a === null) { fail(); return; }
    if (m.kind === 'chunk') {
      try { a.add(m.offset, m.b64); } catch { fail(); }
      return;
    }
    if (m.kind !== 'end') { fail(); return; }
    let bytes: Uint8Array<ArrayBuffer>;
    try { bytes = a.take(); } catch { fail(); return; }
    assembly = null;
    state = 'scanning';
    scanCount++;
    const file = new File([bytes], info.path, { type: type || 'application/octet-stream' });
    const onFound = cappedSender((found) => {
      const frame: TransferFound = { kind: 'found', ...found };
      if (state === 'scanning') port.postMessage(frame);
    });
    void scanFile(file, onFound).then(
      (report) => finish(report.verdict, report),
      () => fail(),
    );
  });

  return {
    holding: () => assembly?.held === true,
    scans: () => scanCount,
  };
}
