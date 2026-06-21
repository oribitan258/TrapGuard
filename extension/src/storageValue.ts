// Live storage subscription primitive (Bug-B fix).
//
// Every user preference (theme, pause, per-site toggles, custom sites) must
// apply IMMEDIATELY across all open surfaces — popup, options, the in-page
// overlay/gate — with no page reload. The recurring bug was hand-rolling a
// `storage.onChanged` listener per hook and forgetting one (the theme hook).
//
// This is the single source of truth: read the value once, then re-emit on
// every live change. `useStorageValue` (React) wraps it; non-React callers can
// use it directly. parse() must tolerate `undefined` (key absent / removed) and
// return the default in that case.

export type StorageArea = 'sync' | 'local';

/**
 * Read `key` from `area` once (emitting the parsed value), then call `onValue`
 * again on every subsequent change to that key. Returns an unsubscribe fn.
 */
export function watchStorageValue<T>(
  area: StorageArea,
  key: string,
  parse: (raw: unknown) => T,
  onValue: (value: T) => void,
): () => void {
  let active = true;
  void browser.storage[area].get(key).then((res) => {
    if (active) onValue(parse(res[key]));
  });
  const listener = (
    changes: Record<string, { newValue?: unknown }>,
    changedArea: string,
  ): void => {
    if (changedArea === area && changes[key]) onValue(parse(changes[key].newValue));
  };
  browser.storage.onChanged.addListener(listener);
  return () => {
    active = false;
    browser.storage.onChanged.removeListener(listener);
  };
}
