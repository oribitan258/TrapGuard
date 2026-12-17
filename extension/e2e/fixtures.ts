import {
  test as base,
  chromium,
  expect,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLAUDE_HTML, CHATGPT_HTML } from './host';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// TG_EXTENSION_PATH: another build, to compare two of them (e2e/realistic/levels.spec.ts).
const EXTENSION_PATH = path.resolve(process.env.TG_EXTENSION_PATH ?? path.join(HERE, '../.output/chrome-mv3'));

// New-headless Chromium loads MV3 extensions; set TG_HEADED=1 to watch it run.
const HEADED = process.env.TG_HEADED === '1';

// Override the default `context` with a persistent one that has the unpacked
// extension loaded — the only way Chromium will run MV3 content scripts.
//
// CONSENT (Session 33): TrapGuard reads no file until the user agrees, so every spec starts with the consent already
// GRANTED (the record the consent screen writes, seeded before any page loads). A spec about the consent itself sets
// `test.use({ consent: 'none' })` to start like a fresh install, or 'declined'. On a fresh install the background
// opens the settings page once; it is closed here so it does not shift a spec's pages (TG_KEEP_OPTIONS=1 keeps it).
export type ConsentSeed = 'granted' | 'declined' | 'none';
export const CONSENT_KEY = 'tg.consent';
export const consentRecord = (decision: 'granted' | 'declined'): { v: number; decision: string; ts: number } => ({
  v: 1,
  decision,
  ts: Date.now(),
});

export const test = base.extend<{ context: BrowserContext; consent: ConsentSeed }>({
  consent: ['granted', { option: true }],
  context: async ({ consent }, use) => {
    const context = await chromium.launchPersistentContext('', {
      headless: false,
      // TG_HIDPI=1 renders at 2x for crisp review screenshots (see screens.spec.ts).
      ...(process.env.TG_HIDPI === '1' ? { deviceScaleFactor: 2 } : {}),
      args: [
        ...(HEADED ? [] : ['--headless=new']),
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`,
        '--no-sandbox',
      ],
    });
    if (consent !== 'none') {
      await setExtensionStorage(context, 'local', { [CONSENT_KEY]: consentRecord(consent) });
    }
    if (consent !== 'none' && process.env.TG_KEEP_OPTIONS !== '1') {
      // Only the page the install itself opens (it appears within a moment); a spec's own pages are never touched.
      const isOptions = (page: Page): boolean => /^chrome-extension:\/\/[^/]+\/options\.html/.test(page.url());
      let onPage: (page: Page) => Promise<void> = async () => undefined;
      const opened = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 800);
        onPage = async (page: Page): Promise<void> => {
          if (!isOptions(page)) await page.waitForEvent('load', { timeout: 500 }).catch(() => undefined);
          if (isOptions(page)) {
            clearTimeout(timer);
            await page.close().catch(() => undefined);
            resolve();
          }
        };
        context.on('page', onPage);
      });
      await opened;
      context.off('page', onPage);
    }
    await use(context);
    await context.close();
  },
});

export { expect };

export type Site = 'claude' | 'chatgpt';

interface SiteDef {
  origin: string;
  html: string;
  isUploadEndpoint: (pathname: string) => boolean;
}

const SITES: Record<Site, SiteDef> = {
  claude: {
    origin: 'https://claude.ai',
    html: CLAUDE_HTML,
    isUploadEndpoint: (p) => p === '/api/upload',
  },
  chatgpt: {
    origin: 'https://chatgpt.com',
    html: CHATGPT_HTML,
    isUploadEndpoint: (p) => p === '/__tg_blob/put',
  },
};

export interface PreparedSite {
  page: Page;
  /** "METHOD /path" for every request that reached the real upload endpoint. */
  uploadHits: string[];
}

// Write into the extension's chrome.storage via its background service worker —
// the only handle from Playwright that has chrome.* access. Used to exercise the
// Phase 6 pause flag (storage.local) before a host page loads.
export async function setExtensionStorage(
  context: BrowserContext,
  area: 'local' | 'sync',
  items: Record<string, unknown>,
): Promise<void> {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker');
  // Runs in the SW realm where chrome.* exists; typed loosely for the Node checker.
  await sw.evaluate(
    ({ area, items }) => {
      const c = (globalThis as unknown as {
        chrome: { storage: Record<'local' | 'sync', { set(i: Record<string, unknown>): Promise<void> }> };
      }).chrome;
      return c.storage[area].set(items);
    },
    { area, items },
  );
}

// Route the host origin to our fixture, open it, and wait until the gate has
// finished its cross-world handshake so the verdict round-trip can't race the
// upload. Returns the page plus a live record of upload-endpoint hits.
export async function prepareSite(context: BrowserContext, site: Site): Promise<PreparedSite> {
  const def = SITES[site];
  const uploadHits: string[] = [];

  await context.route(`${def.origin}/**`, async (route) => {
    const req = route.request();
    const pathname = new URL(req.url()).pathname;

    if (pathname === '/') {
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: def.html });
      return;
    }
    if (site === 'chatgpt' && pathname === '/backend-api/files') {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ upload_url: `${def.origin}/__tg_blob/put` }),
      });
      return;
    }
    if (def.isUploadEndpoint(pathname)) {
      uploadHits.push(`${req.method()} ${pathname}`);
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
      return;
    }
    await route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
  });

  const page = await context.newPage();
  await page.goto(`${def.origin}/`);
  await page.waitForFunction(
    () => (window as unknown as { __trapguardReady?: boolean }).__trapguardReady === true,
  );
  return { page, uploadHits };
}

export interface BlockMarker {
  name: string;
  verdict: string;
}

export async function readBlock(page: Page): Promise<BlockMarker | null> {
  return page.evaluate(() => {
    const marker = (window as unknown as { __trapguardLastBlock?: BlockMarker }).__trapguardLastBlock;
    return marker ?? null;
  });
}
