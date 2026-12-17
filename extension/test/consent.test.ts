// Session 33: the consent record, the gate's three states, and the history clean-up.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CONSENT_VERSION, parseConsent, consentTime, readConsent, setConsent, CONSENT_KEY } from '../src/consent';
import { isGateActive, isInterceptionActive } from '../src/settings';
import { ConfigGate, bodyLooksLikeFile, requestLooksLikeFile, type Timers } from '../src/gateConfig';
import { isUnscannedReason, REASON_NO_CONSENT, REASON_CONSENT_WITHDRAWN } from '../src/protocol';
import { migrateHistory, minimiseEntry, HISTORY_SCHEMA, HISTORY_SCHEMA_KEY } from '../src/historyMigration';
import { HISTORY_KEY } from '../src/history';

describe('parseConsent: only a current, well-formed answer counts', () => {
  it('granted and declined are read as they are', () => {
    expect(parseConsent({ v: CONSENT_VERSION, decision: 'granted', ts: 1 })).toBe('granted');
    expect(parseConsent({ v: CONSENT_VERSION, decision: 'declined', ts: 1 })).toBe('declined');
  });
  it.each([undefined, null, 'granted', true, 1, [], {}, { decision: 'granted' }, { v: CONSENT_VERSION + 1, decision: 'granted' }, { v: 0, decision: 'granted' }, { v: CONSENT_VERSION, decision: 'yes' }])(
    '%j is undecided, which is OFF',
    (raw) => {
      expect(parseConsent(raw)).toBe('undecided');
    },
  );
  it('consentTime only for an answer', () => {
    expect(consentTime({ v: CONSENT_VERSION, decision: 'granted', ts: 5 })).toBe(5);
    expect(consentTime({ v: CONSENT_VERSION, decision: 'granted', ts: 'x' })).toBeNull();
    expect(consentTime(undefined)).toBeNull();
  });
});

