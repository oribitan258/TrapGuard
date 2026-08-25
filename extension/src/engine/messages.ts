// Message contract for the bridge ⇄ engine-Worker channel.
import type { Verdict } from './verdict';
import type { Report } from './schema';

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

/** Messages the bridge sends INTO the worker. */
export type WorkerInbound = PingMessage | ScanMessage;

/** Messages the worker sends OUT to the bridge. */
export type WorkerOutbound = PongMessage | ReportMessage;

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
// runtime messaging is JSON-only (no File/Blob/ArrayBuffer survives), so the
// bytes travel as base64.

/** Bridge → background: scan these bytes (base64) on the extension side. */
export interface RemoteScanMessage {
  tg: 'remote-scan';
  id: string;
  name: string;
  type: string;
  b64: string;
}

/** Background → bridge: the same {verdict, report} the Worker would have sent. */
export interface RemoteScanResult {
  verdict: Verdict;
  report: Report;
}

export function isRemoteScanMessage(m: unknown): m is RemoteScanMessage {
  if (m === null || typeof m !== 'object') return false;
  const r = m as Record<string, unknown>;
  return (
    r.tg === 'remote-scan' &&
    typeof r.id === 'string' &&
    typeof r.name === 'string' &&
    typeof r.b64 === 'string'
  );
}
