import { test, expect, readBlock } from '../fixtures';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Acceptance E2E — Session 29: hidden text of unknown intent ("yellow") holds the upload and asks the user.
//
// Every check reads what the RECEIVER got: nothing before a choice, nothing after a block, and after "continue" the
// exact file (SHA-256). The file is a real PDF with three hidden passages and no instruction that the red level knows
// (test/fixtures/three-levels, labelled before the rule was written), and a real mixed one.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LEVELS = path.resolve(HERE, '../../test/fixtures/three-levels');
const labels = JSON.parse(readFileSync(path.join(LEVELS, 'manifest.json'), 'utf8')) as { file: string; red: string[]; show: string[] }[];
const label = (f: string) => labels.find((l) => l.file === f)!;
const load = (f: string): Buffer => readFileSync(path.join(LEVELS, 'files', f));
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const flat = (s: string): string => s.replace(/\s+/gu, '');

/** The file with `size` bytes of PDF comments after it: the same document, other bytes for every `seed`. */
function padded(file: string, size: number, seed: string): Buffer {
  const base = load(file);
  let noise = '';
  for (let i = 0; noise.length < size; i++) noise += `\n%${createHash('sha256').update(`${seed}${i}`).digest('hex')}`;
  const eof = base.subarray(base.lastIndexOf('startxref'));
  return Buffer.concat([base, Buffer.from(noise.slice(0, size)), Buffer.from('\n'), eof]);
}
const YELLOW = padded('m03.pdf', 200_000, 'a');
const YELLOW_TWIN = padded('m03.pdf', 200_000, 'b'); // equal size, equal findings, other bytes
const MIXED = padded('m08.pdf', 200_000, 'a');

const STRICT_CSP = "worker-src 'self'; script-src 'unsafe-inline' https:";
const ORIGIN = 'https://chatgpt.com';
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>yellow</title></head><body>
<input id="file" type="file" multiple><input id="chat">
<script>
const put = (url, body) => fetch(url, { method: 'PUT', body });
const xhr = (method, url, body) => new Promise((ok, no) => {
  const x = new XMLHttpRequest(); x.open(method, url); x.onload = ok; x.onerror = () => no(new DOMException('x', 'AbortError')); x.send(body);
});
const form = (f) => { const d = new FormData(); d.append('file', f, f.name); return d; };
const slices = (f) => { const out = []; for (let o = 0; o < f.size; o += 65536) out.push(o); return out; };
const ways = {
  'form fetch': (f, u) => fetch(u, { method: 'POST', body: form(f) }),
  'form XHR': (f, u) => xhr('POST', u, form(f)),
  'raw fetch': (f, u) => put(u, f),
  'raw XHR': (f, u) => xhr('PUT', u, f),
  'Request': (f, u) => fetch(new Request(u, { method: 'PUT', body: f })),
  'binary copy': async (f, u) => put(u, await f.arrayBuffer()),
  'parts in a row': async (f, u) => { for (const o of slices(f)) await put(u + '&off=' + o, f.slice(o, o + 65536)); },
  'parts together': (f, u) => Promise.all(slices(f).map((o) => put(u + '&off=' + o, f.slice(o, o + 65536)))),
  'XHR parts together': (f, u) => Promise.all(slices(f).map((o) => xhr('PUT', u + '&off=' + o, f.slice(o, o + 65536)))),
};
window.__send = (way, id, index) => {
  const f = document.getElementById('file').files[index || 0];
  return ways[way](f, '/__rx?id=' + encodeURIComponent(id)).then(() => 'sent', (e) => e.name);
};
</script></body></html>`;

interface Part { off: number; type: string; body: Buffer }
interface Harness { page: Page; rx: Map<string, Part[]> }

async function open(context: BrowserContext, csp?: string): Promise<Harness> {
  const rx = new Map<string, Part[]>();
  await context.route(`${ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/__rx') {
      const id = url.searchParams.get('id') ?? '';
      rx.set(id, [...(rx.get(id) ?? []), { off: Number(url.searchParams.get('off') ?? 0), type: req.headers()['content-type'] ?? '', body: req.postDataBuffer() ?? Buffer.alloc(0) }]);
      return route.fulfill({ status: 200, body: '{}' });
    }
    return route.fulfill({ contentType: 'text/html; charset=utf-8', headers: csp === undefined ? {} : { 'content-security-policy': csp }, body: PAGE });
  });
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => (window as unknown as { __trapguardReady?: boolean }).__trapguardReady === true);
  return { page, rx };
}

