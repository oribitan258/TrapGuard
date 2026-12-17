// Scan deadlines: who gives up on a scan, when, and how (D1 + the
// "never release a file while its card is open" rule).
//
//   bridge  — owns the SCAN deadline (SCAN_DEADLINE_MS) for every scan it was
//             asked for, whichever engine host runs it (in-page Worker or the
//             background, transfer included). No result in time → the scan
//             ends ONCE as a D1 failure: TIMEOUT notice + one "לא נבדק" row,
//             resources released, upload released. A late result is ignored.
//   gate    — keeps its own last-resort deadline (GATE_SCAN_TIMEOUT_MS,
//             fail-open) only for the case where the bridge never answers at
//             all. Once the bridge says HOLD (an engine-confirmed threat is on
//             screen), the gate drops that deadline; its only fallback is then
//             BLOCK after HOLD_FALLBACK_MS. So a card can never be open while
//             the gate releases the file, however many cards queue or however
//             late timers fire.
import type { FileInfo, Report } from './engine/schema';
import type { Verdict } from './engine/verdict';

/** Bridge: the whole scan (transfer + engine) must answer within this. */
export const SCAN_DEADLINE_MS = 25_000;

/** Gate: last-resort fail-open when the bridge never answers (no hold). */
export const GATE_SCAN_TIMEOUT_MS = 120_000;

/**
 * Gate: after the LAST hold, block if no decision arrives. The bridge renews the hold while a card waits its turn
 * (overlay/cardQueue.ts), so this is also how long a card that is on screen may stay without a choice.
 */
export const HOLD_FALLBACK_MS = 300_000;

/** Bridge: how often a hold is renewed while the user has not had the card in front of them yet. */
export const HOLD_RENEW_MS = 60_000;

/** The D1 failure report for a scan that did not finish in time. */
export function timeoutReport(fileInfo: FileInfo): Report {
  return {
    ok: false,
    file: fileInfo,
    verdict: 'error',
    threats: [],
    sanitized: false,
    error: { code: 'TIMEOUT', message: 'Scan did not finish in time' },
  };
}

// ── bridge side ──────────────────────────────────────────────────────────────

/**
 * Scans waiting for an engine result, each with its deadline. Every way out —
 * a result, a failure, the deadline — goes through take(), so each scan ends
 * exactly once and a late result finds nothing.
 */
export class PendingScans<T> {
  private readonly entries = new Map<string, { value: T; timer: ReturnType<typeof setTimeout>; cancel: Array<() => void> }>();

  constructor(private readonly deadlineMs: number = SCAN_DEADLINE_MS) {}

  /** Start waiting for `id`; `onTimeout` runs once if nothing takes it in time. */
  start(id: string, value: T, onTimeout: (value: T) => void): void {
    this.take(id); // a reused id replaces (and silently ends) the old wait
    const timer = setTimeout(() => {
      const v = this.expire(id);
      if (v !== undefined) onTimeout(v);
    }, this.deadlineMs);
    this.entries.set(id, { value, timer, cancel: [] });
  }

  /** Release hook for the scan's resources (e.g. close the transfer Port); runs on the deadline only. */
  onCancel(id: string, fn: () => void): void {
    this.entries.get(id)?.cancel.push(fn);
  }

  /** The value of a scan that is still waiting. */
  get(id: string): T | undefined {
    return this.entries.get(id)?.value;
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  get size(): number {
    return this.entries.size;
  }

  /** End the wait for `id` (result arrived / failure); undefined if already ended. */
  take(id: string): T | undefined {
    const e = this.entries.get(id);
    if (e === undefined) return undefined;
    this.entries.delete(id);
    clearTimeout(e.timer);
    return e.value;
  }

  /** End every wait (e.g. the engine Worker crashed). */
  takeAll(): Array<[string, T]> {
    const out: Array<[string, T]> = [];
    for (const id of [...this.entries.keys()]) {
      const v = this.take(id);
      if (v !== undefined) out.push([id, v]);
    }
    return out;
  }

  /** Consent withdrawn: end every wait AND release its resources (what the deadline does, for all scans at once). */
  expireAll(): Array<[string, T]> {
    const out: Array<[string, T]> = [];
    for (const id of [...this.entries.keys()]) {
      const v = this.expire(id);
      if (v !== undefined) out.push([id, v]);
    }
    return out;
  }

  /** Deadline path: end the wait AND release its resources. */
  expire(id: string): T | undefined {
    const e = this.entries.get(id);
    if (e === undefined) return undefined;
    this.entries.delete(id);
    clearTimeout(e.timer);
    for (const fn of e.cancel) {
      try { fn(); } catch { /* already released */ }
    }
    return e.value;
  }
}

// ── gate side ────────────────────────────────────────────────────────────────

export interface VerdictWait {
  readonly promise: Promise<Verdict>;
  /** The bridge's answer; the first settle wins. */
  settle(verdict: Verdict): void;
  /**
   * A finding waits for the user: never fail open from now on. Every hold starts the BLOCK fallback again, so a file
   * whose card waits behind others is not blocked before the user has seen it; nothing here can release it.
   */
  hold(): void;
  readonly settled: boolean;
}

/** The gate's wait for one scan verdict (fail-open deadline until a HOLD, then block-only). */
export function createVerdictWait(
  scanTimeoutMs: number = GATE_SCAN_TIMEOUT_MS,
  holdFallbackMs: number = HOLD_FALLBACK_MS,
): VerdictWait {
  let resolve!: (v: Verdict) => void;
  const promise = new Promise<Verdict>((r) => { resolve = r; });
  let done = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settle = (verdict: Verdict): void => {
    if (done) return;
    done = true;
    if (timer !== undefined) clearTimeout(timer);
    resolve(verdict);
  };
  timer = setTimeout(() => settle('clean'), scanTimeoutMs); // fail open: the bridge never answered
  return {
    promise,
    settle,
    hold(): void {
      if (done) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => settle('infected'), holdFallbackMs); // confirmed threat: block, never release
    },
    get settled(): boolean { return done; },
  };
}
