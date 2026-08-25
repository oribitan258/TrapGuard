// Theme preference, persisted to chrome.storage.sync (Phase 6).
//
// CLAUDE.md note: this OVERRIDES the legacy "dark only" mandate. A manual
// light/dark choice is persisted (default dark — the brand identity). The theme
// is applied by toggling the `light` class on a UI root (the popup/options/
// onboarding page roots AND the Shadow-DOM overlay card) — see tailwind.css.
import { useStorageValue } from './useStorageValue';

/** chrome.storage.sync key for the theme preference. */
export const THEME_KEY = 'tg.theme';

/** The theme — dark by default (brand identity), light is the manual opt-in. */
export type Theme = 'light' | 'dark';

const DEFAULT_THEME: Theme = 'dark';

/** Parse a raw stored theme value (anything but 'light' → dark default). */
export function parseTheme(raw: unknown): Theme {
  return raw === 'light' ? 'light' : 'dark';
}

/** Read the persisted theme once (defaults to dark) — used outside React. */
export async function getTheme(): Promise<Theme> {
  const res = await browser.storage.sync.get(THEME_KEY);
  return parseTheme(res[THEME_KEY]);
}

/**
 * React hook for the theme. Persists changes to storage.sync AND stays live:
 * a change made on any surface re-applies here with no reload (Bug-B fix).
 *
 * `ready` is false until the stored preference has been read. Gate the theme
 * CROSSFADE on it (`tg-theme-anim`): the first paint always starts from the dark
 * default, so animating the correction to a stored `light` would flash dark on
 * every page open. Once ready, a real toggle animates.
 */
export function useTheme(): { theme: Theme; setTheme: (t: Theme) => void; ready: boolean } {
  const { value, set, hydrated } = useStorageValue<Theme>('sync', THEME_KEY, DEFAULT_THEME, parseTheme);
  return { theme: value, setTheme: set, ready: hydrated };
}
