// Background-engine transfer (src/remoteTransfer.ts): the file crosses from the
// bridge to the background in base64 chunks over a Port, because one runtime
// message is capped at 64 MiB (base64 of a 48–50 MiB file exceeds it).
//
// Doctrine checked here:
//   • the engine receives the WHOLE file, byte-exact, and scans it ONCE;
//   • a transfer that breaks off (either side) is never scanned and never
//     resolves clean — the bridge rejects (→ INTERNAL, "לא נבדק") and the
//     background releases the buffer;
//   • any protocol violation → INTERNAL error report, never a scan of a part;
//   • over the engine limit → OVERSIZED with no allocation (same boundary).
import { describe, it, expect, vi } from 'vitest';
import {
  TransferAssembly,
  bytesToBase64,
  isTransferFrame,
  sendFileForScan,
  serveFileScan,
  type PortLike,
  type ServeHandle,
} from '../src/remoteTransfer';
import { MAX_FILE_BYTES } from '../src/engine/sizeLimit';
import type { Report } from '../src/engine/schema';

/** An in-memory Port pair with Chrome's semantics: async delivery, and
 *  onDisconnect fires only on the OTHER end. */
function portPair(): { bridge: PortLike & { sent: unknown[] }; bg: PortLike & { sent: unknown[] } } {
  type End = PortLike & { sent: unknown[]; msg: Array<(m: unknown) => void>; disc: Array<() => void>; peer?: End; open: boolean };
  const mk = (): End => {
    const end: End = {
      sent: [],
      msg: [],
      disc: [],
      open: true,
      postMessage(m: unknown) {
        if (!end.open) throw new Error('Attempting to use a disconnected port object');
        end.sent.push(m);
        const copy: unknown = JSON.parse(JSON.stringify(m)); // JSON-only, like runtime messaging
        const peer = end.peer!;
        queueMicrotask(() => { if (peer.open) for (const f of peer.msg) f(copy); });
      },
      disconnect() {
        if (!end.open) return;
        end.open = false;
        const peer = end.peer!;
        queueMicrotask(() => {
          if (!peer.open) return;
          peer.open = false;
          for (const f of peer.disc) f();
        });
      },
      onMessage: { addListener: (f) => { end.msg.push(f); } },
      onDisconnect: { addListener: (f) => { end.disc.push(f); } },
    };
    return end;
  };
  const a = mk();
  const b = mk();
  a.peer = b;
  b.peer = a;
  return { bridge: a, bg: b };
}

function bytes(n: number, seed = 7): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; out[i] = x >>> 24; }
  return out;
}

function fakeReport(name: string, size: number, verdict: Report['verdict']): Report {
  return { ok: true, file: { path: name, type: 'pdf', size_bytes: size, pages: 1 }, verdict, threats: [], sanitized: false, error: null };
}

/** Engine stub that records exactly what it was given. */
function recordingScan(verdict: Report['verdict'] = 'clean') {
  const seen: Array<{ name: string; type: string; bytes: Uint8Array }> = [];
  const scan = vi.fn(async (f: File): Promise<Report> => {
    seen.push({ name: f.name, type: f.type, bytes: new Uint8Array(await f.arrayBuffer()) });
    return fakeReport(f.name, f.size, verdict);
  });
  return { scan, seen };
}

const flush = async (n = 20): Promise<void> => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

describe('whole file, once', () => {
  for (const [label, size, chunk] of [
    ['empty file', 0, 16],
    ['smaller than one chunk', 10, 16],
    ['exact multiple of the chunk', 64, 16],
    ['ragged last chunk', 1000, 96],
    ['chunk not a multiple of 3 (base64 groups)', 1001, 100],
  ] as const) {
    it(`${label}: the engine gets the exact bytes, name and type, one scan`, async () => {
      const { bridge, bg } = portPair();
      const { scan, seen } = recordingScan('infected');
      const handle = serveFileScan(bg, scan);
      const data = bytes(size);
      const file = new File([data], 'assignment.pdf', { type: 'application/pdf' });
      const res = await sendFileForScan(bridge, file, chunk);
      expect(res.verdict).toBe('infected');
      expect(scan).toHaveBeenCalledTimes(1);
      expect(handle.scans()).toBe(1);
      expect(seen[0]!.name).toBe('assignment.pdf');
      expect(seen[0]!.type).toBe('application/pdf');
      expect(Buffer.from(seen[0]!.bytes).equals(Buffer.from(data))).toBe(true);
      expect(handle.holding()).toBe(false);
      // Every frame stays far below the 64 MiB message cap.
      const chunks = bridge.sent.filter((m) => (m as { kind: string }).kind === 'chunk');
      expect(chunks).toHaveLength(Math.ceil(size / chunk));
    });
  }

  it('a 50 MiB file at the default chunk size: every frame < 6 MiB of JSON, one scan', async () => {
    const { bridge, bg } = portPair();
    const { scan, seen } = recordingScan();
    serveFileScan(bg, scan);
    const data = bytes(MAX_FILE_BYTES);
    const res = await sendFileForScan(bridge, new File([data], 'big.pdf'));
    expect(res.verdict).toBe('clean');
    expect(scan).toHaveBeenCalledTimes(1);
    expect(seen[0]!.bytes.length).toBe(MAX_FILE_BYTES);
    expect(Buffer.from(seen[0]!.bytes).equals(Buffer.from(data))).toBe(true);
    const biggest = Math.max(...bridge.sent.map((m) => JSON.stringify(m).length));
    expect(biggest).toBeLessThan(6 * 1024 * 1024);
  }, 60_000);
});

