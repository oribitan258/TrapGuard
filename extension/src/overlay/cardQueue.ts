// Which decision card is on screen, which ones wait, and what one answer covers.
//
// A card holds an upload until the user chooses. Nothing in this file can release an upload except `allow()`, called
// by the button of the card that is on screen. Every other way out (no choice, too many cards, a card that the page
// hides) blocks.
//
// ONE ANSWER, ONE FILE. One upload often arrives twice (a named File and a raw copy of it) and a site retries an
// upload that was blocked, so an answer covers other scans of the SAME file. "Same" is `identity`: a digest of the
// bytes, made by contentIdentity(). Size, name and findings prove nothing: two different assignments can share all
// three. Without a digest (the file could not be read again) an answer covers its own scan only.
//
// WAITING. Cards show one at a time. The time without a choice is counted from the moment the card is in front of
// the user, not from the moment the file was scanned, so a file is not blocked while its card waits behind others.
// Until then the hold is renewed at the gate, whose own fallback is BLOCK as well (scanDeadline.ts).
import { HOLD_FALLBACK_MS, HOLD_RENEW_MS } from '../scanDeadline';

/** 'red' is also the D3 conflict card: both ask about content that is known to be blocked or a trap. */
export type CardLevel = 'red' | 'yellow';

/** Why an upload was blocked without the user choosing it. */
export type BlockedReason = 'no-choice' | 'too-many' | 'hidden' | 'consent-withdrawn';

export interface CardRequest<V> {
  level: CardLevel;
  /** The same for two scans only if one answer may cover both (contentIdentity); null: never shared. */
  identity: string | null;
  /**
   * When the user last picked a file that may be this one (performance.now(); 0: never). A pick is a new question (D2): an
   * answer from before it applies neither to it nor to any copy of its bytes.
   */
  since: number;
  /** What to draw. */
  view: V;
  /** Tell the gate that this upload still waits for the user. */
  hold: () => void;
  block: () => void;
  allow: () => void;
  /** Blocked with no choice made: tell the user. */
  blockedUnasked: (reason: BlockedReason) => void;
}

/** The card on screen. */
export interface ShownCard<V> {
  view: V;
  /** Unique per card. */
  seq: number;
  block: () => void;
  allow: () => void;
}

/** Red cards held at once, as before. Each one decides by itself after its countdown. */
export const MAX_RED_CARDS = 3;
/** Yellow cards held at once: several course files in one upload must each get their card. */
export const MAX_YELLOW_CARDS = 10;
/** How long an answer covers further scans of the same file (a host's duplicate or retry). */
export const DECISION_TTL_MS = 15_000;

/** `since`: the newest pick that the card was asked for. */
interface Answer { blocked: boolean; at: number; since: number }

type Held<V> = CardRequest<V> & { duplicates: CardRequest<V>[] };

export class CardQueue<V> {
  private waiting: Held<V>[] = [];
  private current: { card: Held<V>; seq: number; expiry: ReturnType<typeof setTimeout> | undefined } | null = null;
  private renewal: ReturnType<typeof setInterval> | undefined;
  private readonly answers = new Map<string, Answer>();
  private seq = 0;

  /**
   * `show` draws the card, or clears the screen for null. `inView`: whether the user can see the page now; the time
   * without a choice starts only then (call `viewChanged` when it may have changed).
   */
  constructor(
    private readonly show: (card: ShownCard<V> | null) => void,
    private readonly inView: () => boolean = () => true,
  ) {}

  add(request: CardRequest<V>): void {
    request.hold();
    const { identity } = request;
    if (identity !== null) {
      // A question that is open comes before any earlier answer: nothing of this file leaves while its card waits,
      // also when the two scans did not find the same (then this one gets a card of its own).
      const open = [this.current?.card, ...this.waiting].filter((c) => c !== undefined);
      const same = open.find((c) => c.identity === identity);
      if (same !== undefined) {
        same.duplicates.push(request);
        return;
      }
      const asking = open.some((c) => c.identity !== null && digestOf(c.identity) === digestOf(identity));
      const blocked = this.recall(identity, request.since);
      if (blocked === true) {
        request.block();
        return;
      }
      if (blocked === false && !asking) {
        request.allow();
        return;
      }
    }
    const held = [...(this.current ? [this.current.card] : []), ...this.waiting].filter((c) => c.level === request.level).length;
    if (held >= (request.level === 'red' ? MAX_RED_CARDS : MAX_YELLOW_CARDS)) {
      request.block();
      request.blockedUnasked('too-many');
      return;
    }
    const card: Held<V> = { ...request, duplicates: [] };
    // Red goes before every yellow card that still waits, never over the card on screen.
    const firstYellow = this.waiting.findIndex((c) => c.level === 'yellow');
    if (request.level === 'red' && firstYellow >= 0) this.waiting.splice(firstYellow, 0, card);
    else this.waiting.push(card);
    this.renewal ??= setInterval(() => this.renew(), HOLD_RENEW_MS);
    if (this.current === null) this.next();
  }

