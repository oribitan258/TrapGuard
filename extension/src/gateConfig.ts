// The gate's three states, and what it may do in each (Session 33, consent).
//
//   unknown  no gate-config has arrived yet. The gate reads NO bytes and sends nothing. A request that looks like a
//            file by its metadata alone (shape, size, content-type: never its content) waits for the config; anything
//            else passes at once, untouched. The bridge sends the first config before anything slow, so this lasts
//            a few milliseconds.
//   on       consent granted, site enabled, not paused: the gate reads, links and scans as before.
//   off      pass through, read nothing, remember nothing.
//
// Waiting is bounded. If no config ever arrives (the bridge never loaded) the wait times out and the request goes
// through: the infrastructure fail-open the gate has always had, now stated in one place. After one timeout later
// requests do not wait again until a config arrives, so a dead bridge costs one delay, not one per upload.
import { FILE_SINK_MIN_BYTES } from './sniff';

export type GateMode = 'unknown' | 'on' | 'off';
/** `timeout`: the config never came; the caller lets the request through (never as a scanned `clean`). */
export type GateReady = 'on' | 'off' | 'timeout';

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export class ConfigGate {
  private current: GateMode = 'unknown';
  private timedOut = false;
  private readonly waiters = new Set<(r: GateReady) => void>();

  constructor(
    private readonly timeoutMs: number,
    private readonly timers: Timers = realTimers,
  ) {}

  get mode(): GateMode {
    return this.current;
  }

  /** A gate-config arrived. */
  apply(active: boolean): void {
    this.current = active ? 'on' : 'off';
    this.timedOut = false;
    for (const wake of [...this.waiters]) wake(this.current);
  }

  /** Resolves when the mode is known, or `timeout` after the bounded wait (see the header). */
  ready(): Promise<GateReady> {
    if (this.current !== 'unknown') return Promise.resolve(this.current);
    if (this.timedOut) return Promise.resolve('timeout');
    return new Promise<GateReady>((resolve) => {
      const handle = this.timers.set(() => {
        this.waiters.delete(wake);
        this.timedOut = true;
        resolve('timeout');
      }, this.timeoutMs);
      const wake = (r: GateReady): void => {
        this.timers.clear(handle);
        this.waiters.delete(wake);
        resolve(r);
      };
      this.waiters.add(wake);
    });
  }
}

/**
 * Does this request body look like a file by its metadata alone? Used ONLY while the gate is 'unknown', to decide
 * whether a request must wait for the config. It never reads a byte, a string character or a stream: only the kind
 * of object, its size and its type. A Blob of any size counts; a string counts from FILE_SINK_MIN_BYTES characters.
 */
export function bodyLooksLikeFile(body: unknown): boolean {
  if (body === null || body === undefined) return false;
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    for (const value of body.values()) if (typeof value !== 'string' && value.size > 0) return true;
    return false;
  }
  if (typeof Blob !== 'undefined' && body instanceof Blob) return body.size > 0;
  if (body instanceof ArrayBuffer) return body.byteLength >= FILE_SINK_MIN_BYTES;
  if (ArrayBuffer.isView(body)) return body.byteLength >= FILE_SINK_MIN_BYTES;
  if (typeof body === 'string') return body.length >= FILE_SINK_MIN_BYTES;
  return false;
}

/**
 * A `fetch(Request)` whose body the gate would read: judged by the content-type header only. JSON and text/* are
 * never read (a PUT of a document type is: it may be a file with a text type).
 */
export function requestLooksLikeFile(contentType: string, method: string, hasBody: boolean): boolean {
  if (!hasBody) return false;
  if (/json|text\//i.test(contentType)) return method.toUpperCase() === 'PUT' && /text\/plain|text\/markdown/i.test(contentType);
  return true;
}
