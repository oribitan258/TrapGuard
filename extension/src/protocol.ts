// Cross-world wire protocol between the MAIN-world gate and the isolated-world
// bridge. They share the same frame's `window` but NOT the same JS heap, so they
// can only talk over window.postMessage. Every message is stamped with a versioned
// channel tag and a per-extension-load nonce so each side ignores unrelated page
// postMessage traffic (and so two TrapGuard instances can't cross wires).
//
// Threat-model note: the nonce is announced over postMessage, so a hostile page
// script *could* observe it. That is acceptable for Phase 1 — a forged
// scan-request only yields a stub verdict echoed back to the page, which cannot
// affect the gate's own id-correlated verdicts. The host page is not in the
// TrapGuard threat model (the adversary is the uploaded FILE, not the AI site).
import type { Verdict } from './engine/verdict';

export const TG_CHANNEL = 'trapguard:gate-bridge:v1';

/** Bridge → gate: "I'm up, here's the nonce to stamp on scan requests." */
export interface BridgeHello {
  channel: typeof TG_CHANNEL;
  kind: 'bridge-hello';
  nonce: string;
}

/** Gate → bridge: "I'm up (maybe before you were) — (re)announce your nonce." */
export interface GateHello {
  channel: typeof TG_CHANNEL;
  kind: 'gate-hello';
}

/**
 * What the gate knows about WHY a File is being scanned. The bridge uses it only
 * to word the passive "scan not completed" notice honestly (never to decide).
 */
export interface ScanMeta {
  /** 'pick' = an explicit user pick (picker/drop/paste/showOpenFilePicker). */
  origin: 'pick' | 'upload';
  /** The File carries the user's real filename (not a synthetic upload.bin). */
  named: boolean;
  /** Evidence the site uploads in parts: a partial Content-Range, or a slice
   *  link to a larger source File. */
  partial: boolean;
}

/** Gate → bridge: hold this upload; scan the File and tell me the verdict. */
export interface ScanRequest {
  channel: typeof TG_CHANNEL;
  kind: 'scan-request';
  nonce: string;
  id: string;
  file: File;
  meta?: ScanMeta;
}

/**
 * Gate → bridge: one request body matches SEVERAL picked files whose decisions
 * differ (D3). Hold it and ask the user; the default with no answer is BLOCK.
 * The answer comes back as an ordinary `scan-verdict` with the same id
 * ('infected' = block, anything else = allow).
 */
export interface ConflictRequest {
  channel: typeof TG_CHANNEL;
  kind: 'conflict-request';
  nonce: string;
  id: string;
  files: Array<{ name: string; blocked: boolean }>;
}

/** Bridge → gate: the verdict for a prior scan-request. */
export interface ScanVerdict {
  channel: typeof TG_CHANNEL;
  kind: 'scan-verdict';
  nonce: string;
  id: string;
  verdict: Verdict;
  reason?: string;
}

/**
 * Bridge → gate: the engine found something in this file (a trap, or hidden text
 * of unknown intent) and the user is being asked, or will be when the card's turn
 * comes; it is sent again while the card waits (overlay/cardQueue.ts). From here on the gate must not fail open: it drops
 * its scan deadline and waits for the user's answer (the card always answers —
 * countdown, suppression monitor, queue overflow). Its only fallback is BLOCK.
 * Forgeable by the MAIN-world page like every message here, but a forged hold
 * can only turn a fail-open into a block (the safe direction).
 */
export interface ScanHold {
  channel: typeof TG_CHANNEL;
  kind: 'scan-hold';
  nonce: string;
  id: string;
}

/**
 * Bridge → gate: whether interception is active for this host right now.
 * The MAIN-world gate has no chrome.* access, so the isolated-world bridge reads
 * the pause flag + per-host enable map and pushes the result here (on handshake
 * and whenever the relevant storage changes). Until the first config arrives the gate is in the 'unknown' state
 * (src/gateConfig.ts): it reads no bytes and holds only requests that look like a file by their metadata. The bridge
 * sends the first config before anything slow, so that window is a few milliseconds. Only `active: true` (consent
 * granted, site on, not paused) lets the gate read and scan anything.
 */
export interface GateConfig {
  channel: typeof TG_CHANNEL;
  kind: 'gate-config';
  nonce: string;
  active: boolean;
  /**
   * Why `active` is false, when it is the missing consent (not a pause or a switched-off site). The gate then reads
   * nothing and passes uploads through, and tells the bridge once per tab, without any file data, that a file was
   * picked, so the bridge can say that TrapGuard is off (ConsentNudge).
   */
  reason?: 'consent';
}

/** Gate → bridge: a file was picked while TrapGuard is off for lack of consent. No file data, no name. */
export interface ConsentNudge {
  channel: typeof TG_CHANNEL;
  kind: 'consent-nudge';
  nonce: string;
}

/**
 * `ScanVerdict.reason` values that mean "this file was NOT scanned, and that is not a verdict on it": the gate
 * releases the upload (never as `clean`) and forgets the decision for that File, so a later scan, after the user
 * agrees, starts afresh.
 */
/** Runtime message: the page notice asks the background to open the settings page (the consent screen). */
export const OPEN_OPTIONS_MESSAGE = 'tg-open-options';

export const REASON_NO_CONSENT = 'NO_CONSENT';
export const REASON_CONSENT_WITHDRAWN = 'CONSENT_WITHDRAWN';
export function isUnscannedReason(reason: unknown): boolean {
  return reason === REASON_NO_CONSENT || reason === REASON_CONSENT_WITHDRAWN;
}

export type CrossWorldMessage =
  | BridgeHello
  | GateHello
  | ScanRequest
  | ConflictRequest
  | ScanVerdict
  | ScanHold
  | GateConfig
  | ConsentNudge;

/** Cheap structural guard: is this postMessage payload one of ours? */
export function isCrossWorldMessage(data: unknown): data is CrossWorldMessage {
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as { channel?: unknown }).channel === TG_CHANNEL
  );
}
