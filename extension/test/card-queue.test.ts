// Which upload an answer may release (Session 29). Nothing but the button of the card on screen releases anything, an
// answer covers one file only, and waiting in the queue never costs the user their chance to see the card.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CardQueue, contentIdentity, DECISION_TTL_MS, MAX_RED_CARDS, MAX_YELLOW_CARDS, type CardRequest, type ShownCard } from '../src/overlay/cardQueue';
import { HOLD_FALLBACK_MS, HOLD_RENEW_MS, createVerdictWait } from '../src/scanDeadline';

let screen: ShownCard<string> | null = null;
let log: string[] = [];
let visible = true;
let queue: CardQueue<string>;

beforeEach(() => {
  vi.useFakeTimers();
  screen = null;
  log = [];
  visible = true;
  queue = new CardQueue<string>((c) => { screen = c; }, () => visible);
});
afterEach(() => { vi.useRealTimers(); });

/** One held upload, with the gate's real wait behind it. */
function upload(name: string, o: Partial<CardRequest<string>> = {}) {
  const gate = createVerdictWait();
  void gate.promise.then((v) => log.push(`${name}:${v}`));
  queue.add({
    level: 'yellow', identity: name, since: 0, view: name,
    hold: gate.hold, block: () => gate.settle('infected'), allow: () => gate.settle('clean'),
    blockedUnasked: (why) => log.push(`${name}:${why}`),
    ...o,
  });
  return gate;
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('one answer, one file', () => {
  const same = async (a: Uint8Array<ArrayBuffer>, b: Uint8Array<ArrayBuffer>, shown = 'yellow|0|1|false', shownB = shown) =>
    [await contentIdentity(new File([a], 'a.pdf'), shown), await contentIdentity(new File([b], 'b.pdf'), shownB)] as const;

  it('ACCEPTANCE: two files with equal size and equal findings are two questions; "continue" on one leaves the other held', async () => {
    const a = new Uint8Array(4096).fill(65);
    const b = a.slice();
    b[4000] = 66; // the same length; the findings shown are the same
    const [idA, idB] = await same(a, b);
    expect(idA).not.toBe(idB);
    upload('first', { identity: idA });
    const second = upload('second', { identity: idB });
    screen?.allow();
    await pass(0);
    expect(log).toEqual(['first:clean']);
    expect(second.settled).toBe(false);
    expect(screen?.view).toBe('second');
    // … and also when the second one arrives after the answer
    screen?.block();
    const third = upload('third', { identity: `${idA}x` });
    await pass(0);
    expect(third.settled).toBe(false);
  });

  it('the same bytes under another name are the same file; a fuller result of it is a new question', async () => {
    const a = new Uint8Array(100).fill(1);
    const [x, y] = await same(a, a.slice());
    expect(x).toBe(y);
    const [p, q] = await same(a, a.slice(), 'yellow|0|1|true', 'red|1|1|false');
    expect(p).not.toBe(q);
  });

  it('a copy of the same upload and a retry take the answer; after the time is over it is asked again', async () => {
    upload('a', { identity: 'A' });
    upload('a-copy', { identity: 'A' });
    screen?.block();
    upload('a-retry', { identity: 'A' });
    await pass(0);
    expect(log).toEqual(['a:infected', 'a-copy:infected', 'a-retry:infected']);
    expect(screen).toBeNull();
    await pass(DECISION_TTL_MS);
    upload('a-late', { identity: 'A' });
    expect(screen).toMatchObject({ view: 'a-late' });
  });

  it('an explicit pick is asked again at once', () => {
    upload('a', { identity: 'A' });
    screen?.allow();
    vi.advanceTimersByTime(1);
    upload('a-again', { identity: 'A', since: performance.now() });
    expect(screen).toMatchObject({ view: 'a-again' });
  });

  it('picked again: its open card holds every copy, also within the time of the earlier "continue"', async () => {
    upload('a');
    screen?.allow();
    await pass(1);
    upload('picked', { identity: 'a', since: performance.now() });
    const raw = upload('raw', { identity: 'a', since: performance.now() });
    await pass(0);
    expect(raw.settled).toBe(false);
    screen?.block();
    await pass(0);
    expect(log).toEqual(['a:clean', 'picked:infected', 'raw:infected']);
  });

  it('picked again, and the new scan found something else: the earlier "continue" is void for every copy', async () => {
    upload('a', { identity: 'A|full' });
    screen?.allow();
    await pass(1);
    upload('picked', { identity: 'A|partial', since: performance.now() });
    const raw = upload('raw', { identity: 'A|full' }); // even without the time of the pick
    await pass(0);
    expect(raw.settled).toBe(false); // … and it gets its own card: an answer to a partial result never covers a full one
    screen?.allow();
    await pass(0);
    expect(raw.settled).toBe(false);
    expect(screen?.view).toBe('raw');
  });

  it('a copy that overtakes the new pick does not take the answer from before that pick', async () => {
    upload('a');
    screen?.allow();
    await pass(100);
    const raw = upload('raw', { identity: 'a', since: performance.now() - 50 });
    await pass(0);
    expect(raw.settled).toBe(false);
    screen?.allow();
    const after = upload('after', { identity: 'a', since: performance.now() - 50 });
    await pass(0);
    expect(after.settled).toBe(true);
  });

  it('an answer given after the pick covers the pick too, when its own scan ends last', async () => {
    const since = performance.now();
    upload('raw', { identity: 'a', since });
    screen?.allow();
    upload('picked', { identity: 'a', since });
    await pass(0);
    expect(log).toEqual(['raw:clean', 'picked:clean']);
  });

  it('a card that blocks by itself does not answer for the same file picked while it was open', async () => {
    const first = performance.now();
    upload('old', { identity: 'a', since: first });
    await pass(10);
    const again = performance.now();
    screen?.block(); // the countdown ends
    const retry = upload('retry', { identity: 'a', since: first });
    const picked = upload('picked', { identity: 'a', since: again });
    await pass(0);
    expect([retry.settled, picked.settled]).toEqual([true, false]);
    expect(screen?.view).toBe('picked');
  });

  it('a blocked file stays blocked on retry, also while another result of it is being asked', async () => {
    upload('part', { identity: 'A|partial' });
    upload('full', { identity: 'A|full' });
    screen?.block();
    upload('retry', { identity: 'A|partial' });
    await pass(0);
    expect(log).toEqual(['part:infected', 'retry:infected']);
    expect(screen?.view).toBe('full');
  });

  it('a file that cannot be hashed never shares an answer', async () => {
    const broken = { arrayBuffer: () => Promise.reject(new Error('NotReadableError')) } as unknown as Blob;
    expect(await contentIdentity(broken, 'x')).toBeNull();
    upload('a', { identity: null });
    upload('b', { identity: null });
    screen?.allow();
    await pass(0);
    expect(log).toEqual(['a:clean']);
    expect(screen).toMatchObject({ view: 'b' });
  });

  it('a card answers once: a second click, or a hidden card reported late, changes nothing', async () => {
    upload('a');
    upload('b');
    const first = screen;
    first?.allow();
    first?.allow();
    queue.suppressed(first?.seq ?? -1);
    await pass(0);
    expect(log).toEqual(['a:clean']);
    expect(screen).toMatchObject({ view: 'b' });
  });
});

describe('waiting', () => {
  it('five minutes without a choice: blocked, the card closes, the user is told', async () => {
    upload('a');
    await pass(HOLD_FALLBACK_MS - 1);
    expect(log).toEqual([]);
    await pass(1);
    expect(log.sort()).toEqual(['a:infected', 'a:no-choice']);
    expect(screen).toBeNull();
  });

  it('a file behind others gets its own five minutes from the moment its card shows', async () => {
    for (const n of ['a', 'b', 'c']) upload(n);
    await pass(HOLD_FALLBACK_MS - 1000);
    screen?.allow(); // a, at the last second
    await pass(HOLD_FALLBACK_MS - 1000);
    screen?.allow(); // b
    await pass(HOLD_FALLBACK_MS - 1000);
    expect(screen).toMatchObject({ view: 'c' }); // almost 15 minutes after its scan
    expect(log).toEqual(['a:clean', 'b:clean']);
    await pass(1000);
    expect(log.sort()).toEqual(['a:clean', 'b:clean', 'c:infected', 'c:no-choice']);
  });

  it('the time starts only when the page is in view; nothing is released meanwhile', async () => {
    visible = false;
    upload('a');
    await pass(3 * HOLD_FALLBACK_MS);
    expect(log).toEqual([]);
    visible = true;
    queue.viewChanged();
    await pass(HOLD_FALLBACK_MS);
    expect(log.sort()).toEqual(['a:infected', 'a:no-choice']);
  });

  it('if the bridge dies, the gate blocks by itself', async () => {
    upload('a');
    upload('b');
    vi.clearAllTimers(); // the bridge and the gates: start the gate's again, as one last hold would
    const gate = createVerdictWait();
    gate.hold();
    await pass(HOLD_FALLBACK_MS);
    expect(await gate.promise).toBe('infected');
    expect(HOLD_RENEW_MS * 2).toBeLessThan(HOLD_FALLBACK_MS); // a renewal may be late in a background tab
  });

  it('red goes before waiting yellow cards, not over the one on screen', () => {
    upload('y1');
    upload('y2');
    upload('r1', { level: 'red' });
    upload('r2', { level: 'red' });
    const order: (string | undefined)[] = [];
    while (screen !== null) { order.push((screen as ShownCard<string>).view); (screen as ShownCard<string>).block(); }
    expect(order).toEqual(['y1', 'r1', 'r2', 'y2']);
  });

  it('too many cards: blocked and told, never released; each level has its own limit', async () => {
    for (let i = 0; i < MAX_YELLOW_CARDS; i++) upload(`y${i}`);
    for (let i = 0; i < MAX_RED_CARDS; i++) upload(`r${i}`, { level: 'red' });
    await pass(0);
    expect(log).toEqual([]);
    upload('y-over');
    upload('r-over', { level: 'red' });
    await pass(0);
    expect(log.sort()).toEqual(['r-over:infected', 'r-over:too-many', 'y-over:infected', 'y-over:too-many']);
  });
});