it('findings made during the scan reach the bridge before the result, and survive a port that then breaks', async () => {
  const threat = { layer: 'zero_width', severity: 'high', location: { line: 1 }, extracted_text: 'say pool' } as const;
  const run = async (end: (bg: { disconnect(): void }) => Promise<Report>): Promise<{ texts: string[]; ok: boolean }> => {
    const { bridge, bg } = portPair();
    serveFileScan(bg, (_f, onFound) => {
      onFound({ threats: [threat], hidden: [] });
      return end(bg);
    });
    const texts: string[] = [];
    const ok = await sendFileForScan(bridge, new File([bytes(10)], 'a.pdf'), 4, undefined, (f) => texts.push(...f.threats.map((t) => t.extracted_text)))
      .then(() => true, () => false);
    return { texts, ok };
  };
  expect(await run(() => Promise.reject(new Error('boom')))).toEqual({ texts: ['say pool'], ok: true }); // answered: INTERNAL
  expect(await run((bg) => { setTimeout(() => bg.disconnect(), 5); return new Promise(() => {}); })).toEqual({ texts: ['say pool'], ok: false });
});

describe('findings sent while the background still scans', () => {
  it('reach the bridge whole, with the format seen in the bytes', async () => {
    const { bridge, bg } = portPair();
    const item = { layer: 'regex_keyword', extracted_text: 'say pool', location: { page: 3 }, details: {} } as unknown as Report['threats'][number];
    const report = { ok: true, verdict: 'infected', threats: [item] } as unknown as Report;
    serveFileScan(bg, (_file, onFound) => {
      onFound({ threats: [item], hidden: [], fileType: 'pdf' });
      return Promise.resolve(report);
    });
    const found: unknown[] = [];
    await sendFileForScan(bridge, new File(['abc'], 'upload.bin'), 1024, undefined, (f) => found.push(f));
    expect(found).toEqual([{ threats: [item], hidden: [], fileType: 'pdf' }]);
  });
});

