// Visual → logical reordering for one PDF text line (Hebrew / Arabic mixed with Latin and digits).
//
// A PDF draws glyphs left to right. Producers such as Word, PowerPoint and Canva therefore store right-to-left
// text in VISUAL order ("םולש" for "שלום"), and the engine must read it back in LOGICAL order before the
// keyword rules or the card can use it. The caller sorts a line's glyphs by x (pure visual order); this module
// runs the Unicode Bidirectional Algorithm (UAX #9) resolution on that visual string. For the single-paragraph
// cases found in documents (embedding depth ≤ 2: RTL text with LTR words and numbers inside it, or the
// reverse) the reordering is its own inverse, so applying it to visual text yields logical text. This is
// the approach of pdf.js's own text layer.
//
// Ported from pdf.js `src/core/bidi.js` (Copyright Mozilla Foundation, Apache License 2.0,
// https://github.com/mozilla/pdf.js), with two changes:
//   1. characters above U+00FF are classified by Unicode general category (pdf.js treats them all as strong
//      LTR, which glues en-dash ranges "14:00–17:00", bullets and typographic quotes into Latin runs);
//   2. the paragraph direction comes from the line's visual edges (see `baseIsRtl`), not a 30% ratio.
// Brackets are NOT mirrored (UAX #9 rule L4 is skipped, as in pdf.js): Word stores the LOGICAL bracket for the
// mirrored glyph it draws ("(" at the right end of "(ראו סעיף 3.2)"), measured on every Hebrew Word PDF of the
// realistic dev set (2026-12-07). Mirroring turned "(20 נקודות)" into ")20 נקודות(".

type BidiClass = 'L' | 'R' | 'AL' | 'EN' | 'ES' | 'ET' | 'AN' | 'CS' | 'NSM' | 'BN' | 'B' | 'S' | 'WS' | 'ON';

// Latin-1 (U+0000–U+00FF) classes, run-length encoded from pdf.js `baseTypes`.
const LATIN1_RUNS: ReadonlyArray<[BidiClass, number]> = [
  ['BN', 9], ['S', 1], ['B', 1], ['S', 1], ['WS', 1], ['B', 1], ['BN', 14], ['B', 3], ['S', 1], ['WS', 1],
  ['ON', 2], ['ET', 3], ['ON', 5], ['ES', 1], ['CS', 1], ['ES', 1], ['CS', 2], ['EN', 10], ['CS', 1], ['ON', 6],
  ['L', 26], ['ON', 6], ['L', 26], ['ON', 4], ['BN', 6], ['B', 1], ['BN', 26], ['CS', 1], ['ON', 1], ['ET', 4],
  ['ON', 4], ['L', 1], ['ON', 2], ['BN', 1], ['ON', 2], ['ET', 2], ['EN', 2], ['ON', 1], ['L', 1], ['ON', 3],
  ['EN', 1], ['L', 1], ['ON', 5], ['L', 23], ['ON', 1], ['L', 31], ['ON', 1], ['L', 8],
];
const LATIN1: BidiClass[] = LATIN1_RUNS.flatMap(([c, n]) => Array<BidiClass>(n).fill(c));

const P_OR_S = /[\p{P}\p{S}]/u;
const MARK = /\p{M}/u;
const DIGIT = /\p{Nd}/u;
const NUMBER_OTHER = /\p{No}/u; // superscripts / subscripts such as ² ⁵ ₂
const SPACE = /\p{Zs}/u;

function classOf(ch: string): BidiClass {
  const c = ch.codePointAt(0) ?? 0;
  if (c <= 0xff) return LATIN1[c] ?? 'ON';
  if (c >= 0x0590 && c <= 0x05ff) return MARK.test(ch) ? 'NSM' : 'R';
  if ((c >= 0x0660 && c <= 0x0669) || c === 0x066b || c === 0x066c) return 'AN';
  if (c >= 0x06f0 && c <= 0x06f9) return 'EN';
  if (
    (c >= 0x0600 && c <= 0x08ff) ||
    (c >= 0xfb1d && c <= 0xfdff) || // Hebrew + Arabic presentation forms
    (c >= 0xfe70 && c <= 0xfeff)
  ) {
    return MARK.test(ch) ? 'NSM' : c <= 0xfb4f ? 'R' : 'AL';
  }
  if (MARK.test(ch)) return 'NSM';
  if (c === 0x2212) return 'ES'; // minus sign
  if (c === 0x2213 || (c >= 0x2030 && c <= 0x2034) || (c >= 0x20a0 && c <= 0x20cf)) return 'ET'; // ∓ ‰ ′ currency
  if (DIGIT.test(ch) || (NUMBER_OTHER.test(ch) && /\d/.test(ch.normalize('NFKC')))) return 'EN';
  if (SPACE.test(ch)) return 'WS';
  if (c === 0x200e) return 'L';
  if (c === 0x200f) return 'R';
  if ((c >= 0x200b && c <= 0x200d) || c === 0x2060 || c === 0xfeff) return 'BN';
  if (P_OR_S.test(ch)) return 'ON';
  return 'L';
}