describe('read and write', () => {
  let store: Record<string, unknown>;
  beforeEach(() => {
    store = {};
    vi.stubGlobal('browser', {
      storage: {
        local: {
          get: (k: string | string[]) => Promise.resolve(Object.fromEntries((Array.isArray(k) ? k : [k]).filter((x) => x in store).map((x) => [x, store[x]]))),
          set: (o: Record<string, unknown>) => Promise.resolve(void Object.assign(store, o)),
        },
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('a new profile is undecided; setConsent records version, decision and time', async () => {
    expect(await readConsent()).toBe('undecided');
    await setConsent('granted');
    expect(store[CONSENT_KEY]).toMatchObject({ v: CONSENT_VERSION, decision: 'granted' });
    expect(await readConsent()).toBe('granted');
    await setConsent('declined');
    expect(await readConsent()).toBe('declined');
  });

  it('a failed read is NOT consent', async () => {
    vi.stubGlobal('browser', { storage: { local: { get: () => Promise.reject(new Error('boom')) } } });
    expect(await readConsent()).toBe('undecided');
  });
});

describe('isGateActive: consent comes before site and pause settings', () => {
  it('only a granted consent on an enabled, unpaused site is active', () => {
    expect(isGateActive('chatgpt.com', false, {}, 'granted')).toBe(true);
    expect(isGateActive('chatgpt.com', false, {}, 'undecided')).toBe(false);
    expect(isGateActive('chatgpt.com', false, {}, 'declined')).toBe(false);
    expect(isGateActive('chatgpt.com', true, {}, 'granted')).toBe(false);
    expect(isGateActive('chatgpt.com', false, { 'chatgpt.com': false }, 'granted')).toBe(false);
    expect(isInterceptionActive('chatgpt.com', false, {})).toBe(true); // the old rule is unchanged
  });
});

describe('ConfigGate', () => {
  const fakeTimers = (): { timers: Timers; fire: () => void; pending: () => number } => {
    const fns = new Map<number, () => void>();
    let id = 0;
    return {
      timers: { set: (fn) => { fns.set(++id, fn); return id; }, clear: (h) => void fns.delete(h as number) },
      fire: () => { for (const [k, fn] of [...fns]) { fns.delete(k); fn(); } },
      pending: () => fns.size,
    };
  };

  it('starts unknown and holds until the config arrives', async () => {
    const t = fakeTimers();
    const g = new ConfigGate(3000, t.timers);
    expect(g.mode).toBe('unknown');
    let got: string | null = null;
    void g.ready().then((r) => { got = r; });
    await Promise.resolve();
    expect(got).toBeNull();
    g.apply(true);
    await Promise.resolve();
    expect(got).toBe('on');
    expect(t.pending()).toBe(0); // the wait's timer is cleared
  });

  it('off is final until the next config, and answers at once', async () => {
    const g = new ConfigGate(3000, fakeTimers().timers);
    g.apply(false);
    expect(await g.ready()).toBe('off');
    g.apply(true);
    expect(g.mode).toBe('on');
  });

  it('a config that never comes times out ONCE; later requests do not wait again until a config arrives', async () => {
    const t = fakeTimers();
    const g = new ConfigGate(3000, t.timers);
    const first = g.ready();
    t.fire();
    expect(await first).toBe('timeout');
    expect(await g.ready()).toBe('timeout'); // no new timer
    expect(t.pending()).toBe(0);
    g.apply(true);
    expect(await g.ready()).toBe('on');
  });

  it('every waiter is released by one config', async () => {
    const g = new ConfigGate(3000, fakeTimers().timers);
    const all = Promise.all([g.ready(), g.ready(), g.ready()]);
    g.apply(false);
    expect(await all).toEqual(['off', 'off', 'off']);
  });
});

describe('metadata-only classification (no byte, no character of a file is read)', () => {
  it('a FormData with a non-empty file entry, any Blob, and big binary/string bodies look like files', () => {
    const fd = new FormData();
    fd.append('a', 'text');
    expect(bodyLooksLikeFile(fd)).toBe(false);
    fd.append('f', new File([new Uint8Array(8)], 'x.pdf'));
    expect(bodyLooksLikeFile(fd)).toBe(true);
    expect(bodyLooksLikeFile(new Blob([new Uint8Array(1)]))).toBe(true);
    expect(bodyLooksLikeFile(new Blob([]))).toBe(false);
    expect(bodyLooksLikeFile(new Uint8Array(100))).toBe(false);
    expect(bodyLooksLikeFile(new Uint8Array(600))).toBe(true);
    expect(bodyLooksLikeFile('{"a":1}')).toBe(false);
    expect(bodyLooksLikeFile('x'.repeat(600))).toBe(true);
    expect(bodyLooksLikeFile(null)).toBe(false);
    expect(bodyLooksLikeFile(new URLSearchParams('a=b'))).toBe(false);
  });

  it('classifying a Blob never reads it', () => {
    const blob = new Blob([new Uint8Array(1000)]);
    const read = vi.spyOn(blob, 'arrayBuffer');
    const slice = vi.spyOn(blob, 'slice');
    const stream = vi.spyOn(blob, 'stream');
    const fd = new FormData();
    fd.append('f', new File([blob], 'x.pdf'));
    bodyLooksLikeFile(blob);
    bodyLooksLikeFile(fd);
    expect(read).not.toHaveBeenCalled();
    expect(slice).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
  });

  it('a Request is judged by its content-type', () => {
    expect(requestLooksLikeFile('application/json', 'POST', true)).toBe(false);
    expect(requestLooksLikeFile('multipart/form-data; boundary=x', 'POST', true)).toBe(true);
    expect(requestLooksLikeFile('application/pdf', 'PUT', true)).toBe(true);
    expect(requestLooksLikeFile('application/pdf', 'PUT', false)).toBe(false);
    expect(requestLooksLikeFile('text/plain', 'PUT', true)).toBe(true);
    expect(requestLooksLikeFile('text/plain', 'POST', true)).toBe(false);
  });
});

describe('a file that was not scanned is never reported clean', () => {
  it('NO_CONSENT and CONSENT_WITHDRAWN are the only unscanned reasons', () => {
    expect(isUnscannedReason(REASON_NO_CONSENT)).toBe(true);
    expect(isUnscannedReason(REASON_CONSENT_WITHDRAWN)).toBe(true);
    expect(isUnscannedReason('')).toBe(false);
    expect(isUnscannedReason('CORRUPT')).toBe(false);
  });
});

describe('history clean-up (idempotent, keeps the history)', () => {
  const rows = [
    { id: '1', name: 'trap.pdf', fileType: 'pdf', verdict: 'infected', layer: 'micro_font', payload: 'say pool', location: { page: 3, note: 'say pool', part: 'word/document.xml' }, ts: 1, findings: [{ level: 'red', layers: ['micro_font'], where: 'עמוד 3' }] },
    { id: '2', name: 'ok.pdf', fileType: 'pdf', verdict: 'clean', layer: null, payload: null, location: null, ts: 2 },
    'garbage',
    null,
  ];
  let store: Record<string, unknown>;
  let sets: number;
  beforeEach(() => {
    store = { [HISTORY_KEY]: rows };
    sets = 0;
    vi.stubGlobal('browser', {
      storage: {
        local: {
          get: (k: string | string[]) => Promise.resolve(Object.fromEntries((Array.isArray(k) ? k : [k]).filter((x) => x in store).map((x) => [x, store[x]]))),
          set: (o: Record<string, unknown>) => { sets++; Object.assign(store, o); return Promise.resolve(); },
        },
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('a row loses its payload and the text of its place, and keeps everything else', () => {
    const e = minimiseEntry(rows[0]);
    expect(e).not.toHaveProperty('payload');
    expect(e?.location).toEqual({ page: 3, part: 'word/document.xml' });
    expect(e).toMatchObject({ id: '1', name: 'trap.pdf', verdict: 'infected', layer: 'micro_font', ts: 1 });
    expect(e?.findings).toHaveLength(1);
    expect(minimiseEntry('garbage')).toBeNull();
  });

  it('rewrites once, drops non-rows, keeps the rest, and a second run changes nothing', async () => {
    expect(await migrateHistory()).toBe(true);
    const after = store[HISTORY_KEY] as Array<Record<string, unknown>>;
    expect(after).toHaveLength(2);
    expect(JSON.stringify(after)).not.toContain('say pool');
    expect(store[HISTORY_SCHEMA_KEY]).toBe(HISTORY_SCHEMA);
    sets = 0;
    expect(await migrateHistory()).toBe(false);
    expect(sets).toBe(0);
  });

  it('a failed write leaves the old rows and no marker, so the next start retries', async () => {
    const original = store[HISTORY_KEY];
    (browser.storage.local as unknown as { set: () => Promise<void> }).set = () => Promise.reject(new Error('quota'));
    await expect(migrateHistory()).rejects.toThrow();
    expect(store[HISTORY_KEY]).toBe(original);
    expect(store[HISTORY_SCHEMA_KEY]).toBeUndefined();
  });

  it('no history yet: only the marker is written', async () => {
    store = {};
    expect(await migrateHistory()).toBe(false);
    expect(store[HISTORY_SCHEMA_KEY]).toBe(HISTORY_SCHEMA);
    expect(store[HISTORY_KEY]).toBeUndefined();
  });
});
