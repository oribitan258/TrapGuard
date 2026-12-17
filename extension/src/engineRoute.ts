// Which engine host runs the NEXT scan in this tab (owner decision 2026-12-06:
// automatic recovery after a stuck in-page scanner).
//
// A tab starts on the in-page Worker when it answers the startup ping, and on the
// background engine otherwise (strict page CSP). The first scan that times out
// on the in-page Worker RETIRES it for this tab:
//   • every scan requested after that goes to the background engine, which
//     already exists for strict-CSP sites (same scan(), same deadline);
//   • the timed-out file itself is NOT sent again: it already ended under D1
//     ("לא נבדק"), once;
//   • scans already running in the Worker keep their own deadline and may still
//     finish. When the last of them has ended, the Worker is terminated, which
//     frees a thread that may be stuck in a busy loop.
// A timeout on the background engine changes nothing here: that scan ends once,
// and the next scan goes to the background again. There is no retry loop and
// no route back to the Worker.
//
// Pure bookkeeping (no timers, no Worker): the bridge owns both.

export type EngineHost = 'page' | 'background';

export class EngineRoute {
  private retired: boolean;
  private terminated = false;
  private readonly pageScans = new Set<string>();

  constructor(private readonly hasPageEngine: boolean) {
    this.retired = !hasPageEngine;
  }

  /** Host for a scan requested NOW. */
  get next(): EngineHost {
    return this.retired ? 'background' : 'page';
  }

  /** True once the in-page Worker took no more new scans (never had one, or it timed out). */
  get pageRetired(): boolean {
    return this.retired;
  }

  /** Ids of scans still running in the in-page Worker. */
  get pageIds(): string[] {
    return [...this.pageScans];
  }

  started(id: string, host: EngineHost): void {
    if (host === 'page') this.pageScans.add(id);
  }

  /**
   * A scan ended: its result, a failure, or its deadline (`timedOut`).
   * Returns true exactly once: when the in-page Worker should be terminated now
   * (it was retired and none of its scans is still running).
   */
  ended(id: string, timedOut: boolean): boolean {
    const wasPage = this.pageScans.delete(id);
    if (wasPage && timedOut) this.retired = true;
    if (!this.hasPageEngine || !this.retired || this.terminated || this.pageScans.size > 0) return false;
    this.terminated = true;
    return true;
  }
}