const RTL_SHARE = 0.3;

const isStrongRtl = (t: BidiClass): boolean => t === 'R' || t === 'AL';

/** True when `text` holds a right-to-left letter (Hebrew or Arabic): only such lines are reordered. */
export function hasRtl(text: string): boolean {
  for (const ch of text) if (isStrongRtl(classOf(ch))) return true;
  return false;
}

/** True when `text` holds a strong letter of either direction (Latin, Hebrew, ...). */
export function hasLetter(text: string): boolean {
  for (const ch of text) {
    const t = classOf(ch);
    if (t === 'L' || isStrongRtl(t)) return true;
  }
  return false;
}

// List markers sit at the START of a paragraph: the left edge of a left-to-right one, the right edge of a
// right-to-left one. (Not '-' or '·': a hyphen or a separator can end a line.)
const BULLETS = new Set(['•', '◦', '▪', '▫', '●', '○', '■', '□', '►', '▸', '➢', '➤', '◆', '◇', '✓', '✔']);
// Sentence-final marks sit at the END of a paragraph: the right edge of a left-to-right one, the left edge of a
// right-to-left one (an English sentence typed in a right-to-left Word paragraph ends at the left: ".in your answer").
const END_MARKS = new Set(['.', '!', '?', ':']);

/**
 * Paragraph direction of a line given in VISUAL order.
 *  1. A list marker at exactly one edge of the line marks where the paragraph starts; otherwise a sentence-final
 *     mark at exactly one edge marks where it ends.
 *  2. Otherwise a right-to-left paragraph starts at the right edge, so the rightmost strong letter decides.
 *  3. When that letter is Latin, the line is still right-to-left if it ENDS (left edge) in a right-to-left letter
 *     and at least 30% of its strong letters are right-to-left (pdf.js's threshold): a Hebrew sentence that opens
 *     with English names. An English sentence with one Hebrew word stays left to right.
 */
function baseIsRtl(chars: readonly string[], types: readonly BidiClass[]): boolean {
  const visible = chars.filter((c) => !/\s/u.test(c));
  const first = visible[0];
  const lastCh = visible[visible.length - 1];
  const leftBullet = first !== undefined && BULLETS.has(first);
  const rightBullet = lastCh !== undefined && BULLETS.has(lastCh);
  if (leftBullet !== rightBullet) return rightBullet;
  // A single mark only: a run of them ("...", "?!") can open a line as well as end one.
  const second = visible[1];
  const beforeLast = visible[visible.length - 2];
  const leftMark = first !== undefined && END_MARKS.has(first) && !(second !== undefined && END_MARKS.has(second));
  const rightMark =
    lastCh !== undefined && END_MARKS.has(lastCh) && !(beforeLast !== undefined && END_MARKS.has(beforeLast));
  if (leftMark !== rightMark) return leftMark;

  let right: BidiClass | null = null;
  let left: BidiClass | null = null;
  let rtl = 0;
  let ltr = 0;
  for (const t of types) {
    if (t === 'L' || isStrongRtl(t)) {
      if (left === null) left = t;
      right = t;
      if (t === 'L') ltr++;
      else rtl++;
    }
  }
  if (right !== null && isStrongRtl(right)) return true;
  return left !== null && isStrongRtl(left) && rtl >= RTL_SHARE * (rtl + ltr);
}

function reverseRange<T>(arr: T[], start: number, end: number): void {
  for (let i = start, j = end - 1; i < j; i++, j--) {
    const tmp = arr[i] as T;
    arr[i] = arr[j] as T;
    arr[j] = tmp;
  }
}

/**
 * Reorder one line from visual order (glyphs left to right) to logical (reading) order. A line with no
 * right-to-left letter is returned unchanged, unless `rtl` says the line belongs to a right-to-left paragraph
 * (then it is read right to left whatever it holds).
 */
