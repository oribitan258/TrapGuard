import { SUPPORTED_MATCHES, canonicalHost } from '../src/sites';
import type {
  WorkerInbound,
  WorkerOutbound,
  ReportMessage,
} from '../src/engine/messages';
import type { Report } from '../src/engine/schema';
import {
  TG_CHANNEL,
  isCrossWorldMessage,
  type ScanVerdict,
  type ScanHold,
  type ScanMeta,
  type BridgeHello,
  type GateConfig,
  type ScanRequest,
  REASON_NO_CONSENT,
  OPEN_OPTIONS_MESSAGE,
  REASON_CONSENT_WITHDRAWN,
} from '../src/protocol';
import {
  readGateState,
  isGateActive,
  recordVerifiedSite,
  SITES_ENABLED_KEY,
  PAUSE_KEY,
} from '../src/settings';
import { CONSENT_KEY, parseConsent, readConsent, type ConsentState } from '../src/consent';
import { entryFromReport, appendHistory } from '../src/history';
import { baseFileInfo, exceedsScanLimit, oversizedReport } from '../src/engine/sizeLimit';
import { internalErrorReport } from '../src/engine/ooxml/report';
import { FoundSoFar } from '../src/engine/progress';
import { REMOTE_SCAN_PORT, TRANSFER_CHUNK_BYTES, sendFileForScan } from '../src/remoteTransfer';
import { PendingScans, timeoutReport } from '../src/scanDeadline';
import { EngineRoute, type EngineHost } from '../src/engineRoute';
import { getTheme, type Theme } from '../src/theme';
import { fontFaceCss } from '../src/fonts';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { CardQueue, contentIdentity, type BlockedReason, type ShownCard } from '../src/overlay/cardQueue';
import { OverlayCard } from '../src/overlay/OverlayCard';
import { ReviewCard } from '../src/overlay/ReviewCard';
import { NoticeStack, OverlayNotice } from '../src/overlay/OverlayNotice';
import { ConflictCard } from '../src/overlay/ConflictCard';
import {
  BLOCKED_NOTICES,
  NOTICE_CONSENT_WITHDRAWN,
  NOTICE_NO_CONSENT,
  NOTICE_NO_CONSENT_ACTION,
  NOTICE_REASONS,
  NOTICE_TIMEOUT,
  isNoticeCode,
} from '../src/overlay/localize';
import { shadowDefaults } from '../src/overlay/shadowCss';
import tailwindCss from '../src/assets/tailwind.css?inline';

// ── bridge ──────────────────────────────────────────────────────────────────
// Isolated-world content script. Responsibilities (Phase 6):
//   1. Relay: gate (MAIN) ⇄ engine Worker ⇄ gate
//   2. Overlay: mount a Shadow-DOM Alert & Reveal card for a trap ('infected')
//      and a calmer one for hidden text of unknown intent ('review')
//   3. Hold: for both, delay the scan-verdict to gate until the user chooses.
//      The gate blocks on 'infected' only, so a block is sent as 'infected' and
//      a release as 'clean', whatever the level was.
//   4. Gate-config: read the pause flag + per-host enable map and tell the gate
//      whether to intercept on this host (the MAIN world has no chrome.*).
//   5. History: append a metadata-only record for every scanned file.
//
// SECURITY: payload text is attacker-controlled. It is passed as a React prop
// and rendered as a text node (escaped). Never concatenated into HTML strings.

async function spawnEngineWorker(): Promise<Worker> {
  const source = await (await fetch(browser.runtime.getURL('/engine.js'))).text();
  const blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  const worker = new Worker(blobUrl);
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);
  return worker;
}

// How long to wait for the engine's `pong` before declaring the in-page Worker
// unusable and failing over to the background. A blob: worker blocked by the
// page CSP is often constructed WITHOUT throwing — it simply never runs — so a
// liveness probe is the only reliable detector. Kept short: this delay is paid
// once per page, before any upload, never on the scan path.
const ENGINE_PROBE_MS = 1500;

/** Resolve true iff the freshly-spawned worker answers a ping (i.e. it runs). */
function engineAnswers(worker: Worker, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (ok: boolean): void => {
      window.clearTimeout(timer);
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      resolve(ok);
    };
    const onMessage = (event: MessageEvent<WorkerOutbound>): void => {
      if (event.data?.type === 'pong') done(true);
    };
    const onError = (): void => done(false);
    const timer = window.setTimeout(() => done(false), ms);
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    const ping: WorkerInbound = { type: 'ping' };
    worker.postMessage(ping);
  });
}

// ── Shadow DOM overlay host ──────────────────────────────────────────────────

