// Reading order of a PDF line. A PDF stores glyphs in DRAWING order, which for right-to-left text is often
// visual order. Measured on real files (realistic corpus, 2026-12-06):
//   - Word "Save as PDF": one draw call per Hebrew word, its letters in visual order ("םולש"), words logical;
//   - PowerPoint / Canva: a whole line in visual order;
//   - PyMuPDF-made fixtures: logical letters, each glyph placed right to left.
// Sorting the glyphs by x gives pure visual order in all three cases; bidi.ts then gives logical order.
//
// Only lines that contain a right-to-left letter are rebuilt. Every other line keeps its drawing-order text
// exactly, so Latin extraction (and the parity golden) is unchanged.
import { hasLetter, hasRtl, visualToLogical } from './bidi';
import type { PdfGlyph, PdfSpan } from './extract';

const SPACE = /\s/u;
const LATIN = /\p{Script=Latin}/u;
const PUA = 0xe000; // private-use placeholders for LTR islands (classified L by bidi.ts)
const MAX_ISLANDS = 0x1000;
// A span "moves" when its first and last glyph centres differ by at least this share of the font size.
const STILL = 0.1;
const PUA_RANGE = /[\u{E000}-\u{EFFF}]/u;
/** A whitespace glyph within this share of a letter's (or digit's) width of its centre is drawn on that letter. */
export const COVER_SHARE = 0.4;
/** A whitespace glyph that advances less than this share of the font size takes no room. */
export const ZERO_ADVANCE = 0.1;
/**
 * The on-letter test compares every space with every letter of the line. Above this many comparisons it is skipped
 * (spaces are kept), so a hostile line cannot stretch the scan past its deadline.
 */
export const MAX_COVER_WORK = 1_000_000;
const DIGIT = /\p{Nd}/u;

/**
 * Logical-order text of `spans` (one line, or the kept subset of one line), or null when the spans hold no
 * right-to-left letter or are not upright text (rotated / vertical text keeps drawing order).
 *
 * `spaced` mirrors `joinSpans`' spaced variant for PDFs that drop space glyphs: a space is inserted where two
 * neighbouring glyphs belong to different spans and neither side is already whitespace.
 * `keepSpaces` skips the space clean-up below: the engine also judges that text, so the clean-up (whose inputs a
 * file controls: Tc, Tw, kerning) can only change what is shown, never make a hidden instruction unreadable.
 */
