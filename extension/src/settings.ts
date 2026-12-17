// Persisted user settings.
//
// Storage areas (deliberate):
//  • chrome.storage.sync  — preferences safe to replicate across devices:
//      site enable map (SITES_ENABLED_KEY), custom-site list (CUSTOM_SITES_KEY),
//      theme (see theme.ts), onboarding-seen flag.
//  • chrome.storage.local — per-device / privacy-sensitive state:
//      the global pause flag (PAUSE_KEY) and the scan history (see history.ts).
//      History holds file names, so it MUST NOT sync across devices.
import { useStorageValue } from './useStorageValue';
import { CUSTOM_SITES_KEY, type SupportedSite } from './sites';
import { CONSENT_KEY, parseConsent, type ConsentState } from './consent';

/** chrome.storage.sync key for the per-host enable map (host → enabled). */
export const SITES_ENABLED_KEY = 'tg.sites.enabled';

/** chrome.storage.local key for the global pause flag (per-device, not synced). */
export const PAUSE_KEY = 'tg.paused';

/**
 * chrome.storage.local key for the per-host "protection verified" map (host → ts).
 * A host is recorded here the first time the gate actually intercepts a file on
 * it — honest proof that interception is wired for this site. Metadata only (host
 * + timestamp); NO file content. Per-device, so it is not synced.
 */
export const VERIFIED_SITES_KEY = 'tg.sites.verified';

export type VerifiedSitesMap = Record<string, number>;

export type SiteEnabledMap = Record<string, boolean>;

/** Parse a raw stored site-enable map (non-object → empty). */
function parseSiteMap(raw: unknown): SiteEnabledMap {
  return raw && typeof raw === 'object' ? (raw as SiteEnabledMap) : {};
}

/**
 * Controlled enable map for the supported sites, persisted to chrome.storage.sync.
 * Unknown/absent hosts default to enabled (true) — protection is on by default.
 * Stays live across surfaces: a toggle elsewhere reflects here with no reload.
 */
export function useSiteToggles(hosts: string[]): {
  enabled: SiteEnabledMap;
  toggle: (host: string) => void;
} {
  const { value: stored, set } = useStorageValue<SiteEnabledMap>(
    'sync',
    SITES_ENABLED_KEY,
    {},
    parseSiteMap,
  );
  // Merge defaults (every known host ON) under the stored overrides.
  const enabled: SiteEnabledMap = { ...Object.fromEntries(hosts.map((h) => [h, true])), ...stored };

  const toggle = (host: string): void => {
    set({ ...stored, [host]: !(enabled[host] ?? true) });
  };

  return { enabled, toggle };
}

/** Set a single host's enabled flag (used outside React, e.g. when (un)registering). */
export async function setSiteEnabled(host: string, value: boolean): Promise<void> {
  const res = await browser.storage.sync.get(SITES_ENABLED_KEY);
  const map = { ...(res[SITES_ENABLED_KEY] as SiteEnabledMap | undefined) };
  map[host] = value;
  await browser.storage.sync.set({ [SITES_ENABLED_KEY]: map });
}

// ── Custom (user-added) sites ─────────────────────────────────────────────────

/** Parse a raw stored custom-sites value (non-array → empty). */
function parseCustomSites(raw: unknown): SupportedSite[] {
  return Array.isArray(raw) ? (raw as SupportedSite[]) : [];
}

/**
 * Controlled list of user-added custom sites, persisted to chrome.storage.sync.
 * Stays live across surfaces (add/remove elsewhere reflects here with no reload).
 */
export function useCustomSites(): {
  sites: SupportedSite[];
  add: (host: string, label: string) => void;
  remove: (host: string) => void;
} {
  const { value: sites, set } = useStorageValue<SupportedSite[]>(
    'sync',
    CUSTOM_SITES_KEY,
    [],
    parseCustomSites,
  );

  const add = (host: string, label: string): void => {
    if (sites.some((s) => s.host === host)) return;
    set([...sites, { host, label, builtin: false }]);
  };

  const remove = (host: string): void => {
    set(sites.filter((s) => s.host !== host));
  };

  return { sites, add, remove };
}

// ── Global pause ──────────────────────────────────────────────────────────────

/**
 * Controlled global pause flag, persisted to chrome.storage.local (per-device).
 * Stays live: pausing in the popup reflects everywhere with no reload.
 */
export function usePause(): { paused: boolean; setPaused: (v: boolean) => void } {
  const { value, set } = useStorageValue<boolean>(
    'local',
    PAUSE_KEY,
    false,
    (raw) => raw === true,
  );
  return { paused: value, setPaused: set };
}

// ── Active computation (shared by the bridge's gate-config) ────────────────────

/** Read the raw enable map + pause flag, no React. */
export async function readGateState(): Promise<{
  paused: boolean;
  enabled: SiteEnabledMap;
  consent: ConsentState;
}> {
  const [localRes, syncRes] = await Promise.all([
    browser.storage.local.get([PAUSE_KEY, CONSENT_KEY]),
    browser.storage.sync.get(SITES_ENABLED_KEY),
  ]);
  return {
    paused: localRes[PAUSE_KEY] === true,
    enabled: (syncRes[SITES_ENABLED_KEY] as SiteEnabledMap | undefined) ?? {},
    consent: parseConsent(localRes[CONSENT_KEY]),
  };
}

/** Is interception active for `host`? Off while paused or when the host is disabled. */
export function isInterceptionActive(
  host: string,
  paused: boolean,
  enabled: SiteEnabledMap,
): boolean {
  if (paused) return false;
  return enabled[host] ?? true; // unknown host → on by default
}

/**
 * Is the gate allowed to read and scan files on `host`? Consent comes first: without a current 'granted' nothing is
 * read, whatever the site and pause settings say (undecided and declined are both OFF).
 */
export function isGateActive(
  host: string,
  paused: boolean,
  enabled: SiteEnabledMap,
  consent: ConsentState,
): boolean {
  return consent === 'granted' && isInterceptionActive(host, paused, enabled);
}

// ── Verified sites (the gate actually intercepted a file here) ─────────────────

/** Parse a raw stored verified-sites map (non-object → empty). */
function parseVerifiedSites(raw: unknown): VerifiedSitesMap {
  return raw && typeof raw === 'object' ? (raw as VerifiedSitesMap) : {};
}

/** Record `host` as verified (first interception). Idempotent — no-op if present. */
export async function recordVerifiedSite(host: string): Promise<void> {
  const res = await browser.storage.local.get(VERIFIED_SITES_KEY);
  const map = parseVerifiedSites(res[VERIFIED_SITES_KEY]);
  if (map[host]) return;
  map[host] = Date.now();
  await browser.storage.local.set({ [VERIFIED_SITES_KEY]: { ...map } });
}

/** Live map of hosts whose protection has been verified (for the options badge). */
export function useVerifiedSites(): VerifiedSitesMap {
  const { value } = useStorageValue<VerifiedSitesMap>(
    'local',
    VERIFIED_SITES_KEY,
    {},
    parseVerifiedSites,
  );
  return value;
}