let shadowHost: HTMLElement | null = null;
let shadowRoot: ShadowRoot | null = null;
let reactRoot: ReturnType<typeof ReactDOM.createRoot> | null = null;
// The passive notice (D1) renders into its OWN root so it can never replace a
// held decision card (and never enters the decision queue).
let noticeRoot: ReturnType<typeof ReactDOM.createRoot> | null = null;

/** Out of the flow and the tab order; the card brings its own pointer events. */
const HOST_STYLE = 'position:fixed;top:0;inset-inline-start:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
/** The same against page CSS that hides or moves the host: used once the page did that, so that what comes next is seen. */
const HOST_SHOWN = `${HOST_STYLE}display:block;visibility:visible;opacity:1;transform:none;translate:none;scale:none;clip-path:none;filter:none;`
  .replaceAll(';', ' !important;');

function hiddenByPage(host: HTMLElement): boolean {
  const cs = getComputedStyle(host);
  return cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.1;
}

function ensureShadowRoot(): { host: HTMLElement; root: ShadowRoot; react: ReturnType<typeof ReactDOM.createRoot> } {
  if (shadowHost && shadowRoot && reactRoot) {
    // A site that rebuilds its page drops our node with it: without this, no later card could be seen.
    if (!shadowHost.isConnected) document.body.appendChild(shadowHost);
    return { host: shadowHost, root: shadowRoot, react: reactRoot };
  }
  const host = document.createElement('div');
  host.id = 'trapguard-overlay-host';
  host.style.cssText = HOST_STYLE;
  document.body.appendChild(host);

  const root = host.attachShadow({ mode: 'open' });

  // Inject Tailwind CSS + self-hosted fonts into the shadow root so styles are
  // scoped to our overlay and never leak into (or inherit from) the host page.
  // Phase 7: fonts load from the EXTENSION origin (browser.runtime.getURL), not
  // fonts.googleapis.com — zero external network calls. The @font-face rules are
  // scoped to this shadow root; on a strict-CSP host that blocks the extension
  // font-src the overlay degrades to the system Hebrew stack (same as before).
  const style = document.createElement('style');
  style.textContent = [
    fontFaceCss((path) => browser.runtime.getURL(path)),
    shadowDefaults(tailwindCss),
    tailwindCss,
    // Ensure pointer-events work on the mounted card container
    `#tg-mount, #tg-notice-mount { pointer-events: auto; }`,
  ].join('\n');
  root.appendChild(style);

  const mountPoint = document.createElement('div');
  mountPoint.id = 'tg-mount';
  root.appendChild(mountPoint);

  const react = ReactDOM.createRoot(mountPoint);

  const noticeMount = document.createElement('div');
  noticeMount.id = 'tg-notice-mount';
  root.appendChild(noticeMount);
  noticeRoot = ReactDOM.createRoot(noticeMount);

  shadowHost = host;
  shadowRoot = root;
  reactRoot = react;
  return { host, root, react: reactRoot };
}

// ── held decision cards ──────────────────────────────────────────────────────
// Trap → OverlayCard, hidden text of unknown intent → ReviewCard, D3 conflict → ConflictCard. All answer the gate with
// 'infected' (block) or 'clean'. Which card shows, which wait and what one answer covers: src/overlay/cardQueue.ts.
// Scan failures never come here: they get the passive notice (D1).
interface CardHandlers {
  key: string;
  onBlock: () => void;
  onAllow: () => void;
}
type CardView = (h: CardHandlers) => React.ReactElement;

const cards = new CardQueue<CardView>(showCard, () => document.visibilityState === 'visible');
document.addEventListener('visibilitychange', () => cards.viewChanged());

// ── overlay-suppression failsafe (Red-Team Vector 1) ─────────────────────────
// A hostile host page can hide / remove / cover the overlay host node to defeat
// Alert & Reveal and trick the user into a blind allow. For a held card the
// safe default is BLOCK, so if the card is suppressed WHILE ITS VERDICT IS
// PENDING we force-resolve to BLOCK rather than letting it sit (or be silently
// allowed). This NEVER fails open: it only ever turns a confirmed-infected hold
// into an immediate block — a clean upload shows no card and is never affected.
const SUPPRESS_GRACE_MS = 700; // > the 300ms slide-in (opacity 0→1) so the
// entrance animation is never mistaken for suppression.
const SUPPRESS_POLL_MS = 200;
let stopSuppressMonitor: (() => void) | null = null;

