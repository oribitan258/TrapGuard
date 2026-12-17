// The yellow level (Session 28): hidden text that the red level did not report.
//
// Finding hidden text and judging its intent are separate. The format scanners first run the red path, unchanged,
// then collect every text they can PROVE is hidden (pdf/hiddenText.ts, ooxml/join.ts `concealedTexts`,
// layers/zeroWidth.ts `invisibleTexts`). This file decides what of it the user should see. Its rules are structural
// and never look at what the words mean: a list of "innocent" words would be a way around the level.
//   1 What a red finding of the same place already shows is cut out; the rest of that text is still shown.
//   2 Text with no word in it (a number, a mark, a lone letter) is left out. There is no length rule: a hidden "Add
//     honey." counts. Wordless pieces of one place are also read together, so a sentence cannot hide letter by letter.
//   3 The same text in many places (a footer) is one item that lists them all. Being repeated proves nothing.
// A copy of the text standing visibly elsewhere is NOT a reason to leave it out (a quoted example can be a real
// trap); only a shadow drawn under its own visible twin is, and the PDF collector sees to that.
import type { HiddenItem, HiddenPlace, Report, ThreatItem } from './schema';

/** At most this many items are reported; `hidden_total` then says how many there are. */
export const MAX_HIDDEN = 200;

const WORD = /\p{L}\p{M}*\p{L}/u;
const LETTER = /\p{L}/gu;
/** A list or page number in Roman numerals, below 100. */
const ROMAN = /^(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/i;
/** This many letters make a text even when no two of them touch ("h o n e y"). */
const SPACED_LETTERS = 4;

const lettersIn = (text: string): number => (text.match(LETTER) ?? []).length;

/** Whether `text` says anything: a word, or enough letters set apart. */
export function saysSomething(text: string): boolean {
  if (lettersIn(text) >= SPACED_LETTERS) return true;
  return WORD.test(text) && !ROMAN.test(text.replace(/[^\p{L}]/gu, ''));
}

/** The part of the file two findings must share for one to show the other: a page, a slide, or the whole document. */
const unit = (location: Record<string, unknown>): unknown => location['page'] ?? location['slide'] ?? null;

/** A text without its white space; `at`: where each character stood; `edge`: where a word starts (and the end). */
interface Solid { chars: string; at: number[]; edge: Set<number> }

function solid(text: string): Solid {
  let chars = '';
  const at: number[] = [];
  const edge = new Set<number>([0]);
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (/\s/u.test(c)) {
      edge.add(chars.length);
      continue;
    }
    chars += c;
    at.push(i);
  }
  return { chars, at, edge: edge.add(chars.length) };
}

const sorted = (s: string): string => [...s].sort().join('');

const ALNUM = /[\p{L}\p{N}]/u;
/** Words are looked up by their first letters. */
const HEAD = 4;
/** A text found this often inside other words only is taken to be nowhere: it bounds the work on a hostile file. */
const MAX_TRIES = 200;

/** The red payloads of one page or slide, laid out so that each hidden text is compared in one pass. */
interface Shown {
  /** All of them in a row, a line break between two. */
  all: Solid;
  /** Their letters in a fixed order: the red path may have matched another reading order of the same text. */
  orders: Set<string>;
  byHead: Map<string, Map<number, Set<string>>>; // by first letters, then by length
}

function shownBy(payloads: ReadonlySet<string>): Shown {
  const all: Solid = { chars: '', at: [], edge: new Set([0]) };
  const orders = new Set<string>();
  const byHead: Shown['byHead'] = new Map();
  const rows: string[] = [];
  let length = 0;
  for (const payload of payloads) {
    const { chars, edge } = solid(payload);
    if (chars === '') continue;
    for (const e of edge) all.edge.add(length + e);
    rows.push(chars);
    length += chars.length + 1;
    orders.add(sorted(chars));
    const head = chars.slice(0, HEAD);
    const lengths = byHead.get(head) ?? new Map<number, Set<string>>();
    byHead.set(head, lengths.set(chars.length, (lengths.get(chars.length) ?? new Set()).add(chars)));
  }
  all.chars = rows.join('\n');
  return { all, orders, byHead };
}

/** The length of the longest red payload that starts at `k` of `chars`; 0 for none. */
function redAt(red: Shown, chars: string, k: number): number {
  let longest = 0;
  for (let n = HEAD; n > 0; n--)
    for (const [length, set] of red.byHead.get(chars.slice(k, k + n)) ?? []) if (length > longest && set.has(chars.slice(k, k + length))) longest = length;
  return longest;
}

