// Bug-A (generalized): the gate must intercept document uploads on ANY transport,
// not just FormData/PUT. These cover the pure helpers the generic path relies on:
//   • isDocumentBytes — gates the hot path to PDF/OOXML only (skip images/RPC).
//   • isReachable     — pre-add validation that a custom site is real.
//   • recordVerifiedSite — the per-site "protection verified" record.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { isDocumentBytes } from '../src/sniff';
import { isReachable } from '../src/registration';
import { recordVerifiedSite, VERIFIED_SITES_KEY, type VerifiedSitesMap } from '../src/settings';

describe('isDocumentBytes', () => {
  const u8 = (...b: number[]) => new Uint8Array(b);
  it('accepts PDF magic', () => {
    expect(isDocumentBytes(u8(0x25, 0x50, 0x44, 0x46, 0x2d))).toBe(true); // %PDF-
  });
  it('accepts OOXML/zip magic', () => {
    expect(isDocumentBytes(u8(0x50, 0x4b, 0x03, 0x04, 0x14))).toBe(true); // PK\x03\x04
  });
  it('rejects images and other binaries (skipped on the hot path)', () => {
    expect(isDocumentBytes(u8(0x89, 0x50, 0x4e, 0x47))).toBe(false); // PNG
    expect(isDocumentBytes(u8(0xff, 0xd8, 0xff, 0xe0))).toBe(false); // JPEG
    expect(isDocumentBytes(u8(0x00, 0x01, 0x02, 0x03))).toBe(false);
  });
  it('rejects byte runs shorter than the magic', () => {
    expect(isDocumentBytes(u8(0x25, 0x50))).toBe(false);
  });
});

describe('isReachable', () => {
  it('true when the probe resolves', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(null)) as typeof fetch;
    expect(await isReachable('gemini.google.com')).toBe(true);
  });
  it('false when the probe rejects (dead domain / typo)', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('failed')) as typeof fetch;
    expect(await isReachable('nope.invalid')).toBe(false);
  });
  it('false on timeout (abort)', async () => {
    // A fetch that only settles when its AbortSignal fires.
    globalThis.fetch = ((_url: string, opts: { signal: AbortSignal }) =>
      new Promise((_res, rej) => {
        opts.signal.addEventListener('abort', () =>
          rej(new DOMException('aborted', 'AbortError')),
        );
      })) as unknown as typeof fetch;
    expect(await isReachable('slow.example', 20)).toBe(false);
  });
});

describe('recordVerifiedSite', () => {
  let store: Record<string, unknown>;
  beforeEach(() => {
    store = {};
    (globalThis as unknown as { browser: unknown }).browser = {
      storage: {
        local: {
          async get(key: string) {
            return key in store ? { [key]: store[key] } : {};
          },
          async set(items: Record<string, unknown>) {
            Object.assign(store, items);
          },
        },
      },
    };
  });

  it('records a host with a timestamp', async () => {
    await recordVerifiedSite('gemini.google.com');
    const map = store[VERIFIED_SITES_KEY] as VerifiedSitesMap;
    expect(typeof map['gemini.google.com']).toBe('number');
  });

  it('is idempotent — keeps the first timestamp', async () => {
    await recordVerifiedSite('claude.ai');
    const first = (store[VERIFIED_SITES_KEY] as VerifiedSitesMap)['claude.ai'];
    await new Promise((r) => setTimeout(r, 2));
    await recordVerifiedSite('claude.ai');
    expect((store[VERIFIED_SITES_KEY] as VerifiedSitesMap)['claude.ai']).toBe(first);
  });
});