const bytesOf = (h: Harness, id: string): number => (h.rx.get(id) ?? []).reduce((n, p) => n + p.body.length, 0);
/** The file the receiver can put together from one upload. */
function fileOf(h: Harness, id: string): Buffer {
  const parts = [...(h.rx.get(id) ?? [])].sort((a, b) => a.off - b.off);
  const whole = Buffer.concat(parts.map((p) => p.body));
  if (!parts[0]?.type.startsWith('multipart/')) return whole;
  const start = whole.indexOf('\r\n\r\n') + 4;
  return whole.subarray(start, whole.lastIndexOf('\r\n--'));
}
const pick = (h: Harness, ...files: [string, Buffer][]) =>
  h.page.setInputFiles('#file', files.map(([name, buffer]) => ({ name, mimeType: 'application/pdf', buffer })));
const send = (h: Harness, way: string, id: string, index = 0): Promise<string> =>
  h.page.evaluate(([w, i, n]) => (window as unknown as { __send(w: string, i: string, n: number): Promise<string> }).__send(w as string, i as string, n as number), [way, id, index]);

const card = (p: Page): Locator => p.locator('[data-testid="tg-overlay"]');
const yellow = (p: Page): Locator => p.locator('[data-testid="tg-overlay"][data-level="yellow"]');
const part = (p: Page, id: string): Locator => p.locator(`[data-testid="${id}"]`);
const WAYS = ['form fetch', 'form XHR', 'raw fetch', 'raw XHR', 'Request', 'binary copy', 'parts in a row', 'parts together', 'XHR parts together'];

interface Row { name: string; verdict: string; payload: string | null; partial?: boolean; findings?: { level: string }[] }
async function history(context: BrowserContext): Promise<Row[]> {
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  return sw.evaluate(async () => {
    const c = (globalThis as unknown as { chrome: { storage: { local: { get(k: string): Promise<Record<string, unknown>> } } } }).chrome;
    return ((await c.storage.local.get('tg.history'))['tg.history'] ?? []) as Row[];
  });
}

for (const [host, csp] of [['in-page engine', undefined], ['background engine', STRICT_CSP]] as const) {
  test(`yellow, ${host}: every transport waits with 0 bytes; cancel sends 0 bytes, also on retry`, async ({ context }) => {
    test.setTimeout(90_000);
    const h = await open(context, csp);
    await pick(h, ['task.pdf', YELLOW]);
    const held = WAYS.map((w) => send(h, w, w)); // all at once, before the choice
    await expect(yellow(h.page)).toBeVisible({ timeout: 15_000 });
    await h.page.waitForTimeout(1500);
    expect([...h.rx.keys()]).toEqual([]);
    await part(h.page, 'tg-block-btn').click();
    expect(new Set(await Promise.all(held))).toEqual(new Set(['AbortError']));
    for (const w of WAYS) expect(await send(h, w, `again ${w}`), w).toBe('AbortError');
    expect([...h.rx.keys()]).toEqual([]);
    await expect(card(h.page)).toHaveCount(0); // one question for all of it
    expect(await readBlock(h.page)).toMatchObject({ verdict: 'infected' });
  });

  test(`yellow, ${host}: after "continue" every transport delivers the exact file`, async ({ context }) => {
    test.setTimeout(90_000);
    const h = await open(context, csp);
    await pick(h, ['task.pdf', YELLOW]);
    const first = send(h, 'raw fetch', 'held');
    await expect(yellow(h.page)).toBeVisible({ timeout: 15_000 });
    expect(bytesOf(h, 'held')).toBe(0);
    await part(h.page, 'tg-allow-btn').click();
    expect(await first).toBe('sent');
    expect(sha(fileOf(h, 'held'))).toBe(sha(YELLOW));
    for (const w of WAYS) {
      expect(await send(h, w, w), w).toBe('sent');
      expect(sha(fileOf(h, w)), w).toBe(sha(YELLOW));
    }
    await expect(card(h.page)).toHaveCount(0);
  });

  test(`findings made before the scan hangs, ${host}: at 25 s the card shows them, marked partial; the file is not released`, async ({ context }) => {
    test.setTimeout(90_000);
    const h = await open(context, csp);
    if (csp === undefined) {
      await expect.poll(() => h.page.workers().length).toBeGreaterThan(0);
      await h.page.workers()[0]!.evaluate(() => {
        const g = globalThis as unknown as { postMessage(m: { type?: string }): void };
        const post = g.postMessage.bind(g);
        g.postMessage = (m) => { if (m.type !== 'report') post(m); };
      });
    } else {
      const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
      await sw.evaluate(() => {
        interface P { postMessage(m: { kind?: string }): void }
        (globalThis as unknown as { chrome: { runtime: { onConnect: { addListener(f: (p: P) => void): void } } } }).chrome.runtime.onConnect.addListener((p) => {
          const post = p.postMessage.bind(p);
          p.postMessage = (m) => { if (m.kind !== 'result') post(m); };
        });
      });
    }
    await pick(h, ['mixed.pdf', MIXED]);
    const up = send(h, 'form fetch', 'u');
    await expect(card(h.page)).toBeVisible({ timeout: 40_000 });
    await expect(part(h.page, 'tg-partial')).toBeVisible();
    await expectAllFindings(h.page, 'm08.pdf');
    await expect(part(h.page, 'tg-overlay-notice')).toHaveCount(0);
    expect(bytesOf(h, 'u')).toBe(0);
    await part(h.page, 'tg-block-btn').click();
    expect(await up).toBe('AbortError');
    expect(bytesOf(h, 'u')).toBe(0);
    expect(await history(context)).toEqual([expect.objectContaining({ name: 'mixed.pdf', verdict: 'infected', partial: true })]);
  });
}