function overlaySuppressed(host: HTMLElement, root: ShadowRoot): boolean {
  if (!document.body.contains(host)) return true; // host node removed
  if (hiddenByPage(host)) return true;
  const card = root.querySelector(
    '[data-testid="tg-overlay"], [data-testid="tg-conflict"]',
  ) as HTMLElement | null;
  if (!card) return false; // not rendered yet (within grace) → not suppressed
  const rect = card.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return true; // collapsed
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) return true; // off-screen
  // Occlusion: with an OPEN shadow root, elementFromPoint over our card returns
  // the host element. Anything else on top means an attacker overlay (or
  // pointer-events:none letting clicks fall through) is covering us.
  const top = document.elementFromPoint(cx, cy);
  if (top !== host && !(top !== null && host.contains(top))) return true;
  return false;
}

/** Watch the infected card; on suppression after the grace window, fire onSuppressed. */
function startSuppressionMonitor(
  host: HTMLElement,
  root: ShadowRoot,
  onSuppressed: () => void,
): () => void {
  let stopped = false;
  let interval: number | undefined;
  const stop = (): void => {
    stopped = true;
    window.clearTimeout(graceTimer);
    if (interval !== undefined) window.clearInterval(interval);
  };
  const graceTimer = window.setTimeout(() => {
    if (stopped) return;
    interval = window.setInterval(() => {
      if (stopped) return;
      if (overlaySuppressed(host, root)) {
        stop();
        onSuppressed();
      }
    }, SUPPRESS_POLL_MS);
  }, SUPPRESS_GRACE_MS);
  return stop;
}

function showCard(card: ShownCard<CardView> | null): void {
  const { host, root, react } = ensureShadowRoot();
  // Tear down any monitor from the card we're replacing (decision or advance).
  if (stopSuppressMonitor) { stopSuppressMonitor(); stopSuppressMonitor = null; }
  if (card === null) {
    react.render(React.createElement(React.Fragment, null));
    return;
  }
  // Unique key per card: consecutive renders of the SAME component type would
  // otherwise reconcile in place and carry the previous card's state.
  react.render(card.view({ key: `tg-card-${card.seq}`, onBlock: card.block, onAllow: card.allow }));
  // Vector-1 failsafe: every held card defaults to BLOCK.
  stopSuppressMonitor = startSuppressionMonitor(host, root, () => cards.suppressed(card.seq));
}

// ── passive "scan not completed" notice (D1) ─────────────────────────────────
// One notice per upload, never a hold, never a decision. Dedupe: by the source
// file (name|size) when the scan was of a real, named file; otherwise by a time
// window for this page (the unlinked bodies of one upload arrive together).
const NOTICE_DEDUPE_MS = 30_000;
const noticesShown = new Map<string, number>();

/** Notices on screen: at most one failed scan, and one per blocked upload (the newest MAX_BLOCKED_NOTICES). */
let notices: Array<{ kind: 'failed' | 'blocked'; seq: number; element: React.ReactElement }> = [];
let noticeSeq = 0;
const MAX_BLOCKED_NOTICES = 3;

function addNotice(kind: 'failed' | 'blocked', props: Omit<React.ComponentProps<typeof OverlayNotice>, 'onDismiss'>): void {
  const { host } = ensureShadowRoot();
  if (hiddenByPage(host)) host.style.cssText = HOST_SHOWN;
  const draw = (): void =>
    noticeRoot?.render(React.createElement(NoticeStack, null, notices.map((n) => n.element)));
  const seq = ++noticeSeq;
  const onDismiss = (): void => {
    notices = notices.filter((n) => n.seq !== seq);
    draw();
  };
  const element = React.createElement(OverlayNotice, { ...props, key: `tg-notice-${seq}`, onDismiss });
  const same = notices.filter((n) => n.kind === kind);
  const drop = same.slice(0, Math.max(0, same.length - (kind === 'failed' ? 0 : MAX_BLOCKED_NOTICES - 1)));
  notices = [...notices.filter((n) => !drop.includes(n)), { kind, seq, element }];
  draw();
}

/** An upload was blocked although the user chose nothing: say so, and stay until closed. */
function showBlockedNotice(reason: BlockedReason, meta: ScanMeta, filename: string, theme: Theme): void {
  if (reason === 'hidden') ensureShadowRoot().host.style.cssText = HOST_SHOWN;
  addNotice('blocked', {
    filename: meta.named ? filename : null,
    reason: null,
    partial: false,
    message: BLOCKED_NOTICES[reason],
    stays: true,
    theme,
  });
}