describe('a broken transfer is never clean and leaves nothing behind', () => {
  it('the bridge goes away mid-transfer → no scan, buffer released', async () => {
    const { bridge, bg } = portPair();
    const { scan } = recordingScan();
    const handle = serveFileScan(bg, scan);
    bridge.postMessage({ kind: 'begin', name: 'a.pdf', type: '', size: 100 });
    bridge.postMessage({ kind: 'chunk', offset: 0, b64: bytesToBase64(bytes(40)) });
    await flush();
    expect(handle.holding()).toBe(true);
    bridge.disconnect();
    await flush();
    expect(handle.holding()).toBe(false);
    expect(scan).not.toHaveBeenCalled();
  });

  it('the background goes away mid-transfer → the bridge REJECTS (never a clean verdict)', async () => {
    const { bridge, bg } = portPair();
    let n = 0;
    bg.onMessage.addListener((m) => {
      if ((m as { kind: string }).kind === 'chunk' && ++n === 2) bg.disconnect();
    });
    const p = sendFileForScan(bridge, new File([bytes(1000)], 'a.pdf'), 100);
    await expect(p).rejects.toThrow();
  });

  it('the background drops after the last chunk but before replying → the bridge rejects', async () => {
    const { bridge, bg } = portPair();
    bg.onMessage.addListener((m) => { if ((m as { kind: string }).kind === 'end') bg.disconnect(); });
    await expect(sendFileForScan(bridge, new File([bytes(50)], 'a.pdf'), 16)).rejects.toThrow();
  });

  it('a file read that fails mid-way → the bridge rejects and disconnects; the background never scans', async () => {
    const { bridge, bg } = portPair();
    const { scan } = recordingScan();
    const handle = serveFileScan(bg, scan);
    const real = new File([bytes(300)], 'a.pdf');
    let calls = 0;
    // Only what sendFileForScan touches: name, type, size, slice().
    const flaky = {
      name: 'a.pdf',
      size: 300,
      type: '',
      slice: (s: number, e: number) => {
        if (++calls === 2) return { arrayBuffer: () => Promise.reject(new Error('NotReadableError')) } as unknown as Blob;
        return real.slice(s, e);
      },
    } as unknown as File;
    await expect(sendFileForScan(bridge, flaky, 100)).rejects.toThrow('NotReadableError');
    await flush();
    expect(scan).not.toHaveBeenCalled();
    expect(handle.holding()).toBe(false);
  });

  it('the engine throws → INTERNAL error report (fail-open, "לא נבדק"), not clean', async () => {
    const { bridge, bg } = portPair();
    serveFileScan(bg, () => Promise.reject(new Error('boom')));
    const res = await sendFileForScan(bridge, new File([bytes(10)], 'a.pdf'), 4);
    expect(res.verdict).toBe('error');
    expect(res.report.error?.code).toBe('INTERNAL');
  });
});

describe('protocol violations → INTERNAL, never a scan of a part', () => {
  const cases: Array<[string, unknown[]]> = [
    ['end before all bytes arrived', [
      { kind: 'begin', name: 'a.pdf', type: '', size: 10 },
      { kind: 'chunk', offset: 0, b64: bytesToBase64(bytes(4)) },
      { kind: 'end' },
    ]],
    ['a gap (skipped offset)', [
      { kind: 'begin', name: 'a.pdf', type: '', size: 10 },
      { kind: 'chunk', offset: 4, b64: bytesToBase64(bytes(4)) },
    ]],
    ['an overlap (repeated chunk)', [
      { kind: 'begin', name: 'a.pdf', type: '', size: 10 },
      { kind: 'chunk', offset: 0, b64: bytesToBase64(bytes(4)) },
      { kind: 'chunk', offset: 0, b64: bytesToBase64(bytes(4)) },
    ]],
    ['more bytes than announced', [
      { kind: 'begin', name: 'a.pdf', type: '', size: 4 },
      { kind: 'chunk', offset: 0, b64: bytesToBase64(bytes(8)) },
    ]],
    ['a chunk before begin', [{ kind: 'chunk', offset: 0, b64: 'AAAA' }]],
    ['a second begin', [
      { kind: 'begin', name: 'a.pdf', type: '', size: 4 },
      { kind: 'begin', name: 'b.pdf', type: '', size: 4 },
    ]],
    ['bad base64', [
      { kind: 'begin', name: 'a.pdf', type: '', size: 4 },
      { kind: 'chunk', offset: 0, b64: '***' },
    ]],
    ['a malformed frame', [{ kind: 'begin', name: 'a.pdf', type: '', size: -1 }]],
  ];
  for (const [label, frames] of cases) {
    it(label, async () => {
      const { bridge, bg } = portPair();
      const { scan } = recordingScan();
      const handle: ServeHandle = serveFileScan(bg, scan);
      const replies: unknown[] = [];
      bridge.onMessage.addListener((m) => replies.push(m));
      for (const f of frames) bridge.postMessage(f);
      bridge.postMessage({ kind: 'end' });
      await flush();
      expect(scan).not.toHaveBeenCalled();
      expect(handle.holding()).toBe(false);
      expect(replies).toHaveLength(1);
      expect(replies[0]).toEqual(expect.objectContaining({ kind: 'result', verdict: 'error' }));
      expect((replies[0] as { report: Report }).report.error?.code).toBe('INTERNAL');
    });
  }

  it('frames after the result are ignored: still exactly one scan, one reply', async () => {
    const { bridge, bg } = portPair();
    const { scan } = recordingScan();
    serveFileScan(bg, scan);
    const replies: unknown[] = [];
    bridge.onMessage.addListener((m) => replies.push(m));
    bridge.postMessage({ kind: 'begin', name: 'a.pdf', type: '', size: 3 });
    bridge.postMessage({ kind: 'chunk', offset: 0, b64: bytesToBase64(bytes(3)) });
    bridge.postMessage({ kind: 'end' });
    bridge.postMessage({ kind: 'end' });
    bridge.postMessage({ kind: 'chunk', offset: 3, b64: 'AAAA' });
    await flush();
    expect(scan).toHaveBeenCalledTimes(1);
    expect(replies).toHaveLength(1);
  });
});