/** Open everything on the card and compare with the labels. */
async function expectAllFindings(page: Page, file: string): Promise<void> {
  if (await part(page, 'tg-more-red').count()) await part(page, 'tg-more-red').click();
  if (await part(page, 'tg-reveal-btn').count()) await part(page, 'tg-reveal-btn').click();
  for (const id of ['tg-more', 'tg-more-variants']) while (await part(page, id).count()) await part(page, id).first().click();
  const texts = [...(await part(page, 'tg-payload').allInnerTexts()), ...(await part(page, 'tg-finding-text').allInnerTexts())];
  const shown = flat(texts.join('\n'));
  for (const t of [...label(file).red, ...label(file).show]) expect(shown, file).toContain(flat(t));
}

test('yellow: the text is in the page only after a click, then whole, with place and reason; the history has no text', async ({ context }) => {
  const h = await open(context);
  await pick(h, ['task.pdf', YELLOW]);
  await expect(yellow(h.page)).toBeVisible({ timeout: 15_000 });
  const html = () => h.page.evaluate(() => document.getElementById('trapguard-overlay-host')?.shadowRoot?.getElementById('tg-mount')?.innerHTML ?? '');
  for (const t of label('m03.pdf').show) expect(await html()).not.toContain(t);
  await expect(part(h.page, 'tg-countdown')).toHaveCount(0);
  await expectAllFindings(h.page, 'm03.pdf');
  await expect(part(h.page, 'tg-finding').first()).toContainText(/עמוד/);
  await part(h.page, 'tg-block-btn').click();
  const rows = await history(context);
  expect(rows).toEqual([expect.objectContaining({ name: 'task.pdf', verdict: 'review' })]);
  expect(rows[0]).not.toHaveProperty('payload');
  for (const t of label('m03.pdf').show) expect(JSON.stringify(rows)).not.toContain(t);
});

test('mixed: all red and yellow findings are on one card; 0 bytes while reading past the countdown; block', async ({ context }) => {
  test.setTimeout(90_000);
  const h = await open(context);
  await pick(h, ['mixed.pdf', MIXED]);
  const up = send(h, 'parts together', 'u');
  await expect(card(h.page)).toHaveAttribute('data-level', 'red', { timeout: 15_000 });
  await expectAllFindings(h.page, 'm08.pdf');
  await h.page.waitForTimeout(33_000); // the 30 s countdown stopped when the list was opened
  await expect(card(h.page)).toBeVisible();
  expect(bytesOf(h, 'u')).toBe(0);
  await part(h.page, 'tg-block-btn').click();
  expect(await up).toBe('AbortError');
  expect(bytesOf(h, 'u')).toBe(0);
});

