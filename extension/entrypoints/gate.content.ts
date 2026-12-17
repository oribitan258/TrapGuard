import { SUPPORTED_MATCHES } from '../src/sites';
import { shouldBlock, type Verdict } from '../src/engine/verdict';
import {
  sniffUploadName,
  isDocumentBytes,
  isScannableUpload,
  FILE_SINK_MIN_BYTES,
} from '../src/sniff';
import {
  TG_CHANNEL,
  isCrossWorldMessage,
  type ScanRequest,
  type ScanMeta,
  type ConflictRequest,
  type ConsentNudge,
  type GateHello,
  isUnscannedReason,
} from '../src/protocol';
import { ConfigGate, bodyLooksLikeFile, requestLooksLikeFile } from '../src/gateConfig';
import {
  installSliceProvenance,
  makeRangeReader,
  PickedRegistry,
  findMatches,
  parseContentRange,
  MIN_CONTENT_MATCH_BYTES,
  SEARCH_BUDGET_MS,
  type ContentMatch,
  type RangeEvidence,
} from '../src/provenance';
import { GATE_SCAN_TIMEOUT_MS, HOLD_FALLBACK_MS, createVerdictWait } from '../src/scanDeadline';

// ── gate ──────────────────────────────────────────────────────────────────
// MAIN-world content script, injected at document_start (before the page's own
// scripts run) so it can monkeypatch window.fetch + XMLHttpRequest.prototype.send
// AHEAD of any upload. When an upload-shaped request fires, the gate works out
// which SOURCE File the body belongs to, holds the request, gets that File's
// decision (via the bridge + engine), and:
//   • decision 'infected' → throw AbortError so the real request NEVER fires.
//   • anything else (incl. timeouts/errors) → release the original request.
//
// THE UNIT OF DECISION IS THE SOURCE FILE, NOT THE REQUEST BODY. A site that
// uploads in parts sends fragments; each fragment is linked to its source File
// (slice link, else a byte match against the recently picked Files — see
// src/provenance.ts) and takes THAT File's decision: no fragment scan, no extra
// card, no extra history row. A "block" lives on the File for its lifetime and
// covers every fragment and every retry (D2). Only a body that cannot be linked
// is scanned on its own, exactly as before.
//
// The gate blocks ONLY on an explicit 'infected' and fails OPEN otherwise — it
// must never brick a user's uploads (see shouldBlock()). One scoped exception:
// a body that matches several picked Files with DIFFERENT decisions (D3) is
// held for the user, and defaults to BLOCK — those bytes are identical to
// content the user blocked.
//
// MUST be injected via the manifest (CSP-exempt), never via a <script> tag —
// ChatGPT/Claude CSP would block injected tags.

const HANDSHAKE_TIMEOUT_MS = 3000;
// Last-resort deadline, only for a bridge that never answers at all: the bridge
// itself ends every scan within SCAN_DEADLINE_MS (25 s, TIMEOUT notice + "לא
// נבדק"), and for an engine-confirmed threat it sends ScanHold, after which
// this deadline no longer applies and the only fallback is BLOCK — a file is
// never released while its card is open (src/scanDeadline.ts). The D3 conflict
// request starts with this deadline and its own default, BLOCK; a hold (its card waits its turn) renews the wait.
const SCAN_TIMEOUT_MS = GATE_SCAN_TIMEOUT_MS;

// Document-ish MIME types we treat as scannable uploads. Empty type is allowed
// because presigned PUTs (ChatGPT step 2) frequently omit the content-type.
const DOC_MIME = /pdf|officedocument|msword|ms-powerpoint|text\/plain|text\/markdown|octet-stream/i;
function isDocumentMime(type: string): boolean {
  return type === '' ? true : DOC_MIME.test(type);
}

interface BlockDetail {
  name: string;
  type: string;
  size: number;
  verdict: Verdict;
  ts: number;
}

// Window markers the bridge handshake + E2E harness assert against. The block
// marker + 'trapguard:blocked' event are the ONLY on-demand signals the gate
// emits; the real Alert & Reveal overlay consumes a richer event in Phase 5.
interface GateWindow extends Window {
  __trapguardGate?: { phase: number; ready: boolean; build: string };
  __trapguardReady?: boolean;
  __trapguardLastBlock?: BlockDetail;
  __trapguardLastAllow?: { name: string; ts: number };
  // Last interception state pushed by the bridge (Phase 6) — for E2E assertions.
  __trapguardActive?: boolean;
}

/** What the request itself says about the body (never its content). */
interface UploadCtx {
  method: string;
  range: RangeEvidence;
  rangeHeader: string | null;
}

/** One body (or one FormData File) of an intercepted request. */
interface Part {
  body: Blob;
  /** Body shape, for the diagnostic log only. */
  kind: string;
  ctx: UploadCtx;
  /** Today's behaviour for a body that links to no source File. Returns block? */
  unlinked: () => Promise<boolean>;
}

type Link =
  | { kind: 'slice' | 'self' | 'content'; root: File; offset: number; searched: number }
  | { kind: 'multi'; roots: File[]; offset: number; searched: number }
  | { kind: 'unlinked'; searched: number };