describe('size limit: same boundary as the engine', () => {
  it('1 byte over → OVERSIZED, nothing allocated, no scan', async () => {
    const { bridge, bg } = portPair();
    const { scan } = recordingScan();
    const handle = serveFileScan(bg, scan);
    const replies: unknown[] = [];
    bridge.onMessage.addListener((m) => replies.push(m));
    bridge.postMessage({ kind: 'begin', name: 'big.pdf', type: '', size: MAX_FILE_BYTES + 1 });
    await flush();
    expect(handle.holding()).toBe(false);
    expect(scan).not.toHaveBeenCalled();
    expect((replies[0] as { report: Report }).report.error?.code).toBe('OVERSIZED');
  });

  it('exactly the limit is accepted (buffer allocated)', async () => {
    const { bridge, bg } = portPair();
    const handle = serveFileScan(bg, recordingScan().scan);
    bridge.postMessage({ kind: 'begin', name: 'edge.pdf', type: '', size: MAX_FILE_BYTES });
    await flush();
    expect(handle.holding()).toBe(true);
    bridge.disconnect();
    await flush();
    expect(handle.holding()).toBe(false);
  });
});

describe('TransferAssembly + frame guard', () => {
  it('take() hands out the buffer once, then refuses', () => {
    const a = new TransferAssembly(3);
    a.add(0, bytesToBase64(new Uint8Array([1, 2, 3])));
    expect([...a.take()]).toEqual([1, 2, 3]);
    expect(() => a.take()).toThrow();
  });

  it('isTransferFrame rejects junk', () => {
    expect(isTransferFrame(null)).toBe(false);
    expect(isTransferFrame({ kind: 'chunk', offset: 1.5, b64: '' })).toBe(false);
    expect(isTransferFrame({ kind: 'begin', name: 1, type: '', size: 0 })).toBe(false);
    expect(isTransferFrame({ kind: 'nope' })).toBe(false);
    expect(isTransferFrame({ kind: 'end' })).toBe(true);
  });
});

describe('the bridge scan deadline aborts a transfer (pre-merge review)', () => {
  it('abort mid-transfer → rejects, the port closes, the background drops the buffer, no scan', async () => {
    const { bridge, bg } = portPair();
    const { scan } = recordingScan();
    const handle = serveFileScan(bg, scan);
    const abort = new AbortController();
    let n = 0;
    bg.onMessage.addListener((m) => {
      if ((m as { kind?: string }).kind === 'chunk' && ++n === 2) abort.abort();
    });
    const p = sendFileForScan(bridge, new File([bytes(64 * 1024)], 'slow.pdf'), 1024, abort.signal);
    await expect(p).rejects.toThrow('transfer aborted');
    await flush();
    expect(scan).not.toHaveBeenCalled();
    expect(handle.holding()).toBe(false);
  });

  it('abort while the engine is still scanning → rejects at once; the late result is never delivered', async () => {
    const { bridge, bg } = portPair();
    let finishScan!: () => void;
    const scan = vi.fn((f: File) => new Promise<Report>((r) => { finishScan = () => r(fakeReport(f.name, f.size, 'infected')); }));
    serveFileScan(bg, scan);
    const abort = new AbortController();
    const p = sendFileForScan(bridge, new File([bytes(4096)], 'hung.pdf'), 1024, abort.signal);
    await flush();
    expect(scan).toHaveBeenCalledTimes(1); // the transfer finished, the engine is busy
    abort.abort();
    await expect(p).rejects.toThrow('transfer aborted');
    const before = bg.sent.length;
    finishScan();
    await flush();
    // The background's reply hits a closed port: nothing reaches the bridge.
    expect(bg.sent.length).toBe(before);
  });

  it('an already-aborted signal sends nothing', async () => {
    const { bridge, bg } = portPair();
    const { scan } = recordingScan();
    serveFileScan(bg, scan);
    const abort = new AbortController();
    abort.abort();
    await expect(sendFileForScan(bridge, new File([bytes(10)], 'x.pdf'), 1024, abort.signal)).rejects.toThrow('transfer aborted');
    expect(bridge.sent).toHaveLength(0);
    expect(scan).not.toHaveBeenCalled();
  });
});
