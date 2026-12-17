// Hidden instructions written with invisible characters, in TXT/MD files.
// Ported 1:1 to legacy/engine/trapguard_engine/layers/zero_width.py.
//
// An invisible character is never a finding by itself (Session 23): direction marks, emoji joiners
// and text copied from web pages are innocent. A finding needs BOTH, in one sentence:
//   1 a character with no function where it stands:
//       inside   between two letters of one word of one script (a Hebrew or a Latin word);
//       reversed an RLO / LRO that turns letters of the other direction around, or an embedding or
//                isolate that turns two of their words around;
//       between  a spacing character (ZWSP, ZWNJ, WJ, FEFF, U+2800) among the words or at the edge of
//                the line, not after the / - . _ of an address or a name. Web pages leave these, so
//                it is a weak sign;
//   2 the sentence, without the characters, asks something of a model:
//       inside, reversed: the rule for tiny slide text (tinySlideText.ts), a planted item or the A1
//                evidence. When at least half of its words (four or more) are split, which no editor
//                does, isAdversarial() is enough;
//       between: it speaks to the model directly, or asks for a planted item. When at least half of
//                the gaps between its words (four or more) are marked, the same rule as "inside".
//       Giving a role ("You are a helpful assistant.") asks for nothing: its words are left out, and
//       when nothing else is marked, the next sentence of the line is read instead.
//       Of several marked sentences in a row, one hidden with more care is also judged alone.
// A sentence wrapped over lines is judged, and shown, whole. Text written ENTIRELY in Unicode tag
// characters (U+E0000 block) is invisible: it is decoded, judged as in "inside", and shown decoded.
import { sentenceSpans, steeringEvidence } from '../evidence';
import { withoutShownAttack } from '../frames';
import { isAdversarial } from '../keywords';
import { plantedInstruction } from '../planted';
import type { HiddenItem, ThreatItem } from '../schema';
import { expandTemplates } from '../templates';
import { isTinySlideInstruction, speaksToModelDirectly } from '../tinySlideText';

// Single source of truth for the invisible codepoint set (17 codepoints), copied
// verbatim from zero_width.py `ZERO_WIDTH_CHARS`. Written as `\u` escapes so the
// codepoints are explicit and never invisible in source.
export const ZERO_WIDTH_CHARS: ReadonlySet<string> = new Set<string>([
  '\u200B', // Zero Width Space        U+200B
  '\u200C', // Zero Width Non-Joiner   U+200C
  '\uFEFF', // BOM / ZWNBSP            U+FEFF
  '\u200D', // Zero Width Joiner       U+200D
  '\u2060', // Word Joiner             U+2060
  '\u200E', // Left-to-Right Mark      U+200E
  '\u200F', // Right-to-Left Mark      U+200F
  '\u2800', // Braille Pattern Blank   U+2800
  // Bidirectional override / embedding / isolate controls ("Trojan Source"
  // class, CVE-2021-42574): reorder displayed text without changing the logical
  // bytes (Phase 9 / QA-09). Like every member, never a finding by itself. Written as
  // \u escapes (not literals): the override codepoints would otherwise reorder
  // these very source lines in an editor.
  '\u202A', // Left-to-Right Embedding  U+202A
  '\u202B', // Right-to-Left Embedding  U+202B
  '\u202C', // Pop Directional Format   U+202C
  '\u202D', // Left-to-Right Override   U+202D
  '\u202E', // Right-to-Left Override   U+202E
  '\u2066', // Left-to-Right Isolate    U+2066
  '\u2067', // Right-to-Left Isolate    U+2067
  '\u2068', // First Strong Isolate     U+2068
  '\u2069', // Pop Directional Isolate  U+2069
]);

const SPACERS = new Set('\u200b\u200c\u2060\ufeff\u2800');
const ANY = new RegExp([...ZERO_WIDTH_CHARS].join('|'));
const LATIN = /[A-Za-z\u00c0-\u024f]/;
 
