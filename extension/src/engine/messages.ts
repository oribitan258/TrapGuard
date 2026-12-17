// Message contract for the bridge ⇄ engine-Worker channel.
import type { Verdict } from './verdict';
import type { Report } from './schema';
import type { Found } from './progress';

export interface PingMessage {
  type: 'ping';
}

export interface PongMessage {
  type: 'pong';
  engine: 'trapguard';
  phase: number;
}

/** Bridge → Worker: scan this File and report a verdict. */
export interface ScanMessage {
  type: 'scan';
  /** Correlation id; echoed back on the matching report. */
  id: string;
  /** Files are structured-cloneable, so they cross postMessage intact. */
  file: File;
}

/** Worker → Bridge: the full Report for a prior scan request.
 *  Phase 5: `report` carries the verbatim payload so the bridge can show the
 *  Alert & Reveal overlay. The gate still acts only on `verdict`. */
export interface ReportMessage {
  type: 'report';
  id: string;
  verdict: Verdict;
  report: Report;
}

/** Worker → Bridge: findings of a scan that is still running (progress.ts). */
export interface FoundMessage extends Found {
  type: 'found';
  id: string;
}

/** Messages the bridge sends INTO the worker. */
export type WorkerInbound = PingMessage | ScanMessage;

/** Messages the worker sends OUT to the bridge. */
export type WorkerOutbound = PongMessage | FoundMessage | ReportMessage;

// ── Background-fallback channel (strict-CSP hosts) ───────────────────────────
// The in-page engine Worker is spawned from a blob: URL, which a host page's
// CSP can forbid outright (`worker-src 'self'` / `child-src` / a `default-src`
// without blob: — Google properties do exactly this, which left gemini.google
// .com silently unprotected). A content script cannot spawn a worker from the
// chrome-extension:// URL either (cross-origin SecurityError), so when the page
// blocks the blob worker the bridge routes scans to the BACKGROUND service
// worker instead, which runs the very same `scan()` engine off the page thread.
// Unified-engine doctrine holds: one engine, two possible host realms.
//
// runtime messaging is JSON-only and caps one message at 64 MiB, so the bytes
// travel as base64 chunks over a Port — see src/remoteTransfer.ts.
