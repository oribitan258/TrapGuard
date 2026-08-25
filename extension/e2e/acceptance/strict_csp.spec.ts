// Acceptance E2E — protection must survive a STRICT host-page CSP.
//
// Regression for a real silent-failure found in live testing on
// gemini.google.com: the bridge spawns the engine from a blob: URL Worker, and
// a page that sets `worker-src 'self'` (or `child-src`, or a `default-src`
// without blob: — what Google properties ship) makes Chrome refuse to run it.
// The worker was constructed but dead, so scans went in and no report ever came
// back: the gate held the upload until its 120s fail-open deadline and then
// released an INFECTED file, while the UI still showed the site as protected.
// A content script also cannot spawn a worker from the chrome-extension:// URL
// (cross-origin SecurityError), so the bridge now probes the in-page worker and
// falls back to running the SAME scan() engine in the background service worker.
//
// Doctrine anchored: "An infected file must NEVER become a silent
// false-negative" + the unified single-engine rule (CLAUDE.md).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '../fixtures';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const INFECTED_PDF = readFileSync(path.join(HERE, '../infected-doc.pdf'));

// Each of these forbids a blob: worker; the last one permits it (control).
const CSPS: Array<{ label: string; csp: string; expectInPageWorker: boolean }> = [
  { label: "worker-src 'self'", csp: "worker-src 'self'; script-src 'unsafe-inline' https:", expectInPageWorker: false },
  { label: "child-src 'self'", csp: "child-src 'self'; script-src 'unsafe-inline' https:", expectInPageWorker: false },
  { label: "default-src 'self'", csp: "default-src 'self'; script-src 'unsafe-inline' 'self' https:", expectInPageWorker: false },
  { label: "worker-src blob: (control)", csp: "worker-src 'self' blob:; script-src 'unsafe-inline' https:", expectInPageWorker: true },
];

const HOST_HTML = `<!doctype html><html><body>
<input id="file" type="file" /><button id="send">send</button>
<script>
document.getElementById('send').addEventListener('click', async () => {
  const f = document.getElementById('file').files[0];
  const buf = await f.arrayBuffer();
  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/__tg_upload');
  xhr.send(new Blob([buf]));
});
</script></body></html>`;

for (const { label, csp, expectInPageWorker } of CSPS) {
  test(`strict CSP [${label}]: infected upload is still caught`, async ({ context }) => {
    const logs: string[] = [];
    let uploadReached = false;

    await context.route('https://chatgpt.com/**', async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === '/') {
        await route.fulfill({
          contentType: 'text/html; charset=utf-8',
          headers: { 'content-security-policy': csp },
          body: HOST_HTML,
        });
        return;
      }
      if (pathname === '/__tg_upload') uploadReached = true;
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    });

    const page = await context.newPage();
    page.on('console', (m) => logs.push(m.text()));
    await page.goto('https://chatgpt.com/');
    await page.waitForFunction(
      () => (window as unknown as { __trapguardReady?: boolean }).__trapguardReady === true,
    );

    await page.setInputFiles('#file', {
      name: 'trap.pdf',
      mimeType: 'application/pdf',
      buffer: INFECTED_PDF,
    });
    await page.click('#send');

    // The Alert & Reveal card must appear regardless of which engine host ran.
    const blockBtn = page.locator('[data-testid="tg-block-btn"]');
    await expect(blockBtn).toBeVisible({ timeout: 20_000 });
    await blockBtn.click();

    // ...and blocking must mean the bytes never left.
    await page.waitForTimeout(500);
    expect(uploadReached).toBe(false);

    // The bridge picked the expected engine host for this CSP.
    const usedInPage = logs.some((l) => /engine=in-page worker/.test(l));
    expect(usedInPage).toBe(expectInPageWorker);
  });
}
