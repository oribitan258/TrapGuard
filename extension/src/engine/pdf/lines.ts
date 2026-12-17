// PDF line aggregation — the pdf.js page-traversal layer on top of the
// format-agnostic core in aggregate.ts (`joinSpans`). Port of _aggregate.py
// `adversarial_lines` / `_union_bbox`: for each line, keep the spans satisfying a
// concealment predicate; join the concealed lines of one paragraph into a BLOCK
// (a hidden sentence that wraps is judged and revealed as ONE phrase); yield a hit
// when the block's text is adversarial. A one-line block behaves exactly as the
// earlier per-line check, so every earlier detection is kept.
//
// Joining rule (identical in _aggregate.py): two lines that both carry concealed
// text join when both are upright, the lower one's concealed text sits at most
// MAX_LINE_GAP × the font size below the upper one's, their lines overlap
// horizontally (same column), and no other line of the page lies between them in
// that column. Separate hidden lines with visible text between them (an answer key
// typed in white after each question) therefore stay separate findings. "Line" here is
// a column part of a pdf.js row (see `columns`), which matches a PyMuPDF line. A page
// with more joining work than MAX_JOIN_WORK is judged line by line.
import { heFullInstruction, isAdversarial } from '../keywords';
import { plantedInstruction } from '../planted';
import { steeringEvidence, type Evidence } from '../evidence';
import { joinSpans } from '../aggregate';
import type { PdfLine, PdfSpan, Rect } from './extract';
import { orderedText } from './readingOrder';
import { hasRtl } from './bidi';

/** Largest distance between the centres of two joined lines, in font sizes (single to 1.15 spacing ≈ 1.2–1.45). */
export const MAX_LINE_GAP = 1.6;
/** A horizontal gap wider than this many font sizes splits a row into columns (a gutter or a table cell). */
export const COLUMN_GAP = 1.5;
/**
 * Joining compares every concealed line with the open blocks and the lines between them (k² × n). A page
 * above this bound is judged line by line, as before joining existed, so a hostile file cannot stretch the
 * scan past its deadline. Real pages stay far below it (60 hidden lines on a 150-line page ≈ 0.5 M).
 */
export const MAX_JOIN_WORK = 4_000_000;

export interface LineHit {
  phrase: string;
  bbox: Rect;
  /** Every concealed span of the block, line by line. */
  kept: PdfSpan[];
  /** The block's concealed spans per line, top to bottom. */
  lines: PdfSpan[][];
  /** The block's lines that are adversarial on their own (the earlier per-line hits). */
  parts: LineHit[];
  /** The reading direction of each variant the hit was judged with (`readingOrders`), so a part of it is judged the same way. */
  orders: Order[];
  /** The page's visible text when the planted-item rule is on (planted.ts); a part of the hit is judged with it. */
  visible?: string | undefined;
  /** The page's plainly shown text (plain.ts); given together with `visible`. */
  shown?: (() => string) | undefined;
  /** Set when only A1 (evidence.ts) found the block: the caller must see that ALL of it is strongly concealed. */
  evidence?: Evidence;
}

/** A reading's Hebrew direction (`hebrewOrder`). */
export type Order = 'forward' | 'backward' | null;

export function unionBbox(spans: readonly PdfSpan[]): Rect {
  return [
    Math.min(...spans.map((s) => s.bbox[0])),
    Math.min(...spans.map((s) => s.bbox[1])),
    Math.max(...spans.map((s) => s.bbox[2])),
    Math.max(...spans.map((s) => s.bbox[3])),
  ];
}

/**
 * The texts a line's concealed spans can be judged as, in order: logical reading order (right-to-left lines
 * only; drawn spacing, then one space between spans), then the text as drawn (direct, then spaced). A file
 * that stores logical text drawn left to right must not escape by being reordered. Lines without right-to-left
 * text keep the Python-parity direct/spaced pair. `rtlBlock`: another line of the block holds right-to-left text.
 */
const VARIANTS = 6;
/** The variants read by glyph position (`variants`: reading order) and the ones in draw order. */
const READING_VARIANTS: readonly number[] = [0, 1, 4, 5];
const DRAWN_VARIANTS: readonly number[] = [2, 3];