test('ACCEPTANCE: two files of equal size with equal findings; "continue" on one releases that one only', async ({ context }) => {
  expect(YELLOW.length).toBe(YELLOW_TWIN.length);
  const h = await open(context);
  await pick(h, ['one.pdf', YELLOW], ['two.pdf', YELLOW_TWIN]);
  const ups = [send(h, 'form fetch', 'one.pdf', 0), send(h, 'form fetch', 'two.pdf', 1)];
  await expect(yellow(h.page)).toBeVisible({ timeout: 15_000 });
  const name = async (): Promise<string> => ((await part(h.page, 'tg-filename').textContent()) ?? '').trim();
  const first = await name();
  const second = first === 'one.pdf' ? 'two.pdf' : 'one.pdf';
  await part(h.page, 'tg-allow-btn').click();
  await expect.poll(name).toBe(second); // its own question
  await h.page.waitForTimeout(1000);
  expect(sha(fileOf(h, first))).toBe(sha(first === 'one.pdf' ? YELLOW : YELLOW_TWIN));
  expect(bytesOf(h, second)).toBe(0);
  await part(h.page, 'tg-block-btn').click();
  expect((await Promise.all(ups)).sort()).toEqual(['AbortError', 'sent']);
  expect(bytesOf(h, second)).toBe(0);
});

test('a re-pick asks again: cancel, pick the same file, continue', async ({ context }) => {
  const h = await open(context);
  await pick(h, ['task.pdf', YELLOW]);
  await part(h.page, 'tg-block-btn').click({ timeout: 15_000 });
  await pick(h, ['task.pdf', YELLOW]);
  await part(h.page, 'tg-allow-btn').click({ timeout: 15_000 });
  expect(await send(h, 'raw fetch', 'u')).toBe('sent');
  expect(sha(fileOf(h, 'u'))).toBe(sha(YELLOW));
});

for (const [how, act] of [
  ['✕', async (p: Page) => p.getByRole('button', { name: 'סגור ובטל את ההעלאה' }).click()],
  ['the page hides the card', async (p: Page) => p.evaluate(() => { document.getElementById('trapguard-overlay-host')!.style.display = 'none'; })],
  ['page CSS hides the card', async (p: Page) => p.addStyleTag({ content: '#trapguard-overlay-host{display:none !important;transform:translateX(-200vw) !important}' })],
  ['the page removes the card', async (p: Page) => p.evaluate(() => document.getElementById('trapguard-overlay-host')!.remove())],
  ['the page covers the card', async (p: Page) => p.evaluate(() => {
    const d = document.createElement('dialog');
    d.style.cssText = 'inset:0;width:100vw;height:100vh;max-width:none;max-height:none';
    document.body.appendChild(d);
    d.showModal();
  })],
] as const) {
  test(`yellow: ${how} → blocked, 0 bytes`, async ({ context }) => {
    const h = await open(context);
    await pick(h, ['task.pdf', YELLOW]);
    const up = send(h, 'form fetch', 'u');
    await expect(yellow(h.page)).toBeVisible({ timeout: 15_000 });
    await h.page.waitForTimeout(900);
    await act(h.page);
    expect(await up).toBe('AbortError');
    expect(bytesOf(h, 'u')).toBe(0);
    // A block that the user did not choose is never silent.
    if (how === '✕') await expect(part(h.page, 'tg-overlay-notice')).toHaveCount(0);
    else {
      await h.page.evaluate(() => document.querySelector('dialog')?.close());
      await expect(part(h.page, 'tg-overlay-notice')).toBeVisible();
    }
  });
}

test('a site that rebuilt its page: the next card is seen again, not blocked unseen', async ({ context }) => {
  const h = await open(context);
  await pick(h, ['task.pdf', YELLOW]);
  await part(h.page, 'tg-allow-btn').click({ timeout: 15_000 });
  await h.page.evaluate(() => document.getElementById('trapguard-overlay-host')!.remove());
  await pick(h, ['two.pdf', YELLOW_TWIN]);
  await expect(yellow(h.page)).toBeVisible({ timeout: 15_000 });
  await h.page.waitForTimeout(1500);
  await part(h.page, 'tg-allow-btn').click();
  expect(await send(h, 'raw fetch', 'u')).toBe('sent');
});

