// Background service worker. Re-applies dynamic content-script registrations
// for opt-in AI sites after an install/update/startup (dynamic registrations
// are cleared on update).
//
// The onboarding guide is never auto-triggered from here or anywhere else —
// it only opens when the user clicks "הצג מדריך מחדש" in settings
// (entrypoints/options/App.tsx), inline on that page.
// The ONE thing opened here is the settings page, once, when the extension is installed or updated and the user has
// not decided on the consent yet (src/consent.ts): that page shows the consent screen. Until then TrapGuard reads
// no file; the toolbar badge "!" says so.
import { RECOMMENDED_SITES, type SupportedSite } from '../src/sites';
import { CUSTOM_SITES_KEY } from '../src/sites';
import { ensureRegistered, isSitePermitted } from '../src/registration';
import { REMOTE_SCAN_PORT, serveFileScan, type PortLike } from '../src/remoteTransfer';
import { scan } from '../src/engine/scan';
import { CONSENT_KEY, parseConsent, readConsent } from '../src/consent';
import { OPEN_OPTIONS_MESSAGE } from '../src/protocol';
import { migrateHistory } from '../src/historyMigration';

/** Strip stored hidden text from old history rows; a failure is retried at the next start. */
function migrateHistoryQuietly(): void {
  void migrateHistory().catch((err) => console.warn('[TrapGuard] history migration failed', err));
}

const BADGE_TEXT = '!';
const BADGE_COLOR = '#d97706';

/** Toolbar badge: "!" while no consent was granted (undecided or declined), nothing otherwise. */
async function syncBadge(state?: 'undecided' | 'granted' | 'declined'): Promise<void> {
  const consent = state ?? (await readConsent());
  try {
    await browser.action.setBadgeText({ text: consent === 'granted' ? '' : BADGE_TEXT });
    if (consent !== 'granted') await browser.action.setBadgeBackgroundColor({ color: BADGE_COLOR });
  } catch {
    // The badge is a hint only; never let it break the worker.
  }
}

/** Install or update with no decision yet: open the settings page (the consent screen) once. */
async function askForConsentOnce(): Promise<void> {
  if ((await readConsent()) !== 'undecided') return;
  try {
    await browser.runtime.openOptionsPage();
  } catch {
    // The badge still tells the user.
  }
}

async function reapplyRegistrations(): Promise<void> {
  const res = await browser.storage.sync.get(CUSTOM_SITES_KEY);
  const custom = (res[CUSTOM_SITES_KEY] as SupportedSite[] | undefined) ?? [];
  const candidates = [...RECOMMENDED_SITES, ...custom];
  for (const site of candidates) {
    // Only (re)register sites the user actually granted permission for.
    if (await isSitePermitted(site.host)) {
      await ensureRegistered(site.host).catch((err) =>
        console.warn('[TrapGuard] re-register failed for', site.host, err),
      );
    }
  }
}

/**
 * Background-side scan, used ONLY when the host page's CSP forbids the bridge's
 * blob: engine Worker. Same `scan()` engine, running in the extension realm
 * where no page CSP applies, and still off the page's main thread. The file
 * arrives in chunks over a Port (src/remoteTransfer.ts) and is scanned once,
 * whole; a transfer that breaks off is dropped, never scanned.
 */
function handleRemoteScanPort(port: PortLike & { name: string }): void {
  if (port.name !== REMOTE_SCAN_PORT) return;
  serveFileScan(port, (file, onFound) => scan(file, undefined, onFound));
}

export default defineBackground(() => {
  browser.runtime.onConnect.addListener(handleRemoteScanPort);

  // Every start of this worker, whatever woke it: the badge shows the consent state (it is not kept across restarts)
  // and old history rows lose their text. Both are idempotent, and neither depends on onInstalled/onStartup having
  // been delivered (a profile that is updated or restarted in place does not always get them).
  void syncBadge();
  migrateHistoryQuietly();

  browser.runtime.onInstalled.addListener((details) => {
    void reapplyRegistrations();
    void syncBadge();
    migrateHistoryQuietly();
    if (details.reason === 'install' || details.reason === 'update') void askForConsentOnce();
  });

  browser.runtime.onStartup.addListener(() => {
    void reapplyRegistrations();
    void syncBadge();
    migrateHistoryQuietly();
  });

  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[CONSENT_KEY]) void syncBadge(parseConsent(changes[CONSENT_KEY].newValue));
  });

  // A page notice's "להסכמה" button (the content script cannot open the settings page itself).
  browser.runtime.onMessage.addListener((message: unknown, sender) => {
    if (sender.id !== browser.runtime.id) return;
    if (typeof message === 'object' && message !== null && (message as { type?: unknown }).type === OPEN_OPTIONS_MESSAGE) {
      void browser.runtime.openOptionsPage();
    }
  });
});