function variants(kept: readonly PdfSpan[], rtlBlock: boolean): string[] {
  const drawn = joinSpans(kept);
  const direct = orderedText(kept, false, rtlBlock);
  if (direct === null) return [drawn.direct, drawn.spaced, drawn.direct, drawn.spaced, drawn.direct, drawn.spaced];
  // The fifth and sixth: reading order with every space glyph kept (readingOrder.ts `keepSpaces`), then also
  // one space between draw calls. Every {clean-up, keep} x {drawn spacing, spaced} pair is judged, so a file
  // cannot glue one word boundary per reading (security review 2026-12-07).
  return [
    direct,
    orderedText(kept, true, rtlBlock) ?? direct,
    drawn.direct,
    drawn.spaced,
    orderedText(kept, false, rtlBlock, true) ?? direct,
    orderedText(kept, true, rtlBlock, true) ?? direct,
  ];
}

/**
 * The block's adversarial phrase: each variant's line texts joined by one space, first adversarial wins.
 * The text is JUDGED with the lines joined by a line break: a line break starts a clause (keywords.ts), so a
 * line whose instruction starts it keeps matching inside the block (security review: a hidden Hebrew
 * imperative after another hidden line must not drop out). No pattern holds a literal space, so every other
 * match is the same either way.
 */
export function blockPhrase(
  lines: readonly (readonly PdfSpan[])[],
  hint: readonly Order[] = [],
  visible?: string,
  shown?: () => string,
): string | null {
  return blockReading(lines, hint, visible, shown)?.phrase ?? null;
}

/** `blockPhrase` with the variant that matched. */
function blockReading(
  lines: readonly (readonly PdfSpan[])[],
  hint: readonly Order[],
  visible?: string,
  shown?: () => string,
): { phrase: string; variant: number } | null {
  const texts = variantTexts(lines);
  const order = orders(texts, hint);
  const shownForward = READING_VARIANTS.some((v) => order[v] === 'forward');
  for (let v = 0; v < VARIANTS; v++) {
    const t = texts[v] ?? [];
    // Step 8b: when the text read by glyph position (what the page shows) is plainly forwards, a reading in DRAW
    // order whose Hebrew is plainly backwards is judged without its Hebrew: reversed words form other words
    // ("טוב" = good, read backwards "בוט" = bot). Its other letters (an English instruction) are still judged. A
    // position reading is never stripped: a decoy paragraph stored the other way round could otherwise make the
    // page's direction strip a hidden instruction's true reading (code review 2026-12-13).
    const strip = shownForward && DRAWN_VARIANTS.includes(v) && order[v] === 'backward';
    const judged = strip ? t.map((x) => x.replace(HE_RUN, ' ')) : t;
    const text = judged.join('\n');
    if (isAdversarial(text, shown) || (visible !== undefined && plantedInstruction(text, visible))) {
      return { phrase: t.join(' '), variant: v };
    }
    // Session 16 (the mirror of rfp01a): when the backwards direction is only INHERITED (from the block or the
    // page, not these lines' own words), this reading may be a hidden instruction stored in logical order and
    // placed mirrored, next to a decoy drawn in visual order. Its Hebrew is then judged whole, but only as a full
    // instruction (`heFullInstruction`): a lone identity word from reversed letters stays clean.
    if (strip && hebrewOrder(t.join(' ')) === null && heFullInstruction(t.join('\n'))) return { phrase: t.join(' '), variant: v };
  }
  return null;
}

/**
 * Session 21: a line of the block is flagged alone, yet the block, read the same way, is not: innocent wording
 * (frames.ts) runs over the line's end ("you asked me to add the phrase / …, done"). Asked only when `blockPhrase`
 * found nothing in the block. A block whose same reading was judged without its Hebrew (it runs backwards), or
 * holds the line in another order, explains nothing: the line's hit stands (code review).
 */
function framedInBlock(lines: readonly (readonly PdfSpan[])[], hint: readonly Order[], part: string, variant: number): boolean {
  const texts = variantTexts(lines);
  return orders(texts, hint)[variant] !== 'backward' && (texts[variant] ?? []).includes(part);
}

/**
 * A1 (evidence.ts) on a whole block that neither of the earlier rules found: the first variant with evidence.
 * A reading that is plainly backwards is skipped (it is judged by its other readings).
 */
