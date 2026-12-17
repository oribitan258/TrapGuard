// Scan deadlines (src/scanDeadline.ts) — the pre-merge review findings:
//   1. a scan with no result must END ONCE at the bridge's deadline (D1 TIMEOUT),
//      releasing its resources; a late result then finds nothing;
//   2. the gate must never release a file while its card is open: after a HOLD
//      the fail-open deadline is gone and the only fallback is BLOCK.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  PendingScans,
  createVerdictWait,
  timeoutReport,
  SCAN_DEADLINE_MS,
  GATE_SCAN_TIMEOUT_MS,
  HOLD_FALLBACK_MS,
} from '../src/scanDeadline';
import type { Verdict } from '../src/engine/verdict';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('constants fit together', () => {
  it('scan deadline + 3 queued cards × 30 s is still inside the gate deadline; hold fallback outlasts the queue', () => {
    expect(SCAN_DEADLINE_MS).toBe(25_000);
    expect(SCAN_DEADLINE_MS + 3 * 30_000).toBeLessThan(GATE_SCAN_TIMEOUT_MS);
    expect(HOLD_FALLBACK_MS).toBeGreaterThan(3 * 30_000);
  });

  it('timeoutReport is a D1 error with code TIMEOUT and no threats', () => {
    const r = timeoutReport({ path: 'a.pdf', type: 'pdf', size_bytes: 5, pages: null });
    expect(r).toMatchObject({ verdict: 'error', threats: [], error: { code: 'TIMEOUT' } });
  });
});

describe('PendingScans (bridge)', () => {
  it('no result → times out ONCE at 25 s, releases resources; a late result finds nothing', () => {
    const p = new PendingScans<string>();
    const onTimeout = vi.fn();
    const release = vi.fn();
    p.start('s1', 'meta', onTimeout);
    p.onCancel('s1', release);
    vi.advanceTimersByTime(SCAN_DEADLINE_MS - 1);
    expect(onTimeout).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(onTimeout).toHaveBeenCalledWith('meta');
    expect(release).toHaveBeenCalledTimes(1);
    expect(p.take('s1')).toBeUndefined(); // the late result
    vi.advanceTimersByTime(10 * SCAN_DEADLINE_MS);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(p.size).toBe(0);
  });

  it('a result in time ends the wait: no timeout, resources NOT cancelled (the scan finished normally)', () => {
    const p = new PendingScans<string>();
    const onTimeout = vi.fn();
    const release = vi.fn();
    p.start('s1', 'meta', onTimeout);
    p.onCancel('s1', release);
    vi.advanceTimersByTime(SCAN_DEADLINE_MS - 1);
    expect(p.take('s1')).toBe('meta');
    vi.advanceTimersByTime(SCAN_DEADLINE_MS);
    expect(onTimeout).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });

  it('a timeout on one scan does not touch a parallel one', () => {
    const p = new PendingScans<string>();
    const t1 = vi.fn();
    const t2 = vi.fn();
    const r1 = vi.fn();
    const r2 = vi.fn();
    p.start('slow', 'A', t1);
    p.onCancel('slow', r1);
    vi.advanceTimersByTime(10_000);
    p.start('fast', 'B', t2);
    p.onCancel('fast', r2);
    vi.advanceTimersByTime(SCAN_DEADLINE_MS - 10_000); // 'slow' hits its deadline
    expect(t1).toHaveBeenCalledTimes(1);
    expect(r1).toHaveBeenCalledTimes(1);
    expect(p.has('fast')).toBe(true);
    expect(p.take('fast')).toBe('B');
    expect(t2).not.toHaveBeenCalled();
    expect(r2).not.toHaveBeenCalled();
  });

  it('takeAll ends every wait (worker crash) and no deadline fires afterwards', () => {
    const p = new PendingScans<number>();
    const t = vi.fn();
    p.start('a', 1, t);
    p.start('b', 2, t);
    expect(p.takeAll()).toEqual([['a', 1], ['b', 2]]);
    vi.advanceTimersByTime(SCAN_DEADLINE_MS * 2);
    expect(t).not.toHaveBeenCalled();
  });

  it('a throwing release hook does not stop the timeout', () => {
    const p = new PendingScans<string>();
    const t = vi.fn();
    p.start('s', 'x', t);
    p.onCancel('s', () => { throw new Error('port already gone'); });
    vi.advanceTimersByTime(SCAN_DEADLINE_MS);
    expect(t).toHaveBeenCalledTimes(1);
  });
});

describe('createVerdictWait (gate)', () => {
  async function outcome(p: Promise<Verdict>): Promise<Verdict | 'pending'> {
    return Promise.race([p, Promise.resolve('pending' as const)]);
  }

  it('the bridge never answers and never holds → fail open at 120 s (last resort)', async () => {
    const w = createVerdictWait();
    vi.advanceTimersByTime(GATE_SCAN_TIMEOUT_MS - 1);
    expect(await outcome(w.promise)).toBe('pending');
    vi.advanceTimersByTime(1);
    expect(await outcome(w.promise)).toBe('clean');
  });

  it('threat at 24.9 s → HOLD: nothing is released at 120 s, nor at 300 s; the user\'s BLOCK at 150 s wins', async () => {
    const w = createVerdictWait();
    vi.advanceTimersByTime(24_900);
    w.hold();
    vi.advanceTimersByTime(GATE_SCAN_TIMEOUT_MS); // well past the old fail-open deadline
    expect(await outcome(w.promise)).toBe('pending');
    vi.advanceTimersByTime(30_000);
    w.settle('infected');
    expect(await outcome(w.promise)).toBe('infected');
  });

  it('after a HOLD the only fallback is BLOCK (no answer ever)', async () => {
    const w = createVerdictWait();
    w.hold();
    vi.advanceTimersByTime(HOLD_FALLBACK_MS - 1);
    expect(await outcome(w.promise)).toBe('pending');
    vi.advanceTimersByTime(1);
    expect(await outcome(w.promise)).toBe('infected');
  });

  it('"allow" after a HOLD releases; later timers and answers change nothing', async () => {
    const w = createVerdictWait();
    w.hold();
    vi.advanceTimersByTime(80_000);
    w.settle('clean');
    w.settle('infected');
    vi.advanceTimersByTime(HOLD_FALLBACK_MS * 2);
    expect(await outcome(w.promise)).toBe('clean');
    expect(w.settled).toBe(true);
  });

  it('a HOLD that arrives after the wait already ended is ignored', async () => {
    const w = createVerdictWait();
    w.settle('error');
    w.hold();
    vi.advanceTimersByTime(HOLD_FALLBACK_MS * 2);
    expect(await outcome(w.promise)).toBe('error');
  });

  it('a renewed HOLD starts the 5 minutes again (the card waited its turn), and its only end is still BLOCK', async () => {
    const w = createVerdictWait();
    w.hold();
    vi.advanceTimersByTime(HOLD_FALLBACK_MS - 10);
    w.hold();
    vi.advanceTimersByTime(HOLD_FALLBACK_MS - 1);
    expect(await outcome(w.promise)).toBe('pending');
    vi.advanceTimersByTime(1);
    expect(await outcome(w.promise)).toBe('infected');
  });
});