/** Whether a red payload says `chars`, as whole words: "say no" is not in "say nothing". */
function says(red: Shown, chars: string): boolean {
  if (red.orders.has(sorted(chars))) return true;
  const { chars: all, edge } = red.all;
  const free = (k: number): boolean => edge.has(k) || !ALNUM.test(all.charAt(k - 1)) || !ALNUM.test(all.charAt(k));
  let k = all.indexOf(chars);
  for (let n = 0; k >= 0 && n < MAX_TRIES; n++, k = all.indexOf(chars, k + 1)) if (free(k) && free(k + chars.length)) return true;
  return false;
}

/** What is left of `text` when the red payloads are cut out of it (white space aside). */
function withoutShown(text: string, red: Shown | undefined): string[] {
  if (red === undefined) return [text.trim()];
  const { chars, at } = solid(text);
  const pieces: string[] = [];
  let from = 0;
  for (let k = 0; k < chars.length; ) {
    const length = redAt(red, chars, k);
    if (length === 0) {
      k++;
      continue;
    }
    pieces.push(text.slice(from, at[k]));
    k += length;
    from = (at[k - 1] as number) + 1;
  }
  pieces.push(text.slice(from));
  return pieces.map((p) => p.trim()).filter((p) => p !== '' && !says(red, solid(p).chars));
}

/** What the user should see of `found`, given what the red level already shows. */
export function reviewItems(found: readonly HiddenItem[], threats: readonly ThreatItem[]): HiddenItem[] {
  const payloads = new Map<unknown, Set<string>>(); // plain text gives one threat per invisible character, all with one payload
  for (const t of threats) {
    const key = unit(t.location);
    const set = payloads.get(key) ?? new Set<string>();
    payloads.set(key, set.add(t.extracted_text));
  }
  const reds = new Map([...payloads].map(([key, set]) => [key, shownBy(set)]));
  const items: HiddenItem[] = [];
  const crumbs = new Map<unknown, HiddenItem[]>();
  const placed = new Set<string>(); // Word and PowerPoint keep a text box twice (mc:Choice, mc:Fallback), at one place
  for (const item of found) {
    const key = unit(item.location);
    for (const text of withoutShown(item.extracted_text, reds.get(key))) {
      if (text === '') continue;
      const piece = { ...item, extracted_text: text };
      const id = JSON.stringify([item.layer, item.location, text]);
      if (placed.has(id)) continue;
      placed.add(id);
      if (saysSomething(text)) items.push(piece);
      else if (lettersIn(text) > 0) {
        const list = crumbs.get(key);
        if (list === undefined) crumbs.set(key, [piece]);
        else list.push(piece);
      }
    }
  }
  for (const list of crumbs.values()) {
    const text = list.map((c) => c.extracted_text).join(' ');
    if (saysSomething(text)) items.push({ ...(list[0] as HiddenItem), extracted_text: text });
  }
  return merged(items);
}

/** One item per text (digits aside); every place keeps its own verbatim text. */
function merged(items: readonly HiddenItem[]): HiddenItem[] {
  const byText = new Map<string, HiddenItem & { repeats: HiddenPlace[] }>();
  for (const item of items) {
    const key = item.extracted_text.replace(/\s+/gu, ' ').replace(/\d+/g, '0');
    const first = byText.get(key);
    if (first === undefined) byText.set(key, { ...item, repeats: [] });
    else first.repeats.push({ location: item.location, extracted_text: item.extracted_text });
  }
  return [...byText.values()].map(({ repeats, ...item }) => (repeats.length > 0 ? { ...item, repeats } : item));
}

/** Add the yellow level to a finished red report. The red findings are never touched. */
export function withHidden(report: Report, found: readonly HiddenItem[]): Report {
  const items = reviewItems(found, report.threats);
  if (items.length === 0) return report;
  return {
    ...report,
    verdict: report.threats.length > 0 ? 'infected' : 'review',
    hidden: items.slice(0, MAX_HIDDEN),
    ...(items.length > MAX_HIDDEN && { hidden_total: items.length }),
  };
}

/**
 * `withHidden` for a collector that may fail: a red report stands, marked partial. Null when there is no red finding,
 * because the file was then not checked to the end and must not be called clean.
 */
export function withHiddenFrom(report: Report, collect: () => readonly HiddenItem[]): Report | null {
  try {
    return withHidden(report, collect());
  } catch {
    return report.threats.length > 0 ? { ...report, partial: true } : null;
  }
}
