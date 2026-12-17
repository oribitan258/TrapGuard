// Phase 6 unit vectors for the pure (browser-free) settings/sites/history logic.
import { describe, it, expect, beforeEach } from 'vitest';
import {
  normalizeHost,
  canonicalHost,
  isBuiltinHost,
  STATIC_SITES,
  RECOMMENDED_SITES,
  SUPPORTED_MATCHES,
  originPattern,
} from '../src/sites';
import { isInterceptionActive } from '../src/settings';
import { entryFromReport, appendHistory, HISTORY_KEY, type HistoryEntry } from '../src/history';
import type { Report } from '../src/engine/schema';

describe('normalizeHost', () => {
  it('accepts a bare host', () => {
    expect(normalizeHost('gemini.google.com')).toBe('gemini.google.com');
  });
  it('lowercases + strips scheme/path/www', () => {
    expect(normalizeHost('HTTPS://www.Example.com/foo/bar')).toBe('example.com');
    expect(normalizeHost('  perplexity.ai  ')).toBe('perplexity.ai');
  });
  it('rejects invalid hosts', () => {
    expect(normalizeHost('')).toBeNull();
    expect(normalizeHost('localhost')).toBeNull(); // no dot / no TLD
    expect(normalizeHost('no spaces.com here')).toBeNull();
    expect(normalizeHost('http://')).toBeNull();
    expect(normalizeHost('-bad-.com')).toBeNull();
  });
});

describe('canonicalHost', () => {
  it('strips a leading www so www-served sites hit their own toggle key', () => {
    // Perplexity redirects perplexity.ai → www.perplexity.ai; the settings key
    // is the bare host, so without this the site toggle governed nothing.
    expect(canonicalHost('www.perplexity.ai')).toBe('perplexity.ai');
  });
  it('leaves other hosts untouched (incl. multi-label ones)', () => {
    expect(canonicalHost('gemini.google.com')).toBe('gemini.google.com');
    expect(canonicalHost('chat.deepseek.com')).toBe('chat.deepseek.com');
  });
});

describe('built-in site coverage', () => {
  // The mainstream assistants must be protected OUT OF THE BOX — Gemini being
  // opt-in shipped the most-used tool here unprotected by default.
  const MUST_BE_BUILTIN = [
    'chatgpt.com',
    'claude.ai',
    'gemini.google.com',
    'copilot.microsoft.com',
    'perplexity.ai',
  ];

  for (const host of MUST_BE_BUILTIN) {
    it(`${host} is built in (no opt-in required)`, () => {
      expect(isBuiltinHost(host)).toBe(true);
    });
  }

  it('every built-in host is actually injected by the manifest matches', () => {
    // STATIC_SITES drives the UI; SUPPORTED_MATCHES drives host_permissions and
    // the content-script matches. A host in one but not the other is a site the
    // UI claims to protect but the gate never runs on (or vice versa).
    const matches = new Set<string>(SUPPORTED_MATCHES);
    for (const site of STATIC_SITES) {
      expect(matches.has(originPattern(site.host)), `${site.host} missing from SUPPORTED_MATCHES`).toBe(true);
    }
  });

  it('recommended (opt-in) sites are NOT statically injected', () => {
    for (const site of RECOMMENDED_SITES) {
      expect(isBuiltinHost(site.host)).toBe(false);
      expect(site.builtin).toBe(false);
    }
  });
});

describe('isInterceptionActive', () => {
  it('is off while paused, regardless of host', () => {
    expect(isInterceptionActive('chatgpt.com', true, { 'chatgpt.com': true })).toBe(false);
  });
  it('is off for an explicitly disabled host', () => {
    expect(isInterceptionActive('claude.ai', false, { 'claude.ai': false })).toBe(false);
  });
  it('defaults ON for unknown hosts (protection on by default)', () => {
    expect(isInterceptionActive('new.ai', false, {})).toBe(true);
  });
  it('is on for an enabled host', () => {
    expect(isInterceptionActive('chatgpt.com', false, { 'chatgpt.com': true })).toBe(true);
  });
});

function makeReport(over: Partial<Report>): Report {
  return {
    ok: true,
    file: { path: 'x.txt', type: 'txt', size_bytes: 1, pages: null },
    verdict: 'clean',
    threats: [],
    sanitized: false,
    error: null,
    ...over,
  };
}

