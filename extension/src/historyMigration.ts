// One-time, idempotent clean-up of the scan history written by 1.0.1 and earlier 1.1.0 builds (consent version).
//
// Those rows could hold the verbatim hidden instruction of a trap (`payload`) and the raw `location` object of the
// finding. The history no longer stores text (src/history.ts): this strips `payload` and keeps only numbers and part
// names of `location`. Everything else in a row (name, verdict, layer, time, findings, error code) stays, so the user
// keeps the history. It removes data only, so it needs no consent. Safe to run any number of times: a marker records
// that it finished; a failure leaves the rows as they were and the next start tries again.
import { HISTORY_KEY, numbersOnly, type HistoryEntry } from './history';

/** chrome.storage.local key of the history schema version. */
export const HISTORY_SCHEMA_KEY = 'tg.history.schema';
/** 2 = no hidden text in any row. */
export const HISTORY_SCHEMA = 2;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** One row without hidden text. Rows that are not objects are dropped (they could not have been shown anyway). */
export function minimiseEntry(row: unknown): HistoryEntry | null {
  if (!isRecord(row)) return null;
  const { payload: _payload, location, ...rest } = row;
  void _payload;
  return { ...rest, location: isRecord(location) ? numbersOnly(location) : null } as unknown as HistoryEntry;
}

/** Migrate in place when needed. Resolves to true when rows were rewritten. */
export async function migrateHistory(): Promise<boolean> {
  const stored = await browser.storage.local.get([HISTORY_KEY, HISTORY_SCHEMA_KEY]);
  if (stored[HISTORY_SCHEMA_KEY] === HISTORY_SCHEMA) return false;
  let rows: unknown = stored[HISTORY_KEY];
  if (Array.isArray(rows)) {
    // A page may append a row while this runs (storage has no atomic update): read again right before writing, and
    // work from the newer list if it grew.
    const again = (await browser.storage.local.get(HISTORY_KEY))[HISTORY_KEY];
    if (Array.isArray(again) && again.length !== rows.length) rows = again;
    const clean = (rows as unknown[]).map(minimiseEntry).filter((r): r is HistoryEntry => r !== null);
    await browser.storage.local.set({ [HISTORY_KEY]: clean, [HISTORY_SCHEMA_KEY]: HISTORY_SCHEMA });
    return true;
  }
  await browser.storage.local.set({ [HISTORY_SCHEMA_KEY]: HISTORY_SCHEMA });
  return false;
}
