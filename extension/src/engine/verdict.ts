// Verdict vocabulary the gate acts on. A subset of the canonical Verdict union
// (legacy src/stores/overlayStore.ts) — the full Report shape lands with the real
// engine in Phase 2. Kept in its own module so the gate (MAIN world), the bridge
// (isolated world) and the engine Worker can all import it without pulling in DOM
// or worker-only code.
//
// 'review' (Session 28, the yellow level): text that is really hidden was found, and nothing shows that it steers a
// model. The engine reports it; holding the upload for the user's choice is the bridge's job, never the gate's.
export type Verdict = 'clean' | 'infected' | 'review' | 'unscannable' | 'error';

// The gate blocks an upload ONLY on an explicit 'infected'. EVERYTHING else —
// 'clean', 'unscannable', 'error', plus handshake/scan timeouts — fails OPEN
// (allow), so TrapGuard can never brick a user's uploads. This invariant is
// load-bearing: a bug in the engine must degrade to "let it through", never to
// "block everything".
export function shouldBlock(verdict: Verdict): boolean {
  return verdict === 'infected';
}
