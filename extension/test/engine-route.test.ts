// Automatic recovery after a stuck in-page scanner (src/engineRoute.ts, owner
// decision 2026-12-06): which engine host takes the NEXT scan, and when the
// in-page Worker may be terminated.
import { describe, it, expect } from 'vitest';
import { EngineRoute } from '../src/engineRoute';

describe('EngineRoute', () => {
  it('a tab with a working in-page Worker starts on it; results in time change nothing', () => {
    const r = new EngineRoute(true);
    expect(r.next).toBe('page');
    r.started('a', 'page');
    expect(r.ended('a', false)).toBe(false);
    expect(r.next).toBe('page');
    expect(r.pageRetired).toBe(false);
  });

  it('a timeout on the in-page Worker sends every NEW scan to the background and terminates the idle Worker once', () => {
    const r = new EngineRoute(true);
    r.started('a', 'page');
    expect(r.ended('a', true)).toBe(true); // nothing else runs in it → terminate now
    expect(r.next).toBe('background');
    r.started('b', 'background');
    expect(r.ended('b', false)).toBe(false); // terminate is reported only once
    expect(r.next).toBe('background');
  });

  it('scans already running in the Worker keep it alive until they end (their own deadline)', () => {
    const r = new EngineRoute(true);
    r.started('a', 'page');
    r.started('p', 'page');
    expect(r.ended('a', true)).toBe(false); // retired, but p is still running
    expect(r.next).toBe('background');
    expect(r.pageIds).toEqual(['p']);
    expect(r.ended('p', false)).toBe(true); // p finished → terminate now
    expect(r.pageIds).toEqual([]);
  });

  it('a background timeout neither retires anything nor triggers a retry or a route back', () => {
    const r = new EngineRoute(true);
    r.started('a', 'page');
    r.ended('a', true);
    r.started('c', 'background');
    expect(r.ended('c', true)).toBe(false);
    expect(r.next).toBe('background');

    const csp = new EngineRoute(false); // strict-CSP tab: background from the start
    expect(csp.next).toBe('background');
    csp.started('x', 'background');
    expect(csp.ended('x', true)).toBe(false); // no Worker to terminate
    expect(csp.next).toBe('background');
  });

  it('a page scan ending with a FAILURE (not a timeout) does not retire the Worker', () => {
    const r = new EngineRoute(true);
    r.started('a', 'page');
    expect(r.ended('a', false)).toBe(false);
    expect(r.next).toBe('page');
  });

  it('ending an unknown or already-ended scan is harmless', () => {
    const r = new EngineRoute(true);
    expect(r.ended('nope', true)).toBe(false);
    expect(r.next).toBe('page');
  });
});
