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
): { value: T; set: (v: T) => void } {
  const [value, setValue] = useState<T>(initial);
  // Keep parse current without resubscribing (callers often pass a fresh fn).
  const parseRef = useRef(parse);
  parseRef.current = parse;

  useEffect(
    () => watchStorageValue(area, key, (raw) => parseRef.current(raw), setValue),
    [area, key],
  );

  const set = (v: T): void => {
    setValue(v);
    void browser.storage[area].set({ [key]: v });
  };

  return { value, set };
}
