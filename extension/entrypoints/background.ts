// Background service worker. Re-applies dynamic content-script registrations
// for opt-in AI sites after an install/update/startup (dynamic registrations
// are cleared on update).
//
// The onboarding guide is never auto-triggered from here or anywhere else —
// it only opens when the user clicks "הצג מדריך מחדש" in settings
// (entrypoints/options/App.tsx), inline on that page.
import { RECOMMENDED_SITES, type SupportedSite } from '../src/sites';
import { CUSTOM_SITES_KEY } from '../src/sites';
import { ensureRegistered, isSitePermitted } from '../src/registration';
import { isRemoteScanMessage, type RemoteScanResult } from '../src/engine/messages';
import { scan } from '../src/engine/scan';
import type { Report } from '../src/engine/schema';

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

/** Engine-internal failure report — mirrors entrypoints/engine.ts's catch. */
function internalErrorReport(name: string, size: number): Report {
  return {
    ok: false,
    file: { path: name, type: 'txt', size_bytes: size, pages: null },
    verdict: 'error',
    threats: [],
    sanitized: false,
    error: { code: 'INTERNAL', message: 'שגיאה פנימית במנוע הסריקה' },
  };
}

/**
 * Background-side scan, used ONLY when the host page's CSP forbids the bridge's
 * blob: engine Worker (see RemoteScanMessage). Same `scan()` engine, running in
 * the extension realm where no page CSP applies — and still off the page's main
 * thread, so the host page stays responsive.
 */
function handleRemoteScan(message: unknown, sendResponse: (r: RemoteScanResult) => void): boolean {
  if (!isRemoteScanMessage(message)) return false;
  void (async () => {
    let size = 0;
    try {
      const bin = atob(message.b64);
      size = bin.length;
      const bytes = new Uint8Array(size);
      for (let i = 0; i < size; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], message.name, {
        type: message.type || 'application/octet-stream',
      });
      const report = await scan(file);
      sendResponse({ verdict: report.verdict, report });
    } catch {
      // Fail OPEN, exactly like the Worker path: a scan crash never blocks.
      sendResponse({
        verdict: 'error',
        report: internalErrorReport(message.name, size),
      });
    }
  })();
  return true; // keep the message channel open for the async sendResponse
}

export default defineBackground(() => {
  browser.runtime.onMessage.addListener(
    (message: unknown, _sender: unknown, sendResponse: (r: RemoteScanResult) => void) =>
      handleRemoteScan(message, sendResponse),
  );

  browser.runtime.onInstalled.addListener(() => {
    void reapplyRegistrations();
  });

  browser.runtime.onStartup.addListener(() => {
    void reapplyRegistrations();
  });
});