function showScanNotice(
  code: string | undefined,
  meta: ScanMeta,
  filename: string,
  size: number,
  theme: Theme,
): void {
  if (!isNoticeCode(code)) return;
  const dedupeKey = meta.named ? `file|${filename}|${size}` : 'unlinked';
  const now = Date.now();
  const last = noticesShown.get(dedupeKey);
  if (last !== undefined && now - last < NOTICE_DEDUPE_MS) return;
  noticesShown.set(dedupeKey, now);
  for (const [k, at] of noticesShown) if (now - at >= NOTICE_DEDUPE_MS) noticesShown.delete(k);

  addNotice('failed', {
    filename: meta.named ? filename : null,
    reason: code !== undefined ? (NOTICE_REASONS[code] ?? null) : null,
    partial: meta.partial,
    message: code === 'TIMEOUT' ? NOTICE_TIMEOUT : null, // owner wording: one sentence
    theme,
  });
}

const DEFAULT_META: ScanMeta = { origin: 'upload', named: true, partial: false };

/** The gate's meta crosses a page-observable channel: keep only well-typed fields. */
function normalizeMeta(meta: unknown): ScanMeta {
  if (typeof meta !== 'object' || meta === null) return DEFAULT_META;
  const m = meta as Record<string, unknown>;
  return {
    origin: m.origin === 'pick' ? 'pick' : 'upload',
    named: m.named !== false,
    partial: m.partial === true,
  };
}

/** Most files a conflict card lists (the picked registry holds at most 10). */
const MAX_CONFLICT_FILES = 10;

// ── bridge core ──────────────────────────────────────────────────────────────

