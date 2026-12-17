// The user's one-time consent to what TrapGuard reads and keeps (Session 33; Chrome Web Store User Data FAQ Q10).
//
// Stored per DEVICE in chrome.storage.local, never in sync: a second browser must show its own disclosure and
// get its own answer. Absent, malformed, or of another CONSENT_VERSION = undecided, and undecided is OFF:
// no file is read, scanned or recorded until the state is 'granted'. A later change of what is read or kept
// raises CONSENT_VERSION, which asks everyone again.
import { useEffect, useState } from 'react';
import { watchStorageValue } from './storageValue';

/** chrome.storage.local key of the consent record. */
export const CONSENT_KEY = 'tg.consent';

/** Bump when what TrapGuard reads or keeps changes: every user is then asked again. */
export const CONSENT_VERSION = 1;

export type ConsentDecision = 'granted' | 'declined';
export type ConsentState = ConsentDecision | 'undecided';

export interface ConsentRecord {
  v: number;
  decision: ConsentDecision;
  /** Epoch ms of the answer. */
  ts: number;
}

/** What a stored value means. Anything but a current, well-formed 'granted' is NOT consent. */
export function parseConsent(raw: unknown): ConsentState {
  if (typeof raw !== 'object' || raw === null) return 'undecided';
  const r = raw as Partial<ConsentRecord>;
  if (r.v !== CONSENT_VERSION) return 'undecided';
  if (r.decision === 'granted' || r.decision === 'declined') return r.decision;
  return 'undecided';
}

/** The time of the stored answer, for display; null when there is none. */
export function consentTime(raw: unknown): number | null {
  if (parseConsent(raw) === 'undecided') return null;
  const ts = (raw as ConsentRecord).ts;
  return typeof ts === 'number' && Number.isFinite(ts) ? ts : null;
}

/** Read the consent once (no React). A failed read is NOT consent. */
export async function readConsent(): Promise<ConsentState> {
  try {
    const res = await browser.storage.local.get(CONSENT_KEY);
    return parseConsent(res[CONSENT_KEY]);
  } catch {
    return 'undecided';
  }
}

/** Record the user's answer. */
export async function setConsent(decision: ConsentDecision): Promise<void> {
  const record: ConsentRecord = { v: CONSENT_VERSION, decision, ts: Date.now() };
  await browser.storage.local.set({ [CONSENT_KEY]: record });
}

/**
 * Live consent for the extension pages. `hydrated` is false until the first read lands: a page must not show the
 * consent screen (or "off") to someone who already agreed just because the read is still in flight.
 */
export function useConsent(): {
  state: ConsentState;
  hydrated: boolean;
  time: number | null;
  decide: (decision: ConsentDecision) => void;
} {
  const [snap, setSnap] = useState<{ state: ConsentState; time: number | null; hydrated: boolean }>({
    state: 'undecided',
    time: null,
    hydrated: false,
  });
  useEffect(
    () =>
      watchStorageValue(
        'local',
        CONSENT_KEY,
        (raw) => ({ state: parseConsent(raw), time: consentTime(raw) }),
        (v) => setSnap({ ...v, hydrated: true }),
      ),
    [],
  );
  const decide = (decision: ConsentDecision): void => {
    const before = snap;
    setSnap({ state: decision, time: Date.now(), hydrated: true });
    // A write that fails must not leave the page saying "agreed" (or "withdrawn") while nothing was stored.
    void setConsent(decision).catch(() => setSnap(before));
  };
  return { ...snap, decide };
}