export function orderedText(
  spans: readonly PdfSpan[],
  spaced = false,
  rtlBlock = false,
  keepSpaces = false,
): string | null {
  // A line with no letter at all (digits and punctuation: "14:00–17:00.") inside a block with right-to-left text is
  // the wrapped end of a right-to-left paragraph: Word drew its marks in right-to-left order, so read it that way.
  const neutral = rtlBlock && !spans.some((s) => hasLetter(s.text));
  if (!neutral && !spans.some((s) => hasRtl(s.text))) return null;
  if (!spans.every((s) => s.upright)) return null;

  // Units in visual order, one per span. Inside a span the glyphs follow the span's own drawing direction:
  // left to right as drawn (Word words, PowerPoint lines), or reversed when the span is drawn right to left
  // (PyMuPDF fixtures place each glyph leftwards). A span whose glyphs barely move (a comma and a space drawn
  // at the same spot) follows the direction most spans of the line are drawn in. Spans are then ordered by
  // their x centre. A span with Latin letters and no right-to-left letter is an LTR ISLAND (an English word, a
  // formula such as "(1 + 2/n)ⁿ"): it enters the bidi pass as one unit, so its own order is kept.
  // `measured`: the glyph is not its span's last, so its width is the distance to the next origin, which both
  // engines measure alike (the last glyph's own advance is not: MuPDF's box ignores character spacing).
  interface Placed { g: PdfGlyph; measured: boolean }
  interface Unit { glyphs: Placed[]; x: number; island: boolean; size: number }
  // Fonts without a ToUnicode map can yield private-use code points; then no placeholder is safe to use.
  const useIslands = !spans.some((s) => PUA_RANGE.test(s.text));
  const drift = (s: PdfSpan): number => {
    const g = s.glyphs;
    return g.length >= 2 ? (g[g.length - 1] as PdfGlyph).x - (g[0] as PdfGlyph).x : 0;
  };
  const moves = (s: PdfSpan): boolean => Math.abs(drift(s)) >= STILL * Math.max(1, s.size);
  let leftward = 0;
  let rightward = 0;
  for (const s of spans) {
    if (!moves(s)) continue;
    if (drift(s) < 0) leftward++;
    else rightward++;
  }
  const units: Unit[] = [];
  for (const s of spans) {
    if (s.glyphs.length === 0) continue;
    const drawnLeftward = moves(s) ? drift(s) < 0 : leftward > rightward;
    const last = s.glyphs.length - 1;
    const drawn = s.glyphs.map((g, i): Placed => ({
      // A multi-character glyph (ligature) holds its characters in logical order; put them in visual order.
      g: g.text.length > 1 && hasRtl(g.text) ? { ...g, text: Array.from(g.text).reverse().join('') } : g,
      measured: i < last,
    }));
    const xs = s.glyphs.map((g) => g.x);
    units.push({
      glyphs: drawnLeftward ? drawn.reverse() : drawn,
      x: (Math.min(...xs) + Math.max(...xs)) / 2,
      island: useIslands && LATIN.test(s.text) && !hasRtl(s.text),
      size: s.size,
    });
  }
  // Left to right; ties keep drawing order (stable sort).
  units.sort((a, b) => a.x - b.x);

  // Spaces. Word starts each word's draw call with a space glyph drawn ON the word's first letter, and puts a
  // zero-advance space next to punctuation in the same call (" (", " !"); its real word separators are drawn in
  // calls of their own. Read in x order those extra glyphs put a space inside a word ("'מדגסקר '.") or beside a
  // mark ("( 1951)"). Dropped: a whitespace glyph whose centre lies inside the middle of a letter or digit, and a
  // zero-advance whitespace glyph in a call that also draws a visible glyph. Only measured widths count (see
  // `Placed`). Then each whitespace run keeps its first glyph. (Same rules in the Python engine,
  // _reading_order.py.)
  const isSpace = (g: PdfGlyph): boolean => g.text.trim().length === 0;
  const solid = units.flatMap((u) =>
    u.glyphs.filter((p) => p.measured && (hasLetter(p.g.text) || DIGIT.test(p.g.text))).map((p) => p.g),
  );
  const spaces = units.reduce((n, u) => n + u.glyphs.filter((p) => isSpace(p.g)).length, 0);
  const cover = spaces * solid.length <= MAX_COVER_WORK;
  const onLetter = (x: number): boolean => cover && solid.some((v) => Math.abs(x - v.x) < COVER_SHARE * v.w);
  const flat: Array<{ unit: number; text: string }> = [];
  units.forEach((u, unit) => {
    const drawsVisible = u.glyphs.some((p) => !isSpace(p.g));
    for (const { g, measured } of u.glyphs) {
      if (!keepSpaces && isSpace(g)) {
        const prevSpace = flat.length > 0 && (flat[flat.length - 1] as { text: string }).text.trim().length === 0;
        const zero = drawsVisible && measured && g.w < ZERO_ADVANCE * u.size;
        if (prevSpace || zero || onLetter(g.x)) continue;
      }
      flat.push({ unit, text: g.text });
    }
  });

  // Islands enter the bidi pass as one private-use placeholder each (class L), then are put back.
  const islands: string[] = [];
  let visual = '';
  let prev = '';
  for (let i = 0; i < flat.length; ) {
    const unit = (flat[i] as { unit: number }).unit;
    let j = i;
    let text = '';
    while (j < flat.length && (flat[j] as { unit: number }).unit === unit) text += (flat[j++] as { text: string }).text;
    i = j;
    if (spaced && prev !== '' && !SPACE.test(prev.slice(-1)) && !SPACE.test(text.charAt(0))) visual += ' ';
    prev = text;
    if ((units[unit] as Unit).island && islands.length < MAX_ISLANDS) {
      visual += String.fromCodePoint(PUA + islands.length);
      islands.push(text);
    } else {
      visual += text;
    }
  }
  const logical = Array.from(visualToLogical(visual, neutral))
    .map((c) => {
      const k = (c.codePointAt(0) ?? 0) - PUA;
      return k >= 0 && k < islands.length ? (islands[k] as string) : c;
    })
    .join('');
  return logical.trim();
}

/** The text the engine shows and judges for these spans: logical order for RTL lines, drawing order otherwise. */
export function lineText(spans: readonly PdfSpan[]): string {
  return orderedText(spans) ?? spans.map((s) => s.text).join('').trim();
}
