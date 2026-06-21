// Bug-B regression: every preference must apply LIVE (no reload). watchStorageValue
// is the single primitive all the settings hooks (theme/pause/sites/custom) use,
// so proving it reads once + re-emits on change + unsubscribes covers the class.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { watchStorageValue } from '../src/storageValue';
import { parseTheme } from '../src/theme';

type Listener = (changes: Record<string, { newValue?: unknown }>, area: string) => void;

let store: { sync: Record<string, unknown>; local: Record<string, unknown> };
let listeners: Listener[];

beforeEach(() => {
  store = { sync: {}, local: {} };
  listeners = [];
  const mkArea = (area: 'sync' | 'local') => ({
    async get(key: string) {
      return key in store[area] ? { [key]: store[area][key] } : {};
    },
    async set(items: Record<string, unknown>) {
      Object.assign(store[area], items);
    },
  });
  (globalThis as unknown as { browser: unknown }).browser = {
    storage: {
      sync: mkArea('sync'),
      local: mkArea('local'),
      onChanged: {
        addListener: (l: Listener) => listeners.push(l),
        removeListener: (l: Listener) => {
          listeners = listeners.filter((x) => x !== l);
        },
      },
    },
  };
});

/** Simulate the browser firing a storage change (as the popup writing would). */
function fireChange(area: 'sync' | 'local', key: string, newValue: unknown): void {
  store[area][key] = newValue;
  for (const l of listeners) l({ [key]: { newValue } }, area);
}

describe('watchStorageValue (live settings)', () => {
  it('emits the parsed initial value (default when absent)', async () => {
    const cb = vi.fn();
    watchStorageValue('sync', 'tg.theme', parseTheme, cb);
    await Promise.resolve();
    await Promise.resolve();
    expect(cb).toHaveBeenLastCalledWith('dark'); // absent → default
  });

  it('re-emits when the key changes live (no reload)', async () => {
    const cb = vi.fn();
    watchStorageValue('sync', 'tg.theme', parseTheme, cb);
    await Promise.resolve();
    fireChange('sync', 'tg.theme', 'light');
    expect(cb).toHaveBeenLastCalledWith('light');
    fireChange('sync', 'tg.theme', 'dark');
    expect(cb).toHaveBeenLastCalledWith('dark');
  });

  it('ignores changes to other keys or the other storage area', async () => {
    const cb = vi.fn();
    watchStorageValue('local', 'tg.paused', (raw) => raw === true, cb);
    await Promise.resolve();
    cb.mockClear();
    fireChange('sync', 'tg.paused', true); // wrong area
    fireChange('local', 'tg.other', true); // wrong key
    expect(cb).not.toHaveBeenCalled();
    fireChange('local', 'tg.paused', true); // right area + key
    expect(cb).toHaveBeenLastCalledWith(true);
  });

  it('stops listening after unsubscribe', async () => {
    const cb = vi.fn();
    const off = watchStorageValue('sync', 'tg.theme', parseTheme, cb);
    await Promise.resolve();
    off();
    expect(listeners).toHaveLength(0);
    cb.mockClear();
    fireChange('sync', 'tg.theme', 'light');
    expect(cb).not.toHaveBeenCalled();
  });
});
