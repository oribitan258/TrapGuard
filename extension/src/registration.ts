// Dynamic content-script registration for opt-in AI sites (Phase 6).
//
// Static sites (ChatGPT/Claude) ship in the manifest. Recommended + custom sites
// are injected at runtime: the user grants the per-host permission (requires a
// user gesture → an options-page button) and we register the SAME gate + bridge
// content scripts for that host via chrome.scripting. Registrations persist across
// sessions; the background re-applies them on install/update/startup as a safety net.
//
// Registering a content script only affects FUTURE page loads, so we ALSO inject
// the gate + bridge into already-open tabs of the host (injectIntoOpenTabs) — the
// site then protects immediately, with no reload (Bug-B fix). The gate and bridge
// each guard against double-install, so a re-injection is harmless.
import { originPattern } from './sites';

// Built content-script paths (WXT output names — see .output/chrome-mv3).
const GATE_JS = 'content-scripts/gate.js';
const BRIDGE_JS = 'content-scripts/bridge.js';

function scriptIds(host: string): { gate: string; bridge: string } {
  const safe = host.replace(/[^a-z0-9.]/gi, '_');
  return { gate: `tg-gate-${safe}`, bridge: `tg-bridge-${safe}` };
}

/** Has the user granted the host permission for this site? */
export async function isSitePermitted(host: string): Promise<boolean> {
  return browser.permissions.contains({ origins: [originPattern(host)] });
}

/**
 * Best-effort reachability probe used before adding a custom site, so a typo or a
 * dead domain is rejected up front. A `no-cors` request returns an opaque response
 * we can't read — but resolve-vs-reject still tells us the host is real and
 * serving HTTPS. Times out after `timeoutMs`. Never throws (returns false).
 */
export async function isReachable(host: string, timeoutMs = 5000): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    await fetch(`https://${host}/`, { mode: 'no-cors', signal: ctrl.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Register the gate + bridge for a host (idempotent). Permission must already be held. */
export async function ensureRegistered(host: string): Promise<void> {
  const ids = scriptIds(host);
  const existing = await browser.scripting
    .getRegisteredContentScripts({ ids: [ids.gate, ids.bridge] })
    .catch(() => [] as { id: string }[]);
  const have = new Set(existing.map((s) => s.id));

  const toAdd: Parameters<typeof browser.scripting.registerContentScripts>[0] = [];
  if (!have.has(ids.bridge)) {
    toAdd.push({
      id: ids.bridge,
      matches: [originPattern(host)],
      js: [BRIDGE_JS],
      runAt: 'document_end',
    });
  }
  if (!have.has(ids.gate)) {
    toAdd.push({
      id: ids.gate,
      matches: [originPattern(host)],
      js: [GATE_JS],
      runAt: 'document_start',
      world: 'MAIN',
    });
  }
  if (toAdd.length > 0) await browser.scripting.registerContentScripts(toAdd);
}

/**
 * Inject the gate + bridge into every already-open tab of `host`, so a newly
 * enabled site starts protecting immediately (registration alone only affects
 * future loads). Best-effort: failures per tab are ignored. The gate/bridge
 * guard against double-install, so this is safe even if a script is present.
 */
export async function injectIntoOpenTabs(host: string): Promise<void> {
  const tabs = await browser.tabs.query({ url: originPattern(host) }).catch(() => []);
  for (const tab of tabs) {
    if (tab.id == null) continue;
    const target = { tabId: tab.id, allFrames: true };
    // Gate first (MAIN world), then the bridge (isolated world). executeScript's
    // typed files want the leading-slash public path (vs. registerContentScripts).
    await browser.scripting
      .executeScript({ target, world: 'MAIN', files: [`/${GATE_JS}`] })
      .catch(() => {});
    await browser.scripting.executeScript({ target, files: [`/${BRIDGE_JS}`] }).catch(() => {});
  }
}

/**
 * Request the host permission (MUST be called from a user gesture) and, if
 * granted, register the content scripts AND inject them into open tabs so the
 * site is protected immediately. Returns whether the site is now active.
 */
export async function requestAndRegister(host: string): Promise<boolean> {
  const granted = await browser.permissions.request({ origins: [originPattern(host)] });
  if (!granted) return false;
  await ensureRegistered(host);
  await injectIntoOpenTabs(host).catch(() => {});
  return true;
}

/** Unregister the content scripts and drop the host permission. */
export async function unregisterSite(host: string): Promise<void> {
  const ids = scriptIds(host);
  await browser.scripting
    .unregisterContentScripts({ ids: [ids.gate, ids.bridge] })
    .catch(() => {});
  await browser.permissions.remove({ origins: [originPattern(host)] }).catch(() => {});
}