export function blockEvidence(
  lines: readonly (readonly PdfSpan[])[],
  hint: readonly Order[],
  visible: string,
  shown?: () => string,
): { phrase: string; evidence: Evidence } | null {
  const texts = variantTexts(lines);
  const order = orders(texts, hint);
  const judged = new Set<string>();
  for (let v = 0; v < VARIANTS; v++) {
    const t = texts[v] ?? [];
    const text = t.join('\n');
    if (order[v] === 'backward' || judged.has(text)) continue;
    judged.add(text);
    const evidence = steeringEvidence(text, visible, shown);
    if (evidence !== null) return { phrase: t.join(' '), evidence };
  }
  return null;
}

/** Every variant's line texts (empty lines dropped). */
function variantTexts(lines: readonly (readonly PdfSpan[])[]): string[][] {
  const rtlBlock = lines.some((l) => l.some((s) => hasRtl(s.text)));
  const per = lines.filter((l) => l.length > 0).map((l) => variants(l, rtlBlock));
  return Array.from({ length: VARIANTS }, (_, v) => per.map((p) => p[v] ?? '').filter((t) => t.length > 0));
}

/** Each variant's direction: its own evidence, else the hint's (a wider text: the block, then the page). */
function orders(texts: readonly string[][], hint: readonly Order[]): Order[] {
  return texts.map((t, v) => hebrewOrder(t.join(' ')) ?? hint[v] ?? null);
}

/**
 * The reading direction of each variant of these lines, falling back to `hint`. A short line often shows too
 * few words to tell (code review 2026-12-08: "טוב יותר לשגיאה" wrapped alone), so a line takes its block's
 * direction and a block its page's.
 */
export function readingOrders(lines: readonly (readonly PdfSpan[])[], hint: readonly Order[] = []): Order[] {
  return orders(variantTexts(lines), hint);
}

/** Hebrew letters and marks, removed from a reading that is plainly backwards. */
const HE_RUN = /[\u0590-\u05FF]+/g;