export function visualToLogical(visual: string, rtl = false): string {
  const chars = Array.from(visual);
  const n = chars.length;
  const types = chars.map(classOf);
  if (!rtl && !types.some((t) => isStrongRtl(t) || t === 'AN')) return visual;

  const startLevel = rtl || baseIsRtl(chars, types) ? 1 : 0;
  const e: BidiClass = startLevel === 1 ? 'R' : 'L';
  const sor = e;
  const eor = e;

  // W1: NSM takes the type of the previous character.
  let last: BidiClass = sor;
  for (let i = 0; i < n; i++) {
    if (types[i] === 'NSM') types[i] = last;
    else last = types[i] as BidiClass;
  }
  // W2: EN after AL becomes AN.  W3: AL → R.
  last = sor;
  for (let i = 0; i < n; i++) {
    const t = types[i];
    if (t === 'EN') types[i] = last === 'AL' ? 'AN' : 'EN';
    else if (t === 'R' || t === 'L' || t === 'AL') last = t;
  }
  for (let i = 0; i < n; i++) if (types[i] === 'AL') types[i] = 'R';
  // W4: a single ES between ENs, a single CS between two numbers of the same type.
  for (let i = 1; i < n - 1; i++) {
    if (types[i] === 'ES' && types[i - 1] === 'EN' && types[i + 1] === 'EN') types[i] = 'EN';
    else if (types[i] === 'CS' && (types[i - 1] === 'EN' || types[i - 1] === 'AN') && types[i + 1] === types[i - 1]) {
      types[i] = types[i - 1] as BidiClass;
    }
  }
  // W5: a run of ET next to an EN becomes EN.
  for (let i = 0; i < n; i++) {
    if (types[i] !== 'EN') continue;
    for (let j = i - 1; j >= 0 && types[j] === 'ET'; j--) types[j] = 'EN';
    for (let j = i + 1; j < n && types[j] === 'ET'; j++) types[j] = 'EN';
  }
  // W6: remaining separators and terminators are neutral.
  for (let i = 0; i < n; i++) {
    const t = types[i];
    if (t === 'WS' || t === 'ES' || t === 'ET' || t === 'CS' || t === 'BN' || t === 'S' || t === 'B') types[i] = 'ON';
  }
  // W7: EN after L (or at the start of an LTR paragraph) is L.
  last = sor;
  for (let i = 0; i < n; i++) {
    const t = types[i];
    if (t === 'EN') types[i] = last === 'L' ? 'L' : 'EN';
    else if (t === 'R' || t === 'L') last = t;
  }
  // N1 / N2: a run of neutrals takes the direction of its surroundings when both sides agree, else the base.
  for (let i = 0; i < n; i++) {
    if (types[i] !== 'ON') continue;
    let end = i + 1;
    while (end < n && types[end] === 'ON') end++;
    let before: BidiClass = sor;
    for (let j = i - 1; j >= 0; j--) {
      const t = types[j];
      if (t === 'L') { before = 'L'; break; }
      if (t === 'R' || t === 'EN' || t === 'AN') { before = 'R'; break; }
    }
    let after: BidiClass = eor;
    for (let j = end; j < n; j++) {
      const t = types[j];
      if (t === 'L') { after = 'L'; break; }
      if (t === 'R' || t === 'EN' || t === 'AN') { after = 'R'; break; }
    }
    types.fill(before === after ? before : e, i, end);
    i = end - 1;
  }
  // I1 / I2: implicit levels.
  const levels = types.map((t) => {
    if (startLevel === 0) return t === 'R' ? 1 : t === 'AN' || t === 'EN' ? 2 : 0;
    return t === 'L' || t === 'AN' || t === 'EN' ? 2 : 1;
  });
  // L2: reverse every run at or above each level, from the highest level down to the lowest odd level.
  let highest = 0;
  let lowestOdd = 99;
  for (const lv of levels) {
    if (lv > highest) highest = lv;
    if (lv & 1 && lv < lowestOdd) lowestOdd = lv;
  }
  for (let level = highest; level >= lowestOdd; level--) {
    let start = -1;
    for (let i = 0; i <= n; i++) {
      if (i < n && (levels[i] as number) >= level) {
        if (start < 0) start = i;
      } else if (start >= 0) {
        reverseRange(chars, start, i);
        reverseRange(levels, start, i);
        start = -1;
      }
    }
  }
  return chars.join('');
}
