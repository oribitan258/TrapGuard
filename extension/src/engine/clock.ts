// How long one scan may work. The bridge ends every scan 25 s after the request (scanDeadline.ts) and a report that
// comes later is thrown away, with everything in it. So the engine stops by itself first and answers with what it has.
// It can only stop between steps: one page that blocks the Worker cannot be interrupted from inside.

/** With a threat in hand, no further page is read after this. */
export const RED_STOP_MS = 20_000;
/** No further page is searched for the yellow level after this. */
export const HIDDEN_STOP_MS = 18_000;

/**
 * Pages whose only question is a scan's own text layer are not rendered after this: a long scanned book would otherwise
 * end as "not checked". The red level has read that text; what is lost is the same as for a layer over the picture.
 */
export const SCAN_LAYER_STOP_MS = 6_000;

export interface ScanClock {
  /** Milliseconds since the scan began. */
  elapsed(): number;
}

export function startClock(now: () => number = () => performance.now()): ScanClock {
  const t0 = now();
  return { elapsed: () => now() - t0 };
}