  /** The page was shown or hidden. */
  viewChanged(): void {
    this.startExpiry();
  }

  /** The card on screen cannot be seen any more (the page hid, covered or removed it). */
  suppressed(seq: number): void {
    this.settle(seq, true, 'hidden');
  }

  /**
   * The user withdrew consent while cards were open or waiting: every one of them blocks (a found threat ends only in
   * the user's choice or in BLOCK, and this is not the user's choice), each with its notice, and no answer is remembered.
   */
  blockAll(reason: BlockedReason): void {
    while (this.current !== null) this.settle(this.current.seq, true, reason, false);
  }

  private settle(seq: number, blocked: boolean, reason?: BlockedReason, remembered = true): void {
    const now = this.current;
    if (now === null || now.seq !== seq) return; // a card answers once
    clearTimeout(now.expiry);
    this.current = null;
    const { card } = now;
    if (remembered && card.identity !== null) this.remember(card.identity, blocked, Math.max(...[card, ...card.duplicates].map((r) => r.since)));
    this.next();
    for (const request of [card, ...card.duplicates]) {
      if (blocked) request.block();
      else request.allow();
    }
    if (reason !== undefined) card.blockedUnasked(reason);
  }

  private next(): void {
    const card = this.waiting.shift();
    if (card === undefined) {
      clearInterval(this.renewal);
      this.renewal = undefined;
      this.show(null);
      return;
    }
    const seq = ++this.seq;
    this.current = { card, seq, expiry: undefined };
    this.show({ view: card.view, seq, block: () => this.settle(seq, true), allow: () => this.settle(seq, false) });
    this.startExpiry();
  }

  private startExpiry(): void {
    const now = this.current;
    if (now === null || now.expiry !== undefined || !this.inView()) return;
    holdAll(now.card); // the gate's fallback starts with the card's own time
    now.expiry = setTimeout(() => this.settle(now.seq, true, 'no-choice'), HOLD_FALLBACK_MS);
  }

  private renew(): void {
    if (this.current !== null && this.current.expiry === undefined) holdAll(this.current.card);
    for (const card of this.waiting) holdAll(card);
  }

  private remember(identity: string, blocked: boolean, since: number): void {
    const at = performance.now();
    this.answers.set(identity, { blocked, at, since });
    for (const [key, answer] of this.answers) if (at - answer.at >= DECISION_TTL_MS) this.answers.delete(key);
  }

  /** The answer given to this very file moments ago: blocked or not; null when there is none. */
  private recall(identity: string, since: number): boolean | null {
    const answer = this.answers.get(identity);
    if (answer === undefined || performance.now() - answer.at >= DECISION_TTL_MS) return null;
    // A card may block by itself: that never answers for a file picked while it was open. A click to continue does.
    if (answer.blocked ? answer.since < since : answer.at < since) return null;
    return answer.blocked;
  }
}

/** The part of an identity that stands for the bytes alone. */
const digestOf = (identity: string): string => identity.split('|', 1)[0] ?? identity;

function holdAll<V>(card: Held<V>): void {
  for (const request of [card, ...card.duplicates]) request.hold();
}

/**
 * What tells one file from another: SHA-256 of all its bytes. `shown` describes what the card shows, so that an answer
 * given to a partial result never covers a fuller one of the same file. Null when the bytes cannot be read or hashed.
 * Called only for a file with findings: a clean file costs nothing.
 */
export async function contentIdentity(file: Blob, shown: string): Promise<string | null> {
  try {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
    return `${[...digest].map((b) => b.toString(16).padStart(2, '0')).join('')}|${shown}`;
  } catch {
    return null;
  }
}