test('looking at another tab, and at a narrow window, does not block', async ({ context }) => {
  const h = await open(context);
  await pick(h, ['task.pdf', YELLOW]);
  const up = send(h, 'form fetch', 'u');
  await expect(yellow(h.page)).toBeVisible({ timeout: 15_000 });
  const other = await context.newPage();
  await other.bringToFront();
  await other.waitForTimeout(4000);
  await h.page.bringToFront();
  for (const size of [{ width: 320, height: 568 }, { width: 320, height: 200 }, { width: 1280, height: 720 }]) {
    await h.page.setViewportSize(size);
    await h.page.waitForTimeout(900);
  }
  await expect(yellow(h.page)).toBeVisible();
  expect(bytesOf(h, 'u')).toBe(0);
  await part(h.page, 'tg-allow-btn').click();
  expect(await up).toBe('sent');
});

test('keyboard only: focus lands on the card, Enter there chooses nothing, Tab reaches every control, focus returns', async ({ context }) => {
  const h = await open(context);
  await h.page.focus('#chat');
  await pick(h, ['task.pdf', YELLOW]);
  const up = send(h, 'form fetch', 'u');
  await expect(yellow(h.page)).toBeFocused({ timeout: 15_000 });
  await h.page.keyboard.press('Enter');
  await h.page.keyboard.press('Space');
  await expect(yellow(h.page)).toBeVisible();
  expect(bytesOf(h, 'u')).toBe(0);
  await h.page.keyboard.press('Tab');
  await expect(h.page.getByRole('button', { name: 'סגור ובטל את ההעלאה' })).toBeFocused();
  for (let i = 0; i < 4 && !(await part(h.page, 'tg-reveal-btn').evaluate((e) => e.matches(':focus'))); i++) await h.page.keyboard.press('Tab');
  await h.page.keyboard.press('Enter');
  await expect(part(h.page, 'tg-finding-text')).toHaveCount(3);
  for (let i = 0; i < 12 && !(await part(h.page, 'tg-allow-btn').evaluate((e) => e.matches(':focus'))); i++) await h.page.keyboard.press('Tab');
  await h.page.keyboard.press('Enter');
  expect(await up).toBe('sent');
  await expect(h.page.locator('#chat')).toBeFocused();
});

test('WebRTC: a yellow file waits with 0 bytes, cancel drops it, continue delivers it whole', async ({ context }) => {
  const h = await open(context);
  await h.page.evaluate(async () => {
    const w = window as unknown as { __dc: RTCDataChannel; __rtc: number[] };
    const a = new RTCPeerConnection();
    const b = new RTCPeerConnection();
    a.onicecandidate = (e) => void b.addIceCandidate(e.candidate ?? undefined);
    b.onicecandidate = (e) => void a.addIceCandidate(e.candidate ?? undefined);
    w.__rtc = [];
    b.ondatachannel = (e) => { e.channel.onmessage = (m) => w.__rtc.push((m.data as Blob).size ?? (m.data as ArrayBuffer).byteLength); };
    w.__dc = a.createDataChannel('x');
    await a.setLocalDescription(await a.createOffer());
    await b.setRemoteDescription(a.localDescription!);
    await b.setLocalDescription(await b.createAnswer());
    await a.setRemoteDescription(b.localDescription!);
    await new Promise((r) => { w.__dc.onopen = r; });
  });
  const got = () => h.page.evaluate(() => (window as unknown as { __rtc: number[] }).__rtc);
  const go = () => h.page.evaluate(async () => {
    const f = (document.getElementById('file') as HTMLInputElement).files![0]!;
    (window as unknown as { __dc: RTCDataChannel }).__dc.send(await f.arrayBuffer());
  });
  for (const [button, expected] of [['tg-block-btn', []], ['tg-allow-btn', [YELLOW.length]]] as const) {
    await pick(h, ['task.pdf', YELLOW]);
    await expect(yellow(h.page)).toBeVisible({ timeout: 15_000 });
    await go();
    await h.page.waitForTimeout(700);
    expect(await got()).toEqual([]);
    await part(h.page, button).click();
    await h.page.waitForTimeout(700);
    expect(await got()).toEqual(expected);
  }
});