function installGate(): void {
  const gw = window as GateWindow;

  // Idempotent: a host enabled at runtime is injected into open tabs via
  // chrome.scripting (registration.ts) on top of the document_start match, so
  // installGate can run twice. Never double-patch fetch/XHR/etc.
  if (gw.__trapguardGate) return;

  // Whether interception is active for this host: 'unknown' until the bridge's first gate-config, then 'on'
  // (consent granted, site enabled, not paused) or 'off'. In 'unknown' the gate reads no bytes and sends nothing:
  // only a request that LOOKS like a file by its metadata waits for the config (src/gateConfig.ts). The old default
  // of ON would have read files before the bridge could check the user's consent.
  const configGate = new ConfigGate(HANDSHAKE_TIMEOUT_MS);
  // Off because the user has not agreed: the first file pick in this tab tells the bridge (no file data).
  let offForConsent = false;
  let nudged = false;
  function nudgeBridge(): void {
    if (nudged || !offForConsent || nonce === null) return;
    nudged = true;
    const nudge: ConsentNudge = { channel: TG_CHANNEL, kind: 'consent-nudge', nonce };
    window.postMessage(nudge, window.location.origin);
  }

  // ── provenance (slice links + picked registry) ───────────────────────────
  // Installed before any page script runs, so every slice the page cuts from a
  // File remembers its source. The registry keeps File REFERENCES only.
  const provenance = installSliceProvenance();
  const readRange = makeRangeReader(provenance.rawSlice);
  const picked = new PickedRegistry(readRange);

  // ── cross-world handshake state ──────────────────────────────────────────
  let nonce: string | null = null;
  let resolveNonce: ((n: string) => void) | null = null;
  const noncePromise = new Promise<string>((resolve) => {
    resolveNonce = resolve;
  });
  const pendingScans = new Map<string, (verdict: Verdict) => void>();
  // scan-request id → "forget this File's decision" (see the scan-verdict handler).
  const unscannedHooks = new Map<string, () => void>();
  // scan-request id → "the user is being asked" (ScanHold).
  const pendingHolds = new Map<string, () => void>();

  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (event.source !== window) return;
    if (!isCrossWorldMessage(event.data)) return;
    const msg = event.data;

    if (msg.kind === 'bridge-hello') {
      if (nonce === null) {
        nonce = msg.nonce;
        gw.__trapguardReady = true;
        resolveNonce?.(msg.nonce);
      }
      return;
    }

    if (msg.kind === 'gate-config') {
      if (nonce !== null && msg.nonce !== nonce) return;
      offForConsent = !msg.active && msg.reason === 'consent';
      configGate.apply(msg.active);
      gw.__trapguardActive = msg.active;
      return;
    }

    if (msg.kind === 'scan-hold') {
      if (nonce !== null && msg.nonce !== nonce) return;
      pendingHolds.get(msg.id)?.();
      return;
    }

    if (msg.kind === 'scan-verdict') {
      if (nonce !== null && msg.nonce !== nonce) return;
      // A file that was NOT scanned (no consent, or consent withdrawn mid-scan) is released but is no verdict on the
      // file: its decision is forgotten, so agreeing later scans the same File afresh.
      if (isUnscannedReason(msg.reason)) unscannedHooks.get(msg.id)?.();
      unscannedHooks.delete(msg.id);
      const settle = pendingScans.get(msg.id);
      if (settle) {
        pendingScans.delete(msg.id);
        settle(msg.verdict);
      }
    }
  });

  // Prompt the bridge to (re)announce its nonce in case it came up first.
  const gateHello: GateHello = { channel: TG_CHANNEL, kind: 'gate-hello' };
  window.postMessage(gateHello, window.location.origin);

  // ── non-document skip (name-hinted, CONTENT-confirmed) ────────────────────
  // A photo / screen recording / voice note carries no honeypot surface, and
  // before the engine's binary guard, scanning one produced the zero-width false
  // positive that alarmed on nearly every image upload. Skipping those saves a
  // worker round-trip and a scan-history row.
  //
  // The extension alone must NEVER decide, though: a honeypot PDF named
  // `assignment.png` would then be skipped outright on a site that content-sniffs
  // and parses it anyway. So a denylisted name is only skipped once a 4-byte
  // magic peek confirms it is not a document container. That peek is the same
  // `isDocumentBytes` gate the raw-binary fetch/XHR path already uses.
  async function shouldScan(file: File): Promise<boolean> {
    if (file.size === 0) return false;
    if (isScannableUpload(file.name)) return true;
    try {
      return isDocumentBytes(await readRange(file, 0, 4)); // mis-named document → scan it after all
    } catch {
      return true; // can't read the peek → scan (fail toward protection)
    }
  }

  // ── decisions (one per File reference, for the File's lifetime — D2) ─────
  // The cached promise resolves to the USER's decision on an infected file
  // (the bridge answers 'infected' for block, 'clean' for allow), so a block
  // stays a block for every later part and retry of that same File. Only an
  // explicit re-pick creates a new File, and with it a new decision.
  const decisionCache = new WeakMap<File, Promise<Verdict>>();
  const settledDecision = new WeakMap<File, Verdict>();

  function decisionFor(file: File, meta: ScanMeta): Promise<Verdict> {
    let cached = decisionCache.get(file);
    if (cached === undefined) {
      // The returned promise must NEVER reject (fail-open doctrine): a rejection
      // would make patchedFetch reject with a non-AbortError, and would abandon
      // the XHR deferred-send path — silently DROPPING the upload (fail closed).
      // Any unexpected throw degrades to 'clean' (allow).
      const forget = (): void => {
        decisionCache.delete(file);
        settledDecision.delete(file);
      };
      const made: Promise<Verdict> = shouldScan(file)
        .then((yes): Promise<Verdict> | Verdict => (yes ? requestVerdict(file, meta, forget) : 'clean'))
        .catch((): Verdict => 'clean');
      cached = made;
      decisionCache.set(file, made);
      void made.then((v) => {
        if (decisionCache.get(file) === made) settledDecision.set(file, v);
      });
    }
    return cached;
  }

  async function requestVerdict(file: File, meta: ScanMeta, forget: () => void): Promise<Verdict> {
    const activeNonce = await withTimeout(noncePromise, HANDSHAKE_TIMEOUT_MS);
    if (activeNonce === null) return 'clean'; // bridge never came up → fail open
    const id = crypto.randomUUID();
    unscannedHooks.set(id, forget);
    // Fail-open deadline until the bridge says HOLD; then block-only.
    const wait = createVerdictWait();
    pendingScans.set(id, wait.settle);
    pendingHolds.set(id, wait.hold);
    void wait.promise.then(() => {
      pendingScans.delete(id);
      pendingHolds.delete(id);
      unscannedHooks.delete(id);
    });
    const request: ScanRequest = {
      channel: TG_CHANNEL,
      kind: 'scan-request',
      nonce: activeNonce,
      id,
      file,
      meta,
    };
    window.postMessage(request, window.location.origin);
    return wait.promise;
  }

  // ── D3: a body that matches several picked Files with different decisions ─
  // Never apply "the first match". Ask once per set of Files (a retry of the same
  // bytes reuses the answer); with no answer — no bridge, a timeout, the card
  // ignored — the default is BLOCK, because the bytes equal blocked content.
  const fileIds = new WeakMap<File, number>();
  let nextFileId = 1;
  const conflictDecisions = new Map<string, Promise<Verdict>>();
  const MAX_CONFLICT_DECISIONS = 64;

  function idOf(file: File): number {
    let id = fileIds.get(file);
    if (id === undefined) {
      id = nextFileId++;
      fileIds.set(file, id);
    }
    return id;
  }

  function conflictDecision(roots: File[], blocked: boolean[]): Promise<Verdict> {
    const key = roots.map(idOf).sort((a, b) => a - b).join(',');
    let cached = conflictDecisions.get(key);
    if (cached === undefined) {
      cached = requestConflict(roots, blocked).catch((): Verdict => 'infected');
      conflictDecisions.set(key, cached);
      // Bounded: drop the oldest answer (Map keeps insertion order).
      if (conflictDecisions.size > MAX_CONFLICT_DECISIONS) {
        const oldest = conflictDecisions.keys().next().value;
        if (oldest !== undefined) conflictDecisions.delete(oldest);
      }
    }
    return cached;
  }

  async function requestConflict(roots: File[], blocked: boolean[]): Promise<Verdict> {
    const activeNonce = await withTimeout(noncePromise, HANDSHAKE_TIMEOUT_MS);
    if (activeNonce === null) return 'infected'; // nobody to ask → block (D3 default)
    const id = crypto.randomUUID();
    return new Promise<Verdict>((resolve) => {
      let settled = false;
      const settle = (verdict: Verdict): void => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        pendingScans.delete(id);
        pendingHolds.delete(id);
        resolve(verdict);
      };
      // D3: default BLOCK. A hold from the bridge (the card waits its turn) starts the wait again, with the same end.
      const block = (): void => settle('infected');
      let timer = window.setTimeout(block, SCAN_TIMEOUT_MS);
      pendingScans.set(id, settle);
      pendingHolds.set(id, () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(block, HOLD_FALLBACK_MS);
      });
      const request: ConflictRequest = {
        channel: TG_CHANNEL,
        kind: 'conflict-request',
        nonce: activeNonce,
        id,
        files: roots.map((root, i) => ({ name: root.name, blocked: blocked[i] ?? true })),
      };
      window.postMessage(request, window.location.origin);
    });
  }

  function markBlocked(file: File, verdict: Verdict): void {
    const detail: BlockDetail = {
      name: file.name,
      type: file.type,
      size: file.size,
      verdict,
      ts: Date.now(),
    };
    gw.__trapguardLastBlock = detail;
    window.dispatchEvent(new CustomEvent<BlockDetail>('trapguard:blocked', { detail }));
  }

  /** Apply a decision to `file`: true = block. */
  function enforce(file: File, verdict: Verdict): boolean {
    if (shouldBlock(verdict)) {
      markBlocked(file, verdict);
      return true;
    }
    gw.__trapguardLastAllow = { name: file.name, ts: Date.now() };
    return false;
  }

  // ── linking a body to its source File ────────────────────────────────────
  // Skip the windowed search for a file whose decision is already known to
  // equal every matched file's decision: matching it could not change anything.
  function wantSearch(file: File, found: readonly ContentMatch[]): boolean {
    if (found.length === 0) return true;
    const mine = settledDecision.get(file);
    if (mine === undefined) return true;
    return !found.every((m) => {
      const theirs = settledDecision.get(m.file);
      return theirs !== undefined && shouldBlock(theirs) === shouldBlock(mine);
    });
  }

  async function resolveLink(part: Part): Promise<Link> {
    const body = part.body;
    const origin = provenance.originOf(body);
    if (origin !== undefined) {
      return { kind: 'slice', root: origin.root, offset: origin.offset, searched: 0 };
    }
    if (body instanceof File && (picked.has(body) || decisionCache.has(body))) {
      return { kind: 'self', root: body, offset: 0, searched: 0 };
    }
    if (picked.size === 0) return { kind: 'unlinked', searched: 0 };
    // Files with a BLOCK decision are searched first (stable sort keeps the
    // newest-first order otherwise): if the search budget runs out, it runs out
    // on files whose match could only have allowed the body.
    const isBlockedFile = (f: File): number => {
      const v = settledDecision.get(f);
      return v !== undefined && shouldBlock(v) ? 1 : 0;
    };
    const entries = (await picked.snapshot()).sort((a, b) => isBlockedFile(b.file) - isBlockedFile(a.file));
    const result = await findMatches(body, entries, {
      read: readRange,
      hintOffset: part.ctx.range.start,
      deadline: Date.now() + SEARCH_BUDGET_MS,
      wantSearch,
    });
    const roots: File[] = [];
    for (const m of result.matches) if (!roots.includes(m.file)) roots.push(m.file);
    const offset = result.matches[0]?.offset ?? 0;
    const [only] = roots;
    if (roots.length === 1 && only !== undefined) {
      return { kind: 'content', root: only, offset, searched: result.searched };
    }
    if (roots.length > 1) return { kind: 'multi', roots, offset, searched: result.searched };
    return { kind: 'unlinked', searched: result.searched };
  }

  // Diagnostic log: request SHAPE only — method, body kind, size, link, the
  // linked file's name, offset, Content-Range. Never content, never the URL
  // (presigned URLs carry credentials). This is how a live run proves which
  // request produced which scan-history row.
  function logUpload(part: Part, link: Link): void {
    const root =
      link.kind === 'unlinked'
        ? ''
        : link.kind === 'multi'
          ? ` roots=${link.roots.length}`
          : ` root=${JSON.stringify(link.root.name)} offset=${link.offset}`;
    const range = part.ctx.rangeHeader ? ` range=${JSON.stringify(part.ctx.rangeHeader)}` : '';
    console.debug(
      `[TrapGuard] upload method=${part.ctx.method} body=${part.kind} size=${part.body.size} ` +
        `link=${link.kind}${root}${range} searched=${link.searched}`,
    );
  }

  /** Decide one body: true = block. Never throws (fails open). */
  async function guardPart(part: Part): Promise<boolean> {
    try {
      const link = await resolveLink(part);
      // Logged BEFORE the decision, so a request held for the user shows up.
      logUpload(part, link);
      if (link.kind === 'unlinked') return await part.unlinked();
      // A linked body that starts INSIDE its root but is itself a document (a
      // file stored in a container the user picked) is ALSO scanned on its own:
      // the root's decision does not speak for a nested document.
      if (link.offset > 0 && isDocumentBytes(await readRange(part.body, 0, 4)) && (await part.unlinked())) {
        return true;
      }
      const roots = link.kind === 'multi' ? link.roots : [link.root];
      const partial = part.ctx.range.partial || roots.some((r) => part.body.size < r.size);
      const meta: ScanMeta = { origin: 'upload', named: true, partial };
      const verdicts = await Promise.all(roots.map((r) => decisionFor(r, meta)));
      const blocked = verdicts.map(shouldBlock);
      const [first] = roots;
      const [firstVerdict] = verdicts;
      if (first === undefined || firstVerdict === undefined) return false;
      if (blocked.every((b) => b === blocked[0])) {
        if (blocked[0]) console.debug(`[TrapGuard] blocked root=${JSON.stringify(first.name)}`);
        return enforce(first, firstVerdict);
      }
      // D3: same bytes, different decisions → ask; default BLOCK.
      console.debug(`[TrapGuard] ambiguous roots=${roots.length} → asking the user`);
      const verdict = await conflictDecision(roots, blocked);
      const block = shouldBlock(verdict);
      if (block) markBlocked(roots[blocked.indexOf(true)] ?? first, verdict);
      return block;
    } catch {
      return false; // fail OPEN
    }
  }

  async function guardParts(parts: readonly Part[]): Promise<boolean> {
    for (const part of parts) if (await guardPart(part)) return true;
    return false;
  }

  // ── today's behaviour for an UNLINKED body ────────────────────────────────
  async function scanNamedFile(file: File, ctx: UploadCtx): Promise<boolean> {
    const verdict = await decisionFor(file, {
      origin: 'upload',
      named: true,
      partial: ctx.range.partial,
    });
    return enforce(file, verdict);
  }

  // A raw PUT body with no filename (the presigned-blob shape).
  async function scanRawPut(blob: Blob, ctx: UploadCtx): Promise<boolean> {
    const file = new File([blob], 'upload.bin', { type: blob.type });
    const verdict = await decisionFor(file, {
      origin: 'upload',
      named: false,
      partial: ctx.range.partial,
    });
    return enforce(file, verdict);
  }

  // A raw binary body (resumable uploads, alt sinks). On the hot fetch/XHR path
  // only POSITIVELY-identified documents (PDF/OOXML) are scanned; the alt-sinks
  // scan everything file-shaped.
  async function scanUnlinkedBlob(blob: Blob, documentsOnly: boolean, ctx: UploadCtx): Promise<boolean> {
    try {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (documentsOnly && !isDocumentBytes(bytes)) return false;
      const file = new File([blob], sniffUploadName(bytes), {
        type: blob.type || 'application/octet-stream',
      });
      const verdict = await decisionFor(file, {
        origin: 'upload',
        named: false,
        partial: ctx.range.partial,
      });
      if (shouldBlock(verdict)) {
        markBlocked(file, verdict);
        return true;
      }
    } catch {
      /* any extraction/scan error → fail OPEN (treat as not-infected) */
    }
    return false;
  }

  // ── body → parts ──────────────────────────────────────────────────────────
  // A "binary string" body: some sites (observed on Gemini's resumable upload —
  // POST .../upload?upload_id=...&upload_protocol=resumable, content-type
  // application/x-www-form-urlencoded) call XHR send() with the raw file bytes
  // encoded as a JS STRING (one char code = one byte) instead of a Blob/
  // ArrayBuffer. Ordinary strings are never SCANNED — the overwhelming majority
  // of string bodies are JSON/text/RPC — so a string is scanned only when its
  // first 4 bytes POSITIVELY match a document magic number.
  function binaryStringDocument(str: string): Blob | null {
    if (str.length < FILE_SINK_MIN_BYTES) return null;
    const peek = new Uint8Array(4);
    for (let i = 0; i < 4; i++) peek[i] = str.charCodeAt(i) & 0xff;
    if (!isDocumentBytes(peek)) return null;
    return stringBytes(str);
  }

  function stringBytes(str: string): Blob {
    const bytes = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i) & 0xff;
    return new Blob([bytes]);
  }

  // A binary string that is NOT a document start (a later part of a file) is
  // only ever byte-MATCHED against picked files, never scanned. Cheap shape
  // check first: every char ≤ 0xFF (Hebrew/Unicode JSON is excluded) and real
  // binary evidence — a raw C0 control byte (JSON.stringify always escapes
  // those) or a high-byte DENSITY no Latin-1 text reaches. A single accented
  // letter or NBSP in an ordinary JSON/text body must never hold the request
  // for a byte search.
  function binaryStringPart(str: string): Blob | null {
    if (str.length < MIN_CONTENT_MATCH_BYTES || picked.size === 0) return null;
    const n = Math.min(str.length, 4096);
    let control = false;
    let high = 0;
    for (let i = 0; i < n; i++) {
      const c = str.charCodeAt(i);
      if (c > 0xff) return null;
      if (c >= 0x80) high++;
      else if (c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) control = true;
    }
    return control || high * 4 >= n ? stringBytes(str) : null;
  }

  function viewBlob(data: ArrayBuffer | ArrayBufferView): Blob {
    return data instanceof ArrayBuffer ? new Blob([data]) : new Blob([data as BlobPart]);
  }

  function named(file: File, kind: string, ctx: UploadCtx): Part {
    return { body: file, kind, ctx, unlinked: () => scanNamedFile(file, ctx) };
  }

  function matchOnly(body: Blob, kind: string, ctx: UploadCtx): Part {
    return { body, kind, ctx, unlinked: async () => false };
  }

  /**
   * Split a request body into the parts the gate must decide. `generic` picks
   * the unlinked-raw-binary policy: 'documents' on fetch/XHR, 'all' on the
   * alt sinks. Synchronous, so the XHR fast path stays synchronous.
   */
  function partsFromBody(body: unknown, ctx: UploadCtx, generic: 'documents' | 'all'): Part[] {
    const docsOnly = generic === 'documents';
    if (body instanceof FormData) {
      // NAME-BLIND: every File in the body is a candidate (shouldScan decides).
      const out: Part[] = [];
      for (const value of body.values()) {
        if (value instanceof File && value.size > 0) out.push(named(value, 'FormData:File', ctx));
      }
      return out;
    }
    if (body instanceof File) return body.size > 0 ? [named(body, 'File', ctx)] : [];
    if (body instanceof Blob) {
      if (body.size === 0) return [];
      // Raw Blob with no filename — the PUT-presigned-blob shape (ChatGPT step 2).
      if (ctx.method === 'PUT' && isDocumentMime(body.type)) {
        return [{ body, kind: 'Blob', ctx, unlinked: () => scanRawPut(body, ctx) }];
      }
      if (body.size >= FILE_SINK_MIN_BYTES) {
        return [{ body, kind: 'Blob', ctx, unlinked: () => scanUnlinkedBlob(body, docsOnly, ctx) }];
      }
      // A small part (e.g. the last slice) still takes its source File's decision.
      if (provenance.originOf(body) !== undefined || picked.expectsTail(body.size)) {
        return [matchOnly(body, 'Blob', ctx)];
      }
      return [];
    }
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
      const size = body.byteLength;
      if (size >= FILE_SINK_MIN_BYTES) {
        const blob = viewBlob(body);
        return [{ body: blob, kind: 'ArrayBuffer', ctx, unlinked: () => scanUnlinkedBlob(blob, docsOnly, ctx) }];
      }
      if (size > 0 && picked.expectsTail(size)) return [matchOnly(viewBlob(body), 'ArrayBuffer', ctx)];
      return [];
    }
    if (typeof body === 'string') {
      const doc = binaryStringDocument(body);
      if (doc) return [{ body: doc, kind: 'string', ctx, unlinked: () => scanUnlinkedBlob(doc, docsOnly, ctx) }];
      const part = binaryStringPart(body);
      return part ? [matchOnly(part, 'string', ctx)] : [];
    }
    return []; // URLSearchParams / ReadableStream / null → nothing to decide
  }

  async function partsFromRequest(req: Request, ctx: UploadCtx): Promise<Part[]> {
    const contentType = req.headers.get('content-type') ?? '';
    if (contentType.includes('multipart/form-data')) {
      const form = await req.clone().formData(); // never consume the caller's body
      return partsFromBody(form, ctx, 'documents').map((p) => ({ ...p, kind: `Request:${p.kind}` }));
    }
    if (ctx.method === 'PUT' && isDocumentMime(contentType)) {
      const blob = await req.clone().blob();
      return blob.size > 0
        ? [{ body: blob, kind: 'Request', ctx, unlinked: () => scanRawPut(blob, ctx) }]
        : [];
    }
    // Generic: only a binary/unknown content-type (skip JSON/text/multipart).
    // NOT excluding x-www-form-urlencoded: that's exactly the header Gemini's
    // resumable upload sends alongside a raw-binary body. The unlinked scan
    // still gates on the actual bytes (isDocumentBytes).
    if (/json|text\/|multipart/i.test(contentType)) return [];
    const blob = await req.clone().blob();
    if (blob.size >= FILE_SINK_MIN_BYTES) {
      return [{ body: blob, kind: 'Request', ctx, unlinked: () => scanUnlinkedBlob(blob, true, ctx) }];
    }
    if (blob.size > 0 && picked.expectsTail(blob.size)) return [matchOnly(blob, 'Request', ctx)];
    return [];
  }

  function makeCtx(method: string, rangeHeader: string | null): UploadCtx {
    return { method, range: parseContentRange(rangeHeader), rangeHeader };
  }

  function fetchHeader(input: RequestInfo | URL, init: RequestInit | undefined, name: string): string | null {
    try {
      if (init?.headers) return new Headers(init.headers).get(name);
      if (input instanceof Request) return input.headers.get(name);
    } catch {
      /* malformed headers → no evidence */
    }
    return null;
  }

  // ── fetch patch ───────────────────────────────────────────────────────────
  const originalFetch: typeof window.fetch = window.fetch.bind(window);

  /** Metadata only: would this fetch carry a file? Used while the gate does not yet know whether it may read. */
  function fetchLooksLikeFile(input: RequestInfo | URL, init: RequestInit | undefined): boolean {
    if (init?.body !== undefined && init.body !== null) return bodyLooksLikeFile(init.body);
    if (input instanceof Request && input.body) {
      const method = (init?.method ?? input.method).toUpperCase();
      return requestLooksLikeFile(input.headers.get('content-type') ?? '', method, true);
    }
    return false;
  }

  async function guardFetch(input: RequestInfo | URL, init?: RequestInit): Promise<void> {
    if (configGate.mode === 'off') return; // site disabled / paused / no consent → pass through, read nothing
    if (configGate.mode === 'unknown') {
      if (!fetchLooksLikeFile(input, init)) return;
      if ((await configGate.ready()) !== 'on') return; // off, or no config ever came (fail open)
    }
    let parts: Part[] = [];
    try {
      const method = init?.method
        ? init.method.toUpperCase()
        : input instanceof Request
          ? input.method.toUpperCase()
          : 'GET';
      const ctx = makeCtx(method, fetchHeader(input, init, 'content-range'));
      if (init?.body !== undefined && init.body !== null) {
        parts = partsFromBody(init.body, ctx, 'documents');
      } else if (input instanceof Request && input.body) {
        parts = await partsFromRequest(input, ctx);
      }
    } catch {
      return; // extraction failure → fail open
    }
    if (await guardParts(parts)) {
      throw new DOMException('Blocked by TrapGuard', 'AbortError');
    }
  }

  const patchedFetch: typeof window.fetch = async (input, init) => {
    await guardFetch(input, init);
    return originalFetch(input, init);
  };
  window.fetch = patchedFetch;

  // ── XHR patch ─────────────────────────────────────────────────────────────
  const xhrMethods = new WeakMap<XMLHttpRequest, string>();
  const xhrRanges = new WeakMap<XMLHttpRequest, string>();
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  const originalSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;

  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    async?: boolean,
    username?: string | null,
    password?: string | null,
  ): void {
    xhrMethods.set(this, method.toUpperCase());
    xhrRanges.delete(this);
    // async omitted → the browser default is true; pass it explicitly because
    // call() only exposes open's full (4-6 arg) overload.
    originalOpen.call(this, method, url, async ?? true, username ?? null, password ?? null);
  };

  // Observe Content-Range only (evidence that the body is a part). Pass-through.
  XMLHttpRequest.prototype.setRequestHeader = function (
    this: XMLHttpRequest,
    name: string,
    value: string,
  ): void {
    try {
      if (String(name).toLowerCase() === 'content-range') xhrRanges.set(this, String(value));
    } catch {
      /* observation only */
    }
    originalSetRequestHeader.call(this, name, value);
  };

  XMLHttpRequest.prototype.send = function (
    this: XMLHttpRequest,
    body?: Document | XMLHttpRequestBodyInit | null,
  ): void {
    const method = xhrMethods.get(this) ?? 'GET';
    const normalized = body instanceof Document ? null : (body ?? null);
    if (configGate.mode === 'off' || (configGate.mode === 'unknown' && !bodyLooksLikeFile(normalized))) {
      originalSend.call(this, body ?? null); // nothing to read: off, or not a file by its metadata
      return;
    }
    const waitForConfig = configGate.mode === 'unknown';
    let parts: Part[] = [];
    if (!waitForConfig) {
      try {
        parts = partsFromBody(normalized, makeCtx(method, xhrRanges.get(this) ?? null), 'documents');
      } catch {
        parts = [];
      }
      if (parts.length === 0) {
        originalSend.call(this, body ?? null);
        return;
      }
    }
    // send() returns synchronously and the network is async anyway, so deferring
    // the real send until the decision is transparent to the caller.
    void (async () => {
      if (waitForConfig) {
        if ((await configGate.ready()) !== 'on') {
          originalSend.call(this, body ?? null);
          return;
        }
        try {
          parts = partsFromBody(normalized, makeCtx(method, xhrRanges.get(this) ?? null), 'documents');
        } catch {
          parts = [];
        }
        if (parts.length === 0) {
          originalSend.call(this, body ?? null);
          return;
        }
      }
      if (await guardParts(parts)) {
        // Mimic an aborted request — surface error+loadend, never hit network.
        this.dispatchEvent(new ProgressEvent('error'));
        this.dispatchEvent(new ProgressEvent('loadend'));
        return;
      }
      originalSend.call(this, body ?? null);
    })();
  };

  // ── alternative egress sinks (Red-Team Vector 5) ─────────────────────────
  // The fetch/XHR patches above cover the documented AI-upload transports. But a
  // site (honest or hostile) could move a file out over WebSocket, a WebRTC
  // DataChannel, or navigator.sendBeacon — all invisible to fetch/XHR. Those
  // payloads go through the SAME resolver (linked to their source File when
  // possible, else scanned) and are dropped when blocked. Small frames and
  // string payloads (control/ping/JSON) pass through untouched.

  // WebSocket: gate file-shaped frames, preserving per-socket send ORDER so a
  // queued scan can't let a later frame overtake an earlier one.
  const wsChains = new WeakMap<WebSocket, Promise<void>>();
  const originalWsSend = WebSocket.prototype.send;
  WebSocket.prototype.send = function (
    this: WebSocket,
    data: string | ArrayBufferLike | Blob | ArrayBufferView,
  ): void {
    if (configGate.mode === 'off') { originalWsSend.call(this, data); return; }
    const waitForConfig = configGate.mode === 'unknown' && bodyLooksLikeFile(data);
    let parts: Part[] = [];
    if (configGate.mode === 'on') { try { parts = partsFromBody(data, makeCtx('WS', null), 'all'); } catch { parts = []; } }
    const prev = wsChains.get(this);
    if (parts.length === 0 && !waitForConfig && !prev) { originalWsSend.call(this, data); return; } // fast path
    const run = (prev ?? Promise.resolve()).then(async () => {
      if (waitForConfig) {
        if ((await configGate.ready()) !== 'on') { originalWsSend.call(this, data); return; }
        try { parts = partsFromBody(data, makeCtx('WS', null), 'all'); } catch { parts = []; }
      }
      if (await guardParts(parts)) return; // drop the blocked frame
      originalWsSend.call(this, data);
    });
    wsChains.set(this, run.catch(() => undefined));
  };

  // WebRTC DataChannel: same gating (guarded — not present in every context).
  if (typeof RTCDataChannel !== 'undefined') {
    const rtcChains = new WeakMap<RTCDataChannel, Promise<void>>();
    // RTCDataChannel.send is OVERLOADED (separate string/Blob/ArrayBuffer/View
    // signatures); cast to a single-union signature so .call accepts the union.
    const originalRtcSend = RTCDataChannel.prototype.send as (
      this: RTCDataChannel,
      data: string | Blob | ArrayBuffer | ArrayBufferView,
    ) => void;
    RTCDataChannel.prototype.send = function (
      this: RTCDataChannel,
      data: string | Blob | ArrayBuffer | ArrayBufferView,
    ): void {
      if (configGate.mode === 'off') { originalRtcSend.call(this, data); return; }
      const waitForConfig = configGate.mode === 'unknown' && bodyLooksLikeFile(data);
      let parts: Part[] = [];
      if (configGate.mode === 'on') { try { parts = partsFromBody(data, makeCtx('RTC', null), 'all'); } catch { parts = []; } }
      const prev = rtcChains.get(this);
      if (parts.length === 0 && !waitForConfig && !prev) { originalRtcSend.call(this, data); return; }
      const run = (prev ?? Promise.resolve()).then(async () => {
        if (waitForConfig) {
          if ((await configGate.ready()) !== 'on') { originalRtcSend.call(this, data); return; }
          try { parts = partsFromBody(data, makeCtx('RTC', null), 'all'); } catch { parts = []; }
        }
        if (await guardParts(parts)) return;
        originalRtcSend.call(this, data);
      });
      rtcChains.set(this, run.catch(() => undefined));
    };
  }

  // navigator.sendBeacon: synchronous-return, fire-and-forget. We can't await,
  // so for a file-shaped payload we decide asynchronously and REPLAY it (best-
  // effort, matching the beacon contract) only if allowed; blocked is dropped.
  const originalSendBeacon = navigator.sendBeacon?.bind(navigator);
  if (originalSendBeacon) {
    navigator.sendBeacon = function (url: string | URL, data?: BodyInit | null): boolean {
      if (configGate.mode === 'off' || data == null) return originalSendBeacon(url, data ?? undefined);
      const waitForConfig = configGate.mode === 'unknown';
      if (waitForConfig && !bodyLooksLikeFile(data)) return originalSendBeacon(url, data);
      let parts: Part[] = [];
      if (!waitForConfig) {
        try { parts = partsFromBody(data, makeCtx('BEACON', null), 'all'); } catch { parts = []; }
        if (parts.length === 0) return originalSendBeacon(url, data);
      }
      void (async () => {
        if (waitForConfig) {
          if ((await configGate.ready()) !== 'on') { originalSendBeacon(url, data); return; }
          try { parts = partsFromBody(data, makeCtx('BEACON', null), 'all'); } catch { parts = []; }
          if (parts.length === 0) { originalSendBeacon(url, data); return; }
        }
        if (!(await guardParts(parts))) originalSendBeacon(url, data);
      })();
      return true; // optimistic; delivered async iff allowed
    };
  }

  // ── capture-phase early grab: register the pick + pre-warm its decision ───
  // ArrayLike, not FileList: the File System Access hook below has a plain array.
  function prewarm(files: ArrayLike<File> | null | undefined): void {
    if (!files || files.length === 0) return;
    if (configGate.mode === 'off') {
      nudgeBridge(); // no consent: say so once, without any file data
      return;
    }
    if (configGate.mode === 'unknown') {
      // Keep the references only; nothing is read until the config says the gate may.
      const held = Array.from(files);
      void configGate.ready().then((r) => {
        if (r === 'on') prewarmNow(held);
        else if (r === 'off') nudgeBridge();
      });
      return;
    }
    prewarmNow(Array.from(files));
  }

  function prewarmNow(files: File[]): void {
    for (const file of files) {
      if (file.size === 0) continue;
      // Reference only — the registry never holds the bytes.
      picked.add(file);
      // Same content-confirmed skip as the upload paths (inside decisionFor): a
      // picked/dropped/pasted image must not reach the engine.
      void decisionFor(file, { origin: 'pick', named: true, partial: false });
    }
  }
  document.addEventListener(
    'change',
    (event) => {
      const target = event.target;
      if (target instanceof HTMLInputElement && target.type === 'file') prewarm(target.files);
    },
    true,
  );
  // File System Access API — the FOURTH pick vector. A site that opens its
  // picker with showOpenFilePicker() gets a FileSystemFileHandle back and never
  // creates an <input type="file">, so NO change event is ever dispatched and the
  // capture-phase listeners above are blind to it. Chrome-only, and increasingly
  // what modern web apps use. Observing the handles here keeps every pick vector
  // converging on the one engine (Unified Engine Doctrine). We only OBSERVE — the
  // original picker's return value is passed through untouched.
  interface FilePickerWindow {
    showOpenFilePicker?: (...args: unknown[]) => Promise<FileSystemFileHandle[]>;
  }
  const pickerWindow = window as unknown as FilePickerWindow;
  const originalShowOpenFilePicker = pickerWindow.showOpenFilePicker;
  if (typeof originalShowOpenFilePicker === 'function') {
    pickerWindow.showOpenFilePicker = async function (
      ...args: unknown[]
    ): Promise<FileSystemFileHandle[]> {
      const handles = await originalShowOpenFilePicker.apply(window, args);
      if (configGate.mode === 'off') {
        if (handles.length > 0) nudgeBridge();
      } else {
        void (async () => {
          for (const handle of handles) {
            try {
              prewarm([await handle.getFile()]);
            } catch {
              /* handle revoked / unreadable → nothing to prewarm */
            }
          }
        })();
      }
      return handles;
    };
  }

  document.addEventListener('drop', (event) => prewarm((event as DragEvent).dataTransfer?.files), true);
  document.addEventListener(
    'paste',
    (event) => prewarm((event as ClipboardEvent).clipboardData?.files),
    true,
  );

  Object.defineProperty(window, '__trapguardGate', {
    // `build` is the extension version compiled in at bundle time (see
    // wxt.config.ts). The gate is idempotent and MAIN-world, so when two builds
    // are loaded at once exactly one installs — this says which.
    value: { phase: 1, ready: true, build: __TG_BUILD__ },
    writable: false,
    configurable: true,
  });
  console.debug(
    `[TrapGuard ${__TG_BUILD__}] gate installed (MAIN world): fetch+XHR hooked, capture grabs armed`,
  );
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([
    promise,
    new Promise<null>((resolve) => window.setTimeout(() => resolve(null), ms)),
  ]);
}

export default defineContentScript({
  matches: [...SUPPORTED_MATCHES],
  world: 'MAIN',
  runAt: 'document_start',
  main() {
    installGate();
  },
});