/** Hebrew final letters: in Hebrew read in order they end a word and never start one. */
const HE_FINALS = 'ךםןףץ';
/** The same five letters in their ordinary form: correct spelling never ends a word with them (common at the start). */
const HE_NON_FINALS = 'כמנפצ';
const HE_WORD = /[א-ת]{2,}/g;
/** Niqqud and cantillation marks (U+0591-U+05C7 without maqaf, paseq, sof pasuq and nun hafukha): not letters. */
const HE_MARKS = /[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7]/g;
/** Geresh, gershayim and their ASCII stand-ins mark an abbreviation (צה"ל, ג'ירפה): its parts are not words. */
const HE_ABBREVIATION = /[׳״'"]/;
/** Token separators: one explicit set, the same in _aggregate.py (JS `\s` and Python `str.split` differ). */
// eslint-disable-next-line no-control-regex -- U+001C-U+001F are separators to Python's str.split; listed so both engines agree
const HE_SPACE = /[\t-\r \u001C-\u001F\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+/;

/**
 * The reading direction a text's Hebrew shows (words of 2+ Hebrew letters). Forward evidence: a word ends with a
 * final letter or starts with the ordinary form of one (כ מ נ פ צ). Backward evidence: the mirror (starts with a
 * final, ends with an ordinary form), so a text and its reversal carry the same amount. 'forward' / 'backward'
 * only when the evidence is strong (3+ words and a fifth of the Hebrew words) and the other direction shows
 * none; else null, and every reading is judged as before step 8b. A file cannot get its true reading skipped with
 * one stray token (code review 2026-12-08): it would need a fifth of the words as junk and no word that ends in a
 * final letter or starts with כ מ נ פ צ. Niqqud is dropped first, and a token holding a geresh or gershayim is
 * skipped: an abbreviation like מנכ"ל splits into parts that end in an ordinary כ.
 */
export function hebrewOrder(text: string): Order {
  const words = text
    .replace(HE_MARKS, '')
    .split(HE_SPACE)
    .filter((tok) => !HE_ABBREVIATION.test(tok))
    .flatMap((tok) => tok.match(HE_WORD) ?? []);
  let fwd = 0;
  let bwd = 0;
  for (const w of words) {
    const last = w.charAt(w.length - 1);
    const first = w.charAt(0);
    if (HE_FINALS.includes(last) || HE_NON_FINALS.includes(first)) fwd++;
    if (HE_FINALS.includes(first) || HE_NON_FINALS.includes(last)) bwd++;
  }
  const strong = (k: number): boolean => k >= 3 && 5 * k >= words.length;
  if (strong(fwd) && bwd === 0) return 'forward';
  if (strong(bwd) && fwd === 0) return 'backward';
  return null;
}

interface KeptLine {
  index: number;
  kept: PdfSpan[];
  /** Centre y of the concealed text (bottom-left origin: larger is higher). */
  cy: number;
  size: number;
  /** Horizontal extent of the column part(s) of the row that hold the concealed text. */
  x0: number;
  x1: number;
  upright: boolean;
  /** The concealed text is not whitespace only (whitespace never bridges two lines). */
  text: boolean;
}

interface Extent {
  index: number;
  cy: number;
  x0: number;
  x1: number;
  spans: Set<PdfSpan>;
}

function overlaps(a0: number, a1: number, b0: number, b1: number): boolean {
  return a0 < b1 && b0 < a1;
}

/**
 * A row's column parts. pdf.js groups a row by baseline across the whole page width, while PyMuPDF keeps one
 * line per text block (column); splitting at wide gaps keeps two columns, or two table cells, apart as the
 * Python engine does.
 */
function columns(line: PdfLine, index: number): Extent[] {
  const out: Extent[] = [];
  let cur: PdfSpan[] = [];
  let right = -Infinity;
  let size = 0;
  const flush = (): void => {
    if (cur.length === 0) return;
    const b = unionBbox(cur);
    out.push({ index, cy: (b[1] + b[3]) / 2, x0: b[0], x1: b[2], spans: new Set(cur) });
  };
  for (const s of [...line.spans].sort((a, b) => a.bbox[0] - b.bbox[0])) {
    if (cur.length > 0 && s.bbox[0] - right > COLUMN_GAP * Math.max(size, s.size)) {
      flush();
      cur = [];
      right = -Infinity;
    }
    cur.push(s);
    right = Math.max(right, s.bbox[2]);
    size = s.size;
  }
  flush();
  return out;
}

/** The concealed lines of a page, joined into blocks (the joining rule at the top of this file). No intent is asked here. */
function concealedBlocks(lines: readonly PdfLine[], keepSpan: (s: PdfSpan) => boolean): { blocks: KeptLine[][]; pageOrders: Order[] } {
  // Every column part of every row, for the "nothing in between" test.
  const rows = lines.map((l, i) => columns(l, i));
  const extents = rows.flat();
  const keptLines: KeptLine[] = [];
  lines.forEach((line, index) => {
    const kept = line.spans.filter(keepSpan);
    if (kept.length === 0) return;
    const parts = (rows[index] ?? []).filter((e) => kept.some((s) => e.spans.has(s)));
    const kb = unionBbox(kept);
    keptLines.push({
      index,
      kept,
      cy: (kb[1] + kb[3]) / 2,
      size: Math.max(...kept.map((s) => s.size)),
      x0: Math.min(...parts.map((e) => e.x0)),
      x1: Math.max(...parts.map((e) => e.x1)),
      upright: kept.every((s) => s.upright),
      text: joinSpans(kept).direct !== '',
    });
  });

  if (keptLines.length === 0) return { blocks: [], pageOrders: [] };

  const joinable = (a: KeptLine, b: KeptLine): boolean => {
    if (!a.upright || !b.upright || !a.text || !b.text) return false;
    const gap = a.cy - b.cy; // b below a
    if (!(gap > 0 && gap <= MAX_LINE_GAP * Math.max(a.size, b.size))) return false;
    if (!overlaps(a.x0, a.x1, b.x0, b.x1)) return false;
    const x0 = Math.min(a.x0, b.x0);
    const x1 = Math.max(a.x1, b.x1);
    return !extents.some(
      (e) => e.index !== a.index && e.index !== b.index && e.cy < a.cy && e.cy > b.cy && overlaps(e.x0, e.x1, x0, x1),
    );
  };
  const k = keptLines.length;
  const join = k * k * Math.max(1, lines.length) <= MAX_JOIN_WORK;

  // Chain top to bottom (stable: equal heights keep page order), then report blocks in page order.
  const blocks: KeptLine[][] = [];
  for (const line of [...keptLines].sort((a, b) => b.cy - a.cy)) {
    const open = join ? blocks.find((blk) => joinable(blk[blk.length - 1] as KeptLine, line)) : undefined;
    if (open) open.push(line);
    else blocks.push([line]);
  }
  blocks.sort((a, b) => Math.min(...a.map((l) => l.index)) - Math.min(...b.map((l) => l.index)));
  // Reading direction: a line's own evidence, else its block's, else the page's (all its concealed text).
  return { blocks, pageOrders: readingOrders(keptLines.map((l) => l.kept)) };
}

/** A block of concealed text, whatever it says. */
export interface HiddenBlock {
  text: string;
  bbox: Rect;
  spans: PdfSpan[];
}

/** Every block of concealed text (the yellow level, hiddenText.ts), read in its own reading direction. */
export function hiddenBlocks(lines: readonly PdfLine[], keepSpan: (s: PdfSpan) => boolean): HiddenBlock[] {
  const { blocks, pageOrders } = concealedBlocks(lines, keepSpan);
  return blocks.map((blk) => {
    const perLine = blk.map((l) => l.kept);
    const spans = perLine.flat();
    return { text: blockText(perLine, readingOrders(perLine, pageOrders)), bbox: unionBbox(spans), spans };
  });
}

/** A gap of at least this share of the font size between two draw calls is a word space (extract.ts). */
const SPAN_GAP = 0.15;

/**
 * One reading of a block, to show: by glyph position, or as drawn when only that runs forwards (logical text placed
 * mirrored). Words drawn one by one with no space glyph get their spaces back.
 */
function blockText(lines: readonly (readonly PdfSpan[])[], order: readonly Order[]): string {
  const texts = variantTexts(lines);
  const drawn = order[0] === 'backward' && order[2] !== 'backward';
  const direct = (texts[drawn ? 2 : 0] ?? []).join(' ');
  const glued = lines.some((l) => {
    if (l.length < 2 || l.some((s) => /\s/u.test(s.text))) return false;
    const row = [...l].sort((a, b) => a.bbox[0] - b.bbox[0]);
    return row.some((s, i) => i > 0 && s.bbox[0] - (row[i - 1] as PdfSpan).bbox[2] >= SPAN_GAP * s.size);
  });
  return glued ? (texts[drawn ? 3 : 1] ?? []).join(' ') : direct;
}

export function adversarialLines(
  lines: readonly PdfLine[],
  keepSpan: (s: PdfSpan) => boolean,
  shown?: () => string,
): LineHit[] {
  const { blocks, pageOrders } = concealedBlocks(lines, keepSpan);
  if (blocks.length === 0) return [];
  // Session 15: the text no span of this layer conceals, for the planted-item rule (planted.ts). Not for z_index,
  // which gives no `shown` (the page's plainly shown text, plain.ts).
  const visible = shown ? lines.map((l) => joinSpans(l.spans.filter((s) => !keepSpan(s))).direct).join('\n') : undefined;
  const hits: LineHit[] = [];
  for (const blk of blocks) {
    const perLine = blk.map((l) => l.kept);
    const blockOrders = readingOrders(perLine, pageOrders);
    const phrase = blk.length === 1 ? null : blockPhrase(perLine, blockOrders, visible, shown);
    const parts: LineHit[] = [];
    for (const l of blk) {
      const hit = blockReading([l.kept], blockOrders, visible, shown);
      if (hit === null || (blk.length > 1 && phrase === null && framedInBlock(perLine, blockOrders, hit.phrase, hit.variant))) continue;
      parts.push({ phrase: hit.phrase, bbox: unionBbox(l.kept), kept: l.kept, lines: [l.kept], parts: [], orders: readingOrders([l.kept], blockOrders), visible, shown });
    }
    if (phrase === null && parts.length === 0 && visible !== undefined) {
      const a1 = blockEvidence(perLine, blockOrders, visible, shown);
      if (a1 !== null) {
        const kept = perLine.flat();
        hits.push({ ...a1, bbox: unionBbox(kept), kept, lines: perLine, parts, orders: blockOrders, visible, shown });
      }
      continue;
    }
    if (phrase === null) {
      // A line can read forwards on its own evidence while the block, without enough evidence, takes the page's
      // backwards direction: the line's hits stand.
      hits.push(...parts);
      continue;
    }
    const kept = perLine.flat();
    hits.push({ phrase, bbox: unionBbox(kept), kept, lines: perLine, parts, orders: blockOrders, visible, shown });
  }
  return hits;
}