async function startBridge(): Promise<void> {
  // Idempotent: a host enabled at runtime is injected into open tabs via
  // chrome.scripting on top of the document_end match, so startBridge can run
  // twice. A second bridge would spawn a duplicate worker + overlay host.
  const w = window as Window & { __trapguardBridge?: boolean };
  if (w.__trapguardBridge) return;
  w.__trapguardBridge = true;

  const nonce = crypto.randomUUID();
  // Canonical (www-stripped) so per-site toggles + the verified badge key off the
  // same host the settings UI shows — see canonicalHost().
  const host = canonicalHost(window.location.hostname);
  let verifiedRecorded = false; // record this host as "protection verified" once

  // ── consent (Session 33): nothing is read, scanned or recorded unless it is 'granted' ─────────────────────────
  // null = the first read is still in flight. A request that arrives meanwhile WAITS for it (`consentRead`): it is
  // never answered, and never answered `clean`, before the bridge knows. A failed read counts as no consent.
  let consent: ConsentState | null = null;
  const consentRead: Promise<ConsentState> = readConsent().then((state) => {
    consent ??= state; // a storage event that came first is newer than this read
    return consent;
  });
  /** Set when everything below the engine probe exists: an early storage event must not touch it before. */
  let coreReady = false;
  let abortForConsent: () => void = () => undefined;

  // The first gate-config goes out BEFORE the engine probe (which can take 1.5 s on a page whose CSP blocks the
  // worker), so the gate leaves its 'unknown' state in milliseconds. Hoisted: pushGateConfig is declared below.
  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (event.source === window && isCrossWorldMessage(event.data) && event.data.kind === 'gate-hello') void pushGateConfig();
  });
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[CONSENT_KEY]) return;
    consent = parseConsent(changes[CONSENT_KEY].newValue);
    void pushGateConfig();
    if (coreReady && consent !== 'granted') abortForConsent();
  });
  void pushGateConfig();

  // Prefer the in-page Worker (fastest, no message round-trip). If the host
  // page's CSP forbids blob: workers — `worker-src 'self'`, `child-src`, or a
  // `default-src` without blob:, which is what Google properties ship — the
  // worker either throws or is constructed dead, so we PROBE it and fail over
  // to the background service worker. Previously this path returned early,
  // leaving the gate with no bridge at all: every upload on such a site failed
  // open silently while the UI still claimed the site was protected.
  let worker: Worker | null = null;
  try {
    const candidate = await spawnEngineWorker();
    if (await engineAnswers(candidate, ENGINE_PROBE_MS)) {
      worker = candidate;
    } else {
      candidate.terminate();
    }
  } catch {
    worker = null;
  }
  if (worker === null) {
    console.debug(
      '[TrapGuard] in-page engine blocked (page CSP) → scanning via the extension background',
    );
  }

  // id → { origin, filename, size, meta } for gate's pending scan. We hold
  // infected ones until the user decides; filename feeds the (metadata-only)
  // scan history; meta words the passive failure notice.
  interface Inflight {
    origin: string;
    filename: string;
    size: number;
    meta: ScanMeta;
    /** Read again only to tell this file from another (contentIdentity), when it has findings. */
    file: File;
    /** What the scan found so far, in case it never finishes. */
    found: FoundSoFar;
  }
  // Each scan ends exactly once — result, failure, or the SCAN deadline
  // (src/scanDeadline.ts). After that, a late engine result finds nothing here
  // and changes nothing: no card, no history row, no verdict.
  const inflight = new PendingScans<Inflight>();

  // Size → when a file of that size was last picked (its digest is not known yet; another file of the same size costs
  // at most one more question, never a release). The scan of a re-pick may end after the scan of the site's own copy,
  // so an answer is void from the moment of the pick, not from the moment its card opens.
  const pickedAt = new Map<number, number>();

  // Automatic recovery (src/engineRoute.ts): after a timeout on the in-page
  // Worker, NEW scans in this tab go to the background engine; the Worker is
  // terminated once none of its scans is still running.
  const route = new EngineRoute(worker !== null);

  /** Bookkeeping when a scan ends (result, failure or deadline). */
  function scanEnded(id: string, timedOut: boolean): void {
    const wasRetired = route.pageRetired;
    const terminate = route.ended(id, timedOut);
    if (!wasRetired && route.pageRetired) {
      console.debug('[TrapGuard] in-page engine timed out → new scans in this tab go to the extension background');
    }
    if (terminate && worker !== null) {
      worker.terminate();
      worker = null;
      console.debug('[TrapGuard] in-page engine terminated (no scan left in it)');
    }
  }

  // History: metadata only, local-only (see history.ts). A body with no
  // filename (a raw upload request the gate could not link to a picked file) is
  // still scanned, but recorded as an UNNAMED request — never counted as one of
  // the user's files.
  function recordHistory(pending: Inflight, report: Report): void {
    if (consent !== 'granted') return; // nothing is recorded without consent (or after it was withdrawn)
    void appendHistory(entryFromReport(pending.filename, report, { unnamed: !pending.meta.named }));
  }

  // The engine never answered (worker crash, background transport failure).
  // Like every scan failure (D1): release, ONE passive notice, and a history
  // row that says the file was not checked.
  function failInflight(id: string, pending: Inflight): void {
    if (holdWhatWasFound(id, pending)) return;
    recordHistory(pending, internalErrorReport(baseFileInfo(pending.filename, pending.size)));
    sendVerdictToGate(id, 'error', pending.origin);
    void getTheme()
      .catch((): Theme => 'dark')
      .then((theme) => showScanNotice('INTERNAL', pending.meta, pending.filename, pending.size, theme));
  }

  // No engine result within SCAN_DEADLINE_MS (transfer included). D1, once:
  // release, ONE "not finished in time" notice, ONE "לא נבדק" row. The scan's
  // resources were already released by PendingScans (e.g. the transfer Port).
  function timeoutInflight(id: string, pending: Inflight): void {
    scanEnded(id, true);
    if (holdWhatWasFound(id, pending)) return;
    recordHistory(pending, timeoutReport(baseFileInfo(pending.filename, pending.size)));
    sendVerdictToGate(id, 'error', pending.origin);
    void getTheme()
      .catch((): Theme => 'dark')
      .then((theme) => showScanNotice('TIMEOUT', pending.meta, pending.filename, pending.size, theme));
  }

  // The scan ended without a report, but it had already found something: the
  // user decides on that (marked partial) instead of the file being released.
  function holdWhatWasFound(id: string, pending: Inflight): boolean {
    const report = pending.found.report(baseFileInfo(pending.filename, pending.size));
    if (report === null) return false;
    recordHistory(pending, report);
    holdForUser(id, pending, report);
    return true;
  }

  // Findings are about to be put to the user: tell the gate to
  // stop its fail-open deadline for this request (see ScanHold).
  function sendHoldToGate(id: string, targetOrigin: string): void {
    const hold: ScanHold = { channel: TG_CHANNEL, kind: 'scan-hold', nonce, id };
    window.postMessage(hold, targetOrigin);
  }

  function sendVerdictToGate(
    id: string,
    verdict: import('../src/engine/verdict').Verdict,
    targetOrigin: string,
    reason = '',
  ): void {
    const scanVerdict: ScanVerdict = {
      channel: TG_CHANNEL,
      kind: 'scan-verdict',
      nonce,
      id,
      verdict,
      reason,
    };
    window.postMessage(scanVerdict, targetOrigin);
  }

  // ── gate-config: tell the MAIN-world gate whether to intercept here ──────────
  async function pushGateConfig(): Promise<void> {
    const { paused, enabled } = await readGateState();
    const state = consent ?? (await consentRead);
    const active = isGateActive(host, paused, enabled, state);
    const cfg: GateConfig = { channel: TG_CHANNEL, kind: 'gate-config', nonce, active };
    if (state !== 'granted') cfg.reason = 'consent';
    window.postMessage(cfg, window.location.origin);
  }

  // Re-push whenever the pause flag (local) or the per-host enable map (sync) changes. (Consent: listener above.)
  browser.storage.onChanged.addListener((changes, area) => {
    if ((area === 'local' && changes[PAUSE_KEY]) || (area === 'sync' && changes[SITES_ENABLED_KEY])) {
      void pushGateConfig();
    }
  });

  // A dead/crashed worker can never answer: flush every in-flight scan as
  // 'error' (non-blocking → fail open) so uploads resolve immediately instead
  // of hanging until the gate's scan timeout. scan() already catches its own
  // exceptions (INTERNAL report); this only fires on uncaught worker errors.
  // Only the Worker's OWN scans: after a recovery, background scans run in the
  // same tab and must not be failed by the Worker.
  worker?.addEventListener('error', () => {
    for (const id of route.pageIds) {
      const pending = inflight.take(id);
      scanEnded(id, false);
      if (pending !== undefined) failInflight(id, pending);
    }
  });

  // Shared by BOTH engine hosts: the in-page Worker and the background
  // fallback produce the identical {id, verdict, report} triple.
  function onEngineReport(message: ReportMessage): void {
    const { id, verdict, report } = message;
    const pending = inflight.take(id);
    if (pending === undefined) return; // already ended (deadline / failure): a late result changes nothing
    scanEnded(id, false);
    // Consent was withdrawn while this scan ran: no card, no history row. A threat blocks, anything else is released
    // as NOT SCANNED (never as clean).
    if (consent !== 'granted') {
      // `found` also counts what the same scan sent ahead of a failure: a threat is never released by an error.
      const foundEarlier = pending.found.report(baseFileInfo(pending.filename, pending.size)) !== null;
      finishAfterWithdrawal(id, pending, verdict === 'infected' || verdict === 'review' || foundEarlier);
      return;
    }

    // A failure never buries what the same scan had found (a red or yellow finding sent ahead of it).
    if (verdict === 'error' && holdWhatWasFound(id, pending)) return;
    recordHistory(pending, report);

    // D1: EVERY scan failure releases the upload at once (fail-open) and gets
    // ONE passive notice — no hold, no buttons. The engine cannot open a
    // fragment of a file, so an error is never proof the user's file is bad.
    if (verdict === 'error') {
      sendVerdictToGate(id, 'error', pending.origin);
      void getTheme()
        .catch((): Theme => 'dark')
        .then((theme) => showScanNotice(report.error?.code, pending.meta, pending.filename, pending.size, theme));
      return;
    }

    if (verdict !== 'infected' && verdict !== 'review') {
      // Clean / unscannable: relay immediately.
      sendVerdictToGate(id, verdict, pending.origin);
      return;
    }
    holdForUser(id, pending, report);
  }

  // Trap or hidden text, in time → the scan deadline is over; the gate now waits
  // for the USER and may no longer release the file on its own. Nothing here may
  // swallow the card: the theme defaults to dark on error, and a file that
  // cannot be hashed simply gets a card of its own.
  function holdForUser(id: string, pending: Inflight, report: Report): void {
    if (consent !== 'granted') {
      finishAfterWithdrawal(id, pending, true);
      return;
    }
    sendHoldToGate(id, pending.origin);
    const level = report.verdict === 'infected' ? 'red' : 'yellow';
    const shown = [level, report.threats.length, report.hidden?.length ?? 0, report.partial === true].join('|');
    const unnamed = !pending.meta.named;
    const Card = level === 'red' ? OverlayCard : ReviewCard;
    void Promise.all([getTheme().catch((): Theme => 'dark'), contentIdentity(pending.file, shown)]).then(([theme, identity]) => {
      if (consent !== 'granted') {
        finishAfterWithdrawal(id, pending, true); // withdrawn while the file was being hashed
        return;
      }
      cards.add({
        level,
        identity,
        since: pickedAt.get(pending.size) ?? 0,
        view: (h) => React.createElement(Card, { ...h, report, theme, unnamed }),
        hold: () => sendHoldToGate(id, pending.origin),
        // Block → 'infected' (the only verdict the gate blocks on).
        block: () => sendVerdictToGate(id, 'infected', pending.origin),
        allow: () => sendVerdictToGate(id, 'clean', pending.origin),
        blockedUnasked: (reason) => showBlockedNotice(reason, pending.meta, pending.filename, theme),
      });
    });
  }

  worker?.addEventListener('message', (event: MessageEvent<WorkerOutbound>) => {
    const data = event.data;
    if (data?.type === 'pong') {
      console.debug('[TrapGuard] engine worker alive:', data);
      return;
    }
    if (data?.type === 'found') {
      inflight.get(data.id)?.found.add(data);
      return;
    }
    if (data?.type === 'report') onEngineReport(data);
  });

  /** Fallback scan path: hand the bytes to the background engine. */
  async function scanViaBackground(id: string, file: File): Promise<void> {
    // Size guard BEFORE the bytes are read into this page's memory: the engine
    // would refuse the file anyway, with the same limit and boundary
    // (exceedsScanLimit), so answer with its own OVERSIZED report here instead
    // of buffering and base64-encoding tens of MB first. Same report → the same
    // "הקובץ גדול מדי" notice and ONE history row, whichever engine host runs.
    if (exceedsScanLimit(file.size)) {
      onEngineReport({
        type: 'report',
        id,
        verdict: 'error',
        report: oversizedReport(baseFileInfo(file.name, file.size)),
      });
      return;
    }
    try {
      // Chunked over a Port (src/remoteTransfer.ts): one runtime message is
      // capped at 64 MiB, which base64 of a 48–50 MiB file exceeds. The engine
      // still receives the whole file, once; a broken transfer rejects here.
      // The scan deadline aborts the transfer: the Port closes and the
      // background drops whatever it holds.
      const abort = new AbortController();
      inflight.onCancel(id, () => abort.abort());
      const port = browser.runtime.connect({ name: REMOTE_SCAN_PORT });
      const res = await sendFileForScan(port, file, TRANSFER_CHUNK_BYTES, abort.signal, (found) =>
        inflight.get(id)?.found.add(found),
      );
      onEngineReport({ type: 'report', id, verdict: res.verdict, report: res.report });
    } catch {
      // Fail OPEN (D1: "לא נבדק") — never hang the gate, never call it clean.
      // Already ended by the deadline → nothing more to do.
      const pending = inflight.take(id);
      if (pending === undefined) return;
      scanEnded(id, false);
      failInflight(id, pending);
    }
  }

  const announce = (): void => {
    const hello: BridgeHello = { channel: TG_CHANNEL, kind: 'bridge-hello', nonce };
    window.postMessage(hello, window.location.origin);
    void pushGateConfig();
  };

  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (event.source !== window) return;
    if (!isCrossWorldMessage(event.data)) return;
    const msg = event.data;

    if (msg.kind === 'gate-hello') {
      announce();
      return;
    }

    if (msg.kind === 'conflict-request') {
      if (msg.nonce !== nonce) return;
      // D3: no scan, no history row — the files were already scanned. Hold the
      // request for the user; every path out of the card except "allow" blocks.
      const origin = event.origin || window.location.origin;
      const id = msg.id;
      if (!Array.isArray(msg.files) || msg.files.length < 2) return;
      const files = msg.files
        .slice(0, MAX_CONFLICT_FILES)
        .map((f: unknown) => {
          const r = (typeof f === 'object' && f !== null ? f : {}) as Record<string, unknown>;
          return { name: String(r.name ?? ''), blocked: r.blocked === true };
        });
      void getTheme()
        .catch((): Theme => 'dark')
        .then((theme) => {
          cards.add({
            level: 'red',
            identity: null, // asked once per set of files by the gate itself
            since: 0,
            view: (h) => React.createElement(ConflictCard, { ...h, files, theme }),
            hold: () => sendHoldToGate(id, origin),
            block: () => sendVerdictToGate(id, 'infected', origin),
            allow: () => sendVerdictToGate(id, 'clean', origin),
            blockedUnasked: (reason) => showBlockedNotice(reason, { origin: 'upload', named: true, partial: false }, files[0]?.name ?? '', theme),
          });
        });
      return;
    }

    if (msg.kind === 'consent-nudge') {
      if (msg.nonce !== nonce) return;
      void showConsentNudge();
      return;
    }

    if (msg.kind === 'scan-request') {
      if (msg.nonce !== nonce) return;
      void startScan(msg, event.origin || window.location.origin);
    }
  });

  /**
   * A file arrives. Consent comes first: while it is still being read the request WAITS; without a current 'granted'
   * the file is not touched and the answer is `error` with NO_CONSENT (released, never `clean`, no history row, no
   * "לא נבדק" row: this is not a scan failure).
   */
  async function startScan(msg: ScanRequest, origin: string): Promise<void> {
    const first = consent ?? (await consentRead);
    if ((consent ?? first) !== 'granted') {
      sendVerdictToGate(msg.id, 'error', origin, REASON_NO_CONSENT);
      return;
    }
    // The gate captured a file on this host → protection is provably wired.
    // Record it once (metadata only) so the options page can badge the site.
    if (!verifiedRecorded) {
      verifiedRecorded = true;
      void recordVerifiedSite(host);
    }
    const engine: EngineHost = worker !== null ? route.next : 'background';
    const meta = normalizeMeta(msg.meta);
    if (meta.origin === 'pick') pickedAt.set(msg.file.size, performance.now());
    inflight.start(
      msg.id,
      {
        origin,
        filename: msg.file.name,
        size: msg.file.size,
        meta,
        file: msg.file,
        found: new FoundSoFar(),
      },
      (pending) => timeoutInflight(msg.id, pending),
    );
    route.started(msg.id, engine);
    if (engine === 'page' && worker !== null) {
      const scan: WorkerInbound = { type: 'scan', id: msg.id, file: msg.file };
      worker.postMessage(scan);
    } else {
      void scanViaBackground(msg.id, msg.file);
    }
  }

  // ── consent withdrawn ──────────────────────────────────────────────────────
  // A scan that ends after the user withdrew consent leaves no trace: no card, no history row. If it had found
  // something (or a card was open) the upload is BLOCKED, with a notice: a found threat ends only in the user's choice
  // or in BLOCK, and withdrawing is not that choice. Otherwise it is released as NOT SCANNED, with a notice, never as
  // clean.
  function finishAfterWithdrawal(id: string, pending: Inflight, found: boolean): void {
    // The verdict goes first and does not wait for the theme (the gate holds the upload); the notice follows.
    if (found) sendVerdictToGate(id, 'infected', pending.origin);
    else sendVerdictToGate(id, 'error', pending.origin, REASON_CONSENT_WITHDRAWN);
    void getTheme()
      .catch((): Theme => 'dark')
      .then((theme) => {
        if (found) showBlockedNotice('consent-withdrawn', pending.meta, pending.filename, theme);
        else addNotice('failed', { filename: null, reason: null, partial: false, message: NOTICE_CONSENT_WITHDRAWN, theme });
      });
  }

  abortForConsent = (): void => {
    // Every scan still running: stop its engine work and answer now.
    const ended = inflight.expireAll();
    const hadPageScan = ended.some(([id]) => route.pageIds.includes(id));
    for (const [id, pending] of ended) {
      scanEnded(id, false);
      const found = pending.found.report(baseFileInfo(pending.filename, pending.size)) !== null;
      if (found) {
        sendVerdictToGate(id, 'infected', pending.origin);
      } else {
        sendVerdictToGate(id, 'error', pending.origin, REASON_CONSENT_WITHDRAWN);
      }
      void getTheme()
        .catch((): Theme => 'dark')
        .then((theme) => {
          if (found) showBlockedNotice('consent-withdrawn', pending.meta, pending.filename, theme);
          else addNotice('failed', { filename: null, reason: null, partial: false, message: NOTICE_CONSENT_WITHDRAWN, theme });
        });
    }
    if (hadPageScan && worker !== null) {
      worker.terminate(); // stop the in-page scan itself; later scans go to the background engine
      worker = null;
    }
    // Cards that are open or waiting: block them all (their threats were found; withdrawing is not a choice).
    cards.blockAll('consent-withdrawn');
  };

  let consentNudgeShown = false;
  /** The first file pick in this tab while TrapGuard is off for lack of consent: say so, once. */
  async function showConsentNudge(): Promise<void> {
    if (consentNudgeShown) return;
    const state = consent ?? (await consentRead);
    if (state === 'granted') return;
    consentNudgeShown = true;
    const theme = await getTheme().catch((): Theme => 'dark');
    addNotice('failed', {
      filename: null,
      reason: null,
      partial: false,
      message: NOTICE_NO_CONSENT,
      action: { label: NOTICE_NO_CONSENT_ACTION, onClick: () => void browser.runtime.sendMessage({ type: OPEN_OPTIONS_MESSAGE }) },
      theme,
    });
  }

  coreReady = true;
  announce();

  console.debug(
    `[TrapGuard ${__TG_BUILD__}] bridge ready (isolated world) on ${host}: relay + overlay + ` +
      `gate-config armed; engine=${
        worker !== null ? 'in-page worker' : 'background (page CSP blocks blob workers)'
      }`,
  );
}

export default defineContentScript({
  matches: [...SUPPORTED_MATCHES],
  main() {
    void startBridge();
  },
});
