// React hook over watchStorageValue — a storage-backed value that stays live
// across every open surface (Bug-B fix). Writing via `set` updates local state
// optimistically AND persists; the onChanged subscription keeps every other
// mounted instance (and surface) in sync with no reload.
import { useEffect, useRef, useState } from 'react';
import { watchStorageValue, type StorageArea } from './storageValue';

export function useStorageValue<T>(
  area: StorageArea,
  key: string,
  initial: T,
  parse: (raw: unknown) => T,
): { value: T; set: (v: T) => void; hydrated: boolean } {
  // `hydrated` flips once the FIRST storage read lands. Until then `value` is
  // just the default, so the very first render can differ from the stored
  // preference. Surfaces that animate a preference change (the theme crossfade)
  // must not animate that initial correction — it isn't a user action, and
  // animating it shows a visible dark→light flash on every page open.
  const [state, setState] = useState<{ value: T; hydrated: boolean }>({
    value: initial,
    hydrated: false,
  });
  // Keep parse current without resubscribing (callers often pass a fresh fn).
  const parseRef = useRef(parse);
  parseRef.current = parse;

  useEffect(
    () =>
      watchStorageValue(
        area,
        key,
        (raw) => parseRef.current(raw),
        (v) => setState({ value: v, hydrated: true }),
      ),
    [area, key],
  );

  const set = (v: T): void => {
    setState({ value: v, hydrated: true });
    void browser.storage[area].set({ [key]: v });
  };

  return { value: state.value, set, hydrated: state.hydrated };
}