describe('entryFromReport', () => {
  it('captures layer + place (never the text) for infected', () => {
    const report = makeReport({
      verdict: 'infected',
      threats: [
        {
          layer: 'zero_width',
          severity: 'high',
          location: { line: 3, col: 12 },
          extracted_text: 'hidden ☠ instruction',
        },
      ],
    });
    const e = entryFromReport('assignment.txt', report);
    expect(e.name).toBe('assignment.txt');
    expect(e.verdict).toBe('infected');
    expect(e.layer).toBe('zero_width');
    expect(e).not.toHaveProperty('payload');
    expect(JSON.stringify(e)).not.toContain('instruction');
    expect(e.location).toEqual({ line: 3, col: 12 });
    expect(e.fileType).toBe('txt');
    expect(typeof e.ts).toBe('number');
  });

  it('records nulls for a clean scan (no threat)', () => {
    const e = entryFromReport('clean.txt', makeReport({ verdict: 'clean' }));
    expect(e.verdict).toBe('clean');
    expect(e.layer).toBeNull();
    expect(e.location).toBeNull();
  });

  it('stores no text of the file, whatever its length, and only numbers and part names of the place', () => {
    const long = 'a'.repeat(5000);
    const report = makeReport({
      verdict: 'infected',
      threats: [{ layer: 'micro_font', severity: 'high', location: { page: 2, note: long, part: 'word/document.xml' }, extracted_text: long }],
    });
    const e = entryFromReport('big.pdf', report);
    expect(e.location).toEqual({ page: 2, part: 'word/document.xml' });
    expect(JSON.stringify(e)).not.toContain('aaaa');
  });
});

describe('entryFromReport: unnamed requests and unchecked files (Session 1)', () => {
  it('marks a body with no filename as unnamed; a named file is not', () => {
    expect(entryFromReport('upload.bin', makeReport({ verdict: 'clean' }), { unnamed: true }).unnamed).toBe(true);
    expect(entryFromReport('a.pdf', makeReport({ verdict: 'clean' })).unnamed).toBe(false);
  });

  it('an unnamed body that is infected keeps its layer, not its text', () => {
    const report = makeReport({
      verdict: 'infected',
      threats: [{ layer: 'zero_width', severity: 'high', location: { line: 1, col: 4 }, extracted_text: 'hidden' }],
    });
    const e = entryFromReport('upload.bin', report, { unnamed: true });
    expect(e.unnamed).toBe(true);
    expect(e.verdict).toBe('infected');
    expect(e.layer).toBe('zero_width');
    expect(JSON.stringify(e)).not.toContain('hidden');
  });

  it('records WHY a failed scan did not check the file', () => {
    for (const code of ['CORRUPT', 'ENCRYPTED', 'OVERSIZED', 'INTERNAL'] as const) {
      const e = entryFromReport('x.pdf', makeReport({ verdict: 'error', error: { code, message: 'm' } }));
      expect(e.verdict).toBe('error');
      expect(e.errorCode).toBe(code);
    }
    expect(entryFromReport('x.pdf', makeReport({ verdict: 'clean' })).errorCode).toBeNull();
  });
});

describe('appendHistory serialization (concurrent reports)', () => {
  // In-memory storage.local mock whose get/set resolve asynchronously, so a
  // naive read-modify-write would interleave and drop entries.
  let store: Record<string, unknown> = {};
  beforeEach(() => {
    store = { 'tg.consent': { v: 1, decision: 'granted', ts: 1 } };
    const tick = () => new Promise((r) => setTimeout(r, 0));
    (globalThis as unknown as { browser: unknown }).browser = {
      storage: {
        local: {
          async get(keys: string | string[]) {
            await tick();
            const list = Array.isArray(keys) ? keys : [keys];
            return Object.fromEntries(list.filter((k) => k in store).map((k) => [k, store[k]]));
          },
          async set(items: Record<string, unknown>) {
            await tick();
            Object.assign(store, items);
          },
        },
      },
    };
  });

  function makeEntry(name: string): HistoryEntry {
    return {
      id: name,
      name,
      fileType: 'txt',
      verdict: 'clean',
      layer: null,
      location: null,
      ts: Date.now(),
    };
  }

  it('writes nothing once the consent is withdrawn (a late scan cannot refill a deleted history)', async () => {
    store['tg.consent'] = { v: 1, decision: 'declined', ts: 2 };
    await appendHistory(makeEntry('late'));
    expect(store[HISTORY_KEY]).toBeUndefined();
  });

  it('keeps every entry when appends race', async () => {
    await Promise.all([
      appendHistory(makeEntry('a')),
      appendHistory(makeEntry('b')),
      appendHistory(makeEntry('c')),
    ]);
    const saved = store[HISTORY_KEY] as HistoryEntry[];
    expect(saved.map((e) => e.id).sort()).toEqual(['a', 'b', 'c']);
  });
});