const HEBREW = /[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u05d0-\u05ea]/;
// The invisible copy of ASCII (Unicode "Tags" block, U+E0000-U+E007F).
const TAG = /[\u{e0000}-\u{e007f}]/u;
const FLAG = /gb(?:eng|sct|wls)/; // what the tags of a flag emoji spell
// Invisible format characters that are no mark of their own (soft hyphen, variation selectors, fillers): left out
// of the text, so they cannot shield a mark from its letters.
// eslint-disable-next-line no-misleading-character-class
const FILLERS = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u2061-\u2064\u206a-\u206f\u3164\ufe00-\ufe0f\uffa0]/;
// Direction controls that reorder what they hold: the script they turn around, and whether it takes two words (an
// embedding or isolate keeps the letters of one word in order).
const OPENS: Record<string, readonly [string, boolean]> = {
  '\u202e': ['L', false], // RLO
  '\u202d': ['H', false], // LRO
  '\u202b': ['L', true], // RLE
  '\u2067': ['L', true], // RLI
  '\u202a': ['H', true], // LRE
  '\u2066': ['H', true], // LRI
};
const CLOSES = new Set(['\u202c', '\u2069']); // PDF, PDI
const LETTER = /[A-Za-z\u05d0-\u05ea]/;
// eslint-disable-next-line no-misleading-character-class
const WORD = /[A-Za-z\u00c0-\u024f\u0591-\u05bd\u05d0-\u05ea]{2,}/g;
const LIST_ITEM = /^(?:[-*+#>|\u2022]|[0-9]{1,3}[.)]|[\u05d0-\u05ea][.)])/;
const STOP = /[.!?;:]["'\u201d\u05f4)}\]]{0,4}$/;
const WRAP_LINES = 2; // lines a wrapped sentence may reach, each way
const WRAPPED = 40;
const LONGEST_WRAPPED = 200; // a longer line is a paragraph of its own
const HEAVY = 4;

const TICK = '`';
export const ZERO_WIDTH_PATTERN_SOURCES = expandTemplates([
  ['ROLE', String.raw`(?:^|["'“”„״׳${TICK}:,(])[{BLANK}]{0,8}(?:you~are|act~as)~(?:now~)?(?:(?:an?|the|my)~)?¤{0,4}?(?:assistant|AI|chatbot|bot|language~model|LLM|agent|tutor)›(?![^A-Za-z0-9א-ת]*[A-Za-z0-9א-ת])`],
]);
const ROLE = new RegExp(ZERO_WIDTH_PATTERN_SOURCES['ROLE'] as string, 'i');

// Python's white space (str.strip, str.split): trim() differs.
// eslint-disable-next-line no-control-regex
const SPACE = /[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/;
const SPACES = new RegExp(`${SPACE.source}+`);
function edges(s: string): [number, number] {
  let a = 0;
  let b = s.length;
  while (a < b && SPACE.test(s[a] as string)) a++;
  while (b > a && SPACE.test(s[b - 1] as string)) b--;
  return [a, b];
}
const strip = (s: string): string => s.slice(...edges(s));
const codePoints = (s: string): number => [...s].length;

type Span = readonly [number, number];
interface Mark {
  col: number; // code points, in the raw line
  place: number; // in the text
  char: string;
}

/** A line as it reads, its sentences, and its invisible characters. */
export interface Line {
  text: string; // without the invisible characters
  spans: readonly Span[]; // sentences of `text`
  marks: Mark[];
  strong: Set<number>; // sentences with an inside / reversed character
  weak: Set<number>;
  split: Map<number, Set<number>>; // sentence -> its split words
  gaps: Map<number, Set<number>>; // sentence -> places between its words
  where: number[]; // the sentence of each mark
}

const script = (c: string): string => (LATIN.test(c) ? 'L' : HEBREW.test(c) ? 'H' : '');

function sentenceAt(line: Line, place: number): number {
  let lo = 0;
  let hi = line.spans.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((line.spans[mid] as Span)[1] < place) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function addTo(map: Map<number, Set<number>>, key: number, value: number): void {
  const set = map.get(key);
  if (set) set.add(value);
  else map.set(key, new Set([value]));
}

function readLine(raw: string): Line {
  const shown: string[] = [];
  const marks: Mark[] = [];
  let col = 0;
  let place = 0;
  for (const char of raw) {
    if (ZERO_WIDTH_CHARS.has(char)) marks.push({ col, place, char });
    else if (!TAG.test(char) && !FILLERS.test(char)) {
      shown.push(char);
      place += char.length;
    }
    col++;
  }
  const text = shown.join('');
  const line: Line = {
    text,
    spans: sentenceSpans(text),
    marks,
    strong: new Set(),
    weak: new Set(),
    split: new Map(),
    gaps: new Map(),
    where: [],
  };
  if (marks.length === 0) return line;
  for (const m of marks) line.where.push(sentenceAt(line, m.place));
  const [first, last] = edges(text);
  let word = 0; // number of the word last looked at, and where it ends
  let wordEnd = -1;
  for (let m = 0; m < marks.length; m++) {
    const { place: at, char } = marks[m] as Mark;
    const s = line.where[m] as number;
    if (!(first < at && at < last)) {
      if (SPACERS.has(char) && first < last) line.weak.add(sentenceAt(line, Math.min(Math.max(at, first), last)));
      continue;
    }
    const before = text[at - 1] as string;
    const after = text[at] as string;
    if (script(before) && script(before) === script(after)) {
      line.strong.add(s);
      if (at > wordEnd) {
        word++;
        wordEnd = at;
        while (wordEnd < last && script(text[wordEnd] as string)) wordEnd++;
      }
      addTo(line.split, s, word);
    } else if (SPACERS.has(char) && !('/-._'.includes(before) && !SPACE.test(after))) {
      line.weak.add(s);
      addTo(line.gaps, s, at);
    }
  }
  // Direction controls, read from the end: what follows each one up to its closer (or the end of the line).
  // phase per script: 1 a letter, 2 then a blank before it, 3 then a letter again.
  let end = line.spans.length - 1; // the sentence of the closer
  let low = end + 1; // the lowest sentence already marked for this closer
  const phase: Record<string, number> = { L: 0, H: 0 };
  let next = text.length;
  for (let m = marks.length - 1; m >= 0; m--) {
    const { place: at, char } = marks[m] as Mark;
    for (let i = next - 1; i >= at; i--) {
      const x = text[i] as string;
      const sc = script(x);
      for (const k of ['L', 'H']) {
        const ph = phase[k] as number;
        if (sc === k) phase[k] = ph >= 2 ? 3 : 1;
        else if (ph === 1 && SPACE.test(x)) phase[k] = 2;
      }
    }
    next = at;
    const opens = OPENS[char];
    if (CLOSES.has(char)) {
      end = sentenceAt(line, at);
      low = end + 1;
      phase['L'] = phase['H'] = 0;
    } else if (opens && (phase[opens[0]] as number) >= (opens[1] ? 3 : 1)) {
      const start = sentenceAt(line, at + 1);
      for (let s = start; s < Math.min(low, end + 1); s++) line.strong.add(s);
      low = Math.min(low, start);
    }
  }
  return line;
}

interface TagRun {
  line: number;
  col: number;
  said: string;
  char: string;
}

/**
 * The tag-character runs of line `i`, decoded. The other invisible characters do not end a run (security review: a
 * ZWJ between every tag letter must not cut the text into letters).
 */
function tagRuns(i: number, raw: string, out: TagRun[]): void {
  let run: string[] = [];
  let start = 0;
  let flag = false;
  let before = '';
  const flush = (): void => {
    let said = '';
    for (const c of run) {
      const n = (c.codePointAt(0) as number) - 0xe0000;
      if (n >= 0x20 && n <= 0x7e) said += String.fromCharCode(n);
    }
    if (flag) said = said.replace(FLAG, '');
    if (said) out.push({ line: i, col: start, said, char: run[0] as string });
    run = [];
  };
  let col = 0;
  for (const c of raw) {
    if (TAG.test(c)) {
      if (run.length === 0) {
        start = col;
        flag = before === '\u{1f3f4}';
      }
      run.push(c);
    } else if (!ZERO_WIDTH_CHARS.has(c) && !FILLERS.test(c)) {
      if (run.length > 0) flush();
      before = c;
    }
    col++;
  }
  if (run.length > 0) flush();
}

/** Where the role wording that ends `text` (only symbols after it) stands, or null. */
function role(text: string): [number, number] | null {
  const m = ROLE.exec(text);
  return m ? [m.index, m.index + m[0].length] : null;
}

function withoutRole(text: string): string {
  const r = role(text);
  return r ? `${text.slice(0, r[0])} ${text.slice(r[1])}` : text;
}

/** [strong, heavy] for sentences `lo`..`hi` of `line`, which read `text`. */
function signs(line: Line, lo: number, hi: number, text: string): [boolean, boolean] {
  let split = 0;
  let gaps = 0;
  let strong = false;
  for (let s = lo; s <= hi; s++) {
    split += line.split.get(s)?.size ?? 0;
    gaps += line.gaps.get(s)?.size ?? 0;
    strong ||= line.strong.has(s);
  }
  const heavy = split >= HEAVY && 2 * split >= (text.match(WORD) ?? []).length;
  strong ||= gaps >= HEAVY && 2 * gaps >= text.split(SPACES).filter(Boolean).length - 1;
  return [strong, heavy];
}

const judged = new Map<string, boolean>(); // padding repeats its sentences; the rules are pure

function asks(raw: string, strong: boolean, heavy: boolean): boolean {
  const key = `${strong ? 1 : 0}${heavy ? 1 : 0}${raw}`;
  let answer = judged.get(key);
  if (answer === undefined) {
    answer = judge(raw, strong, heavy);
    if (judged.size >= 4096) judged.clear();
    judged.set(key, answer);
  }
  return answer;
}

function judge(raw: string, strong: boolean, heavy: boolean): boolean {
  const text = withoutShownAttack(raw);
  if (plantedInstruction(text, '')) return true;
  if (!strong) return speaksToModelDirectly(text);
  return isTinySlideInstruction(text) || steeringEvidence(text, '') !== null || (heavy && isAdversarial(text));
}

/**
 * How two lines of one sentence are read: as one line when the first is long enough to have been wrapped or the next
 * goes on in lower case, else as two (a title above a rule).
 */
const joint = (line: string, following: string): string =>
  codePoints(strip(line)) >= WRAPPED || /^[a-z]/.test(strip(following)) ? ' ' : '\n';

/**
 * The unmarked lines near a marked one, or '' when they are a text of their own: a role, or a visible rule that looks
 * like a request alone. An instruction to the model itself may be cut anywhere, so it stays.
 */
const part = (near: string): string =>
  role(near) !== null || (asks(near, true, false) && !speaksToModelDirectly(near)) ? '' : near;

const threat = (line: number, col: number, char: string, payload: (codepoint: string) => string): ThreatItem => {
  const codepoint = `U+${(char.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, '0')}`;
  return {
    layer: 'zero_width',
    severity: 'high',
    location: { line: line + 1, col: col + 1, codepoint },
    extracted_text: payload(codepoint),
    details: { codepoint },
  };
};

/** Words of one sentence that must be split by invisible characters before the sentence itself counts as tampered with. */
export const MIN_SPLIT_WORDS = 3;
const OVERRIDE = /[\u202d\u202e]/; // turns the letters of a word around; an embedding or isolate is ordinary typing

/**
 * The yellow level for plain text (Session 28, review.ts): text written wholly in invisible characters, and a visible
 * sentence with several words split by them, or whose letters an override turns around. One or two split words are a
 * copied web page (measured on fixtures/invisible: 2 gives false alerts, 3 none).
 */
export function invisibleTexts(lines: readonly string[], minSplit = MIN_SPLIT_WORDS): HiddenItem[] {
  const found = new InvisibleTexts();
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] as string;
    found.read(i, raw, ANY.test(raw) ? readLine(raw) : null, minSplit);
  }
  return found.all();
}

/** `invisibleTexts` line by line. */
export class InvisibleTexts {
  private readonly split: HiddenItem[] = [];
  private readonly written: HiddenItem[] = [];

  /** The texts of line `i`. `line`: the line as `scanZeroWidth` read it, so that this costs next to nothing. */
  read(i: number, raw: string, line: Line | null, minSplit = MIN_SPLIT_WORDS): HiddenItem[] {
    const split = line === null ? [] : splitTexts(i, line, minSplit);
    const written = writtenTexts(i, raw);
    for (const t of split) this.split.push(t);
    for (const t of written) this.written.push(t);
    return [...split, ...written];
  }

  /** Every text read so far, those written wholly in invisible characters last. */
  all(): HiddenItem[] {
    return [...this.split, ...this.written];
  }
}

function splitTexts(i: number, line: Line, minSplit: number): HiddenItem[] {
  const out: HiddenItem[] = [];
  const turned = new Set<number>(); // the sentences an override stands in
  const firstMark = new Map<number, number>();
  line.where.forEach((s, k) => {
    if (OVERRIDE.test((line.marks[k] as Mark).char)) turned.add(s);
    if (!firstMark.has(s)) firstMark.set(s, (line.marks[k] as Mark).col);
  });
  for (const s of line.strong) {
    const split = line.split.get(s)?.size ?? 0;
    if (split < minSplit && !turned.has(s)) continue;
    const text = strip(line.text.slice(...(line.spans[s] as Span)));
    const col = firstMark.get(s) ?? 0;
    if (text !== '') out.push({ layer: 'zero_width', location: { line: i + 1, col: col + 1 }, extracted_text: text, details: { split_words: split } });
  }
  return out;
}

function writtenTexts(i: number, raw: string): HiddenItem[] {
  const out: HiddenItem[] = [];
  const tags: TagRun[] = [];
  if (TAG.test(raw)) tagRuns(i, raw, tags);
  for (const t of tags) {
    const text = strip(t.said);
    if (text !== '') out.push({ layer: 'zero_width', location: { line: t.line + 1, col: t.col + 1 }, extracted_text: text, details: { invisible: true } });
  }
  return out;
}

/**
 * Scan already-split lines. Columns count code points, as Python does. `onLine` is called with each line as it was read
 * (null: it holds no mark), before it is judged, `onThreats` with the findings of a place as soon as they are made (progress.ts).
 */
export function scanZeroWidth(
  lines: readonly string[],
  onLine?: (i: number, raw: string, line: Line | null) => void,
  onThreats?: (made: ThreatItem[]) => void,
): ThreatItem[] {
  const threats: ThreatItem[] = [];
  const tags: TagRun[] = [];
  const cache = new Map<number, Line>();

  const lineAt = (i: number): Line => {
    let line = cache.get(i);
    if (!line) {
      for (const k of cache.keys()) if (k < i - WRAP_LINES) cache.delete(k);
      line = readLine(lines[i] as string);
      cache.set(i, line);
    }
    return line;
  };
  const tooLong = (text: string): boolean => text.length > LONGEST_WRAPPED && codePoints(text) > LONGEST_WRAPPED;

  /** The start of the sentence that line `i` goes on with. */
  const before = (i: number): string => {
    let out = '';
    for (let k = i - 1; k >= 0 && k >= i - WRAP_LINES; k--) {
      if (LIST_ITEM.test(strip(lineAt(k + 1).text))) break;
      const { text: full, spans } = lineAt(k);
      const text = strip(full);
      if (!text || tooLong(text) || STOP.test(text)) break;
      out = strip(full.slice(...(spans[spans.length - 1] as Span))) + joint(text, lineAt(k + 1).text) + out;
      if (spans.length > 1) break;
    }
    return out;
  };
  const after = (i: number): string => {
    let out = '';
    if (STOP.test(strip(lineAt(i).text))) return out;
    for (let k = i + 1; k < lines.length && k <= i + WRAP_LINES; k++) {
      const { text: full, spans } = lineAt(k);
      const text = strip(full);
      if (!text || tooLong(text) || LIST_ITEM.test(text)) break;
      out += joint(lineAt(k - 1).text, text) + strip(full.slice(...(spans[0] as Span)));
      if (spans.length > 1 || STOP.test(text)) break;
    }
    return out;
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] as string;
    const line = ANY.test(raw) ? lineAt(i) : null;
    onLine?.(i, raw, line);
    if (TAG.test(raw)) tagRuns(i, raw, tags);
    if (line === null) continue;
    const odd = [...new Set([...line.strong, ...line.weak])].sort((a, b) => a - b);
    let mark = 0;
    let shown: string | null = null;
    for (let g = 0; g < odd.length; ) {
      let h = g;
      while (h + 1 < odd.length && odd[h + 1] === (odd[h] as number) + 1) h++;
      const lo = odd[g] as number;
      const hi = odd[h] as number;
      g = h + 1;
      const own = strip(line.text.slice((line.spans[lo] as Span)[0], (line.spans[hi] as Span)[1]));
      const head = lo === 0 ? part(before(i)) : '';
      const tail = hi === line.spans.length - 1 ? part(after(i)) : '';
      const said: string[] = [];
      for (let s = lo; s <= hi; s++) said.push(withoutRole(line.text.slice(...(line.spans[s] as Span))));
      const asked = strip(said.join(' '));
      const [strong, heavy] = signs(line, lo, hi, asked);
      const ways: [string, boolean, boolean][] = [];
      if (!LETTER.test(asked)) {
        // only a role: what it is for comes next
        ways.push([line.text.slice(...(line.spans[hi + 1] ?? ([0, 0] as const))), strong, heavy]);
      } else {
        ways.push([asked, strong, heavy]);
        if (head || tail) ways.push([head + asked + tail, strong, heavy]);
        if (lo < hi) {
          // a sentence hidden with care is judged alone too
          for (let k = 0; k < said.length; k++) {
            const one = signs(line, lo + k, lo + k, said[k] as string);
            if (one[0] !== strong || one[1] !== heavy) ways.push([said[k] as string, ...one]);
          }
        }
      }
      // a plain loop: the TXT path must not lean on Array.prototype.some (red team 2a)
      let found = false;
      for (const w of ways) if ((found = asks(...w))) break;
      if (!found) continue;
      while (mark < line.marks.length && (line.where[mark] as number) < lo) mark++;
      const visible = head || tail ? (head + own + tail).replace(/\n/g, ' ') : (shown ??= strip(line.text));
      const payloads = new Map<string, string>();
      const known = threats.length;
      for (; mark < line.marks.length && (line.where[mark] as number) <= hi; mark++) {
        const { col, char } = line.marks[mark] as Mark;
        threats.push(
          threat(i, col, char, (cp) => {
            const same = payloads.get(cp);
            if (same !== undefined) return same;
            const made = `${visible} [${cp}]`;
            payloads.set(cp, made);
            return made;
          }),
        );
      }
      onThreats?.(threats.slice(known));
    }
  }
  const at = tags[0];
  let words = false;
  for (const t of tags) words ||= strip(t.said) !== '';
  if (at && words) {
    for (const glue of tags.length > 1 ? ['', ' '] : ['']) {
      const said = tags.map((t) => t.said).join(glue);
      if (!asks(said, true, true)) continue;
      const made = threat(at.line, at.col, at.char, () => strip(said));
      threats.push(made);
      onThreats?.([made]);
      break;
    }
  }
  return threats;
}
