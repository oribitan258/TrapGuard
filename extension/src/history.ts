// Scan history — METADATA ONLY, stored in chrome.storage.local (Phase 6).
//
// PRIVACY (NON-NEGOTIABLE): history MUST live in storage.local, never .sync —
// syncing would replicate the user's filenames across every device signed into the same browser profile.
// File BYTES are never stored — only a bounded snapshot of metadata. Ring-buffered to MAX_ENTRIES, newest first.
//
// DATA MINIMISATION (owner, 2026-12-17, consent version of 1.1.0): NO hidden text is stored, red included. Text found
// in a document is the user's data, and the consent screen promises that only the file name, the result, the time
// and the place are kept. Only how it was hidden, where, and how often. The card shows the text in full while the
// user decides. Rows written by 1.0.1 and earlier 1.1.0 builds are cleaned by src/historyMigration.ts.
import { useEffect, useState } from 'react';
import type { Report } from './engine/schema';
import type { Verdict } from './engine/verdict';
import type { ErrorCode, FileType, HiddenLayer, Layer } from './engine/schema';
import { formatPlaces } from './overlay/localize';
import { findingsOf, placesOf, type Finding } from './overlay/findings';
import { CONSENT_KEY, parseConsent } from './consent';

/** chrome.storage.local key for the ring-buffered scan history. */
export const HISTORY_KEY = 'tg.history';

/** Ring-buffer cap — keeps the stored blob small (~<100 KB worst case). */
export const MAX_ENTRIES = 100;

/** Findings described per entry. */
const MAX_FINDINGS = 20;

/** One finding without its text. */
export interface HistoryFinding {
  level: 'red' | 'yellow';
  layers: (Layer | HiddenLayer)[];
  /** Where, in the words of the card ("עמודים 1, 2, 3 ועוד 34"); '' when not known. */
  where: string;
}

export interface HistoryEntry {
  /** Unique id (crypto.randomUUID). */
  id: string;
  /** Original filename as seen at the upload site. */
  name: string;
  fileType: FileType | null;
  /** 'review': hidden text of unknown intent (the yellow level). Entries of 1.0.1 never hold it. */
  verdict: Verdict;
  /** Primary threat layer (infected only). */
  layer: Layer | null;
  /** Primary-threat place: numbers and part names only, never text (for the Hebrew location formatter). */
  location: Record<string, unknown> | null;
  /** Epoch ms. */
  ts: number;
  /**
   * The scanned body had NO filename: a raw upload request the gate could not
   * link to a file the user picked (e.g. a site's own small request sent with
   * the upload). It is still scanned and still alarms; the history labels it
   * "בקשת העלאה ללא שם" and keeps it out of the count of the user's files.
   * Optional: entries stored before this field existed are named files.
   */
  unnamed?: boolean;
  /** Why the scan did not complete (verdict 'error' only) — the file was NOT checked. */
  errorCode?: ErrorCode | null;
  /**
   * Every finding without its text: the traps and the hidden text. Optional, like the two fields below: entries
   * stored by 1.0.1 do not have them.
   */
  findings?: HistoryFinding[];
  /** How many such findings there were, when `findings` was cut. */
  findingsTotal?: number;
  /** Part of the file could not be checked. */
  partial?: boolean;
}

/** Options for entryFromReport. */
export interface EntryOptions {
  /** The body had no filename (see HistoryEntry.unnamed). */
  unnamed?: boolean;
}

const described = (level: 'red' | 'yellow', fileType: string) => (f: Finding): HistoryFinding => ({
  level,
  layers: f.layers,
  where: formatPlaces(placesOf([f]).map(numbersOnly), fileType),
});

/** A place as numbers and part names only, so that no text of the document can come along with it. */
export function numbersOnly(place: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(place).filter(([key, v]) => typeof v === 'number' || key === 'part'));
}

/** Build a history entry from a worker Report + the real upload filename. */
export function entryFromReport(name: string, report: Report, opts: EntryOptions = {}): HistoryEntry {
  const { red, yellow, yellowTotal } = findingsOf(report);
  const type = report.file?.type ?? '';
  const rest = [...red.map(described('red', type)), ...yellow.map(described('yellow', type))];
  const total = rest.length + (yellowTotal === null ? 0 : Math.max(0, yellowTotal - yellow.length));
  const threat = report.threats[0];
  return {
    id: crypto.randomUUID(),
    name,
    fileType: report.file?.type ?? null,
    verdict: report.verdict,
    layer: threat?.layer ?? null,
    location: threat ? numbersOnly(threat.location) : null,
    ts: Date.now(),
    unnamed: opts.unnamed === true,
    errorCode: report.verdict === 'error' ? (report.error?.code ?? null) : null,
    ...(rest.length > 0 && { findings: rest.slice(0, MAX_FINDINGS) }),
    ...(total > Math.min(rest.length, MAX_FINDINGS) && { findingsTotal: total }),
    ...(report.partial === true && { partial: true }),
  };
}

// Serialize writes within this context: appendHistory does a read-modify-write
// on storage.local, and reports can arrive concurrently (several files dropped /
// prewarmed at once). Without this chain, two interleaved get→set calls would
// read the same `prev` and the second `set` would clobber the first entry.
// (Cross-tab races remain theoretically possible — storage has no atomic update —
// but are rare and out of scope; this fixes the common single-tab burst.)
let writeChain: Promise<void> = Promise.resolve();

async function appendHistoryUnsafe(entry: HistoryEntry): Promise<void> {
  const res = await browser.storage.local.get([HISTORY_KEY, CONSENT_KEY]);
  // Nothing is recorded without a current consent: a scan that ends in another tab just after the user withdrew (and
  // deleted the history) must not write a row back.
  if (parseConsent(res[CONSENT_KEY]) !== 'granted') return;
  const prev = (res[HISTORY_KEY] as HistoryEntry[] | undefined) ?? [];
  const next = [entry, ...prev].slice(0, MAX_ENTRIES);
  await browser.storage.local.set({ [HISTORY_KEY]: next });
}

/** Append an entry, newest-first, ring-buffered to MAX_ENTRIES. */
export function appendHistory(entry: HistoryEntry): Promise<void> {
  writeChain = writeChain.then(() => appendHistoryUnsafe(entry)).catch(() => {});
  return writeChain;
}

/** Clear the entire scan history. */
export async function clearHistory(): Promise<void> {
  await browser.storage.local.remove(HISTORY_KEY);
}

/** Live-updating history list for the options page. */
export function useHistory(): { entries: HistoryEntry[]; clear: () => void } {
  const [entries, setEntries] = useState<HistoryEntry[]>([]);

  useEffect(() => {
    let active = true;
    void browser.storage.local.get(HISTORY_KEY).then((res) => {
      const stored = res[HISTORY_KEY] as HistoryEntry[] | undefined;
      if (active && Array.isArray(stored)) setEntries(stored);
    });
    const onChanged = (
      changes: Record<string, { newValue?: unknown }>,
      area: string,
    ): void => {
      if (area === 'local' && changes[HISTORY_KEY]) {
        const next = changes[HISTORY_KEY].newValue;
        setEntries(Array.isArray(next) ? (next as HistoryEntry[]) : []);
      }
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => {
      active = false;
      browser.storage.onChanged.removeListener(onChanged);
    };
  }, []);

  const clear = (): void => {
    setEntries([]);
    void clearHistory();
  };

  return { entries, clear };
}