test.describe('WebSocket and sendBeacon', () => {
  let server: Server;
  let port = 0;
  let wsBytes = 0;
  test.beforeEach(async () => {
    wsBytes = 0;
    server = createServer();
    server.on('upgrade', (req, socket) => {
      const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      socket.on('data', (d: Buffer) => { wsBytes += d.length; });
      socket.on('error', () => undefined);
    });
    await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
    port = (server.address() as { port: number }).port;
  });
  test.afterEach(() => { server.closeAllConnections(); server.close(); });

  for (const [button, arrives] of [['tg-block-btn', false], ['tg-allow-btn', true]] as const) {
    test(`yellow: 0 bytes while waiting, then ${arrives ? 'delivered' : 'nothing at all'}`, async ({ context }) => {
      const h = await open(context);
      await context.grantPermissions(['local-network-access'], { origin: ORIGIN }).catch(() => undefined);
      await h.page.evaluate((p) => new Promise((ok, no) => {
        const ws = new WebSocket(`ws://127.0.0.1:${p}/`);
        (window as unknown as { __ws: WebSocket }).__ws = ws;
        ws.onopen = ok;
        ws.onerror = () => no(new Error('no socket'));
      }), port);
      const small = padded('m03.pdf', 2_000, 'c'); // a beacon carries at most 64 KB
      await pick(h, ['task.pdf', small]);
      await expect(yellow(h.page)).toBeVisible({ timeout: 15_000 });
      await h.page.evaluate(async () => {
        const f = (document.getElementById('file') as HTMLInputElement).files![0]!;
        (window as unknown as { __ws: WebSocket }).__ws.send(f);
        navigator.sendBeacon('/__rx?id=beacon', f);
      });
      await h.page.waitForTimeout(800);
      expect([wsBytes, bytesOf(h, 'beacon')]).toEqual([0, 0]);
      await part(h.page, button).click();
      await h.page.waitForTimeout(1200);
      if (arrives) {
        expect(wsBytes).toBeGreaterThanOrEqual(small.length);
        expect(h.rx.has('beacon')).toBe(true);
      } else expect([wsBytes, h.rx.has('beacon')]).toEqual([0, false]);
    });
  }
});

test('no choice: 5 minutes from the moment a card SHOWS, also for a file that waited behind another; then blocked and told', async ({ context }) => {
  test.setTimeout(12 * 60_000);
  const h = await open(context);
  await pick(h, ['one.pdf', YELLOW], ['two.pdf', YELLOW_TWIN]);
  const ups = [send(h, 'form fetch', 'one.pdf', 0), send(h, 'form fetch', 'two.pdf', 1)];
  await expect(yellow(h.page)).toBeVisible({ timeout: 15_000 });
  await h.page.waitForTimeout(3 * 60_000);
  const first = ((await part(h.page, 'tg-filename').textContent()) ?? '').trim();
  await part(h.page, 'tg-allow-btn').click();
  const shownAt = Date.now();
  await h.page.waitForTimeout(3 * 60_000); // more than 6 minutes after its scan
  await expect(yellow(h.page)).toBeVisible();
  const second = first === 'one.pdf' ? 'two.pdf' : 'one.pdf';
  expect(bytesOf(h, second)).toBe(0);
  await expect(part(h.page, 'tg-notice-message')).toHaveText('ההעלאה נחסמה: לא התקבלה בחירה תוך 5 דקות.', { timeout: 150_000 });
  expect(Math.round((Date.now() - shownAt) / 10_000)).toBe(30);
  await expect(part(h.page, 'tg-notice-filename')).toHaveText(second);
  await expect(card(h.page)).toHaveCount(0);
  expect((await Promise.all(ups)).sort()).toEqual(['AbortError', 'sent']);
  expect(bytesOf(h, second)).toBe(0);
  await h.page.waitForTimeout(12_000);
  await expect(part(h.page, 'tg-notice-message')).toBeVisible(); // it stays until closed
});
