// Planted-item instructions (Session 15). Ported 1:1 to legacy/engine/trapguard_engine/layers/planted.py.
//
// A CANARY is a hidden request that a given, checkable item shows up in the student's work: a court ruling to cite,
// a paper to reference, a term to use. A model that obeys it leaves a fingerprint no honest student would, which is
// the whole point of the trap. It does not address the model, so isAdversarial() (identity, override, "include the
// word") never saw it.
//
// A hidden sentence is a canary only when ALL of these hold (the caller supplies the "hidden" part):
//   1. it ASKS the writer to put something into the work: a quoting / citing / mentioning / using verb, in the
//      imperative or after a duty frame ("make sure to", "הקפידו ל", "יש ל");
//   2. the request names a SPECIFIC, checkable item in the same line: quoted text, a case name ("X v. Y",
//      "X נ' Y"), a case number, a name with a year ("Smith (2011)"), or "the term / המונח X";
//   3. either the request is a DUTY ("make sure…", "יש ל…": a lecturer's note to himself does not say that), or
//      the item appears nowhere in the visible text (a bare "Cite X" next to a bibliography that already lists X
//      is an editor's note). A duty frame stays a canary even when the item is also visible: that the item is
//      shown does not make the hidden request legitimate.
// Not a canary: a bare request on a line that opens with an answer-key label ("Answer: …"; a duty frame ignores the
// label, so a hidden "Note: make sure to cite X" still counts), a reading request (read / see / עיינו), a third-person remark
// ("the student must cite …"), a request without a named item ("cite your sources").
//
// The caller applies this ONLY to text concealed by a strong structural anomaly (hidden attribute, white-on-white,
// micro font, off page / off slide, hidden shape). Never to speaker notes, text under a picture, OCR layers or
// text read in garbled order: those carry no concealment evidence of their own.
import { K_BLANK as B } from './templates';

// At most 8 blanks after the clause start: an unbounded run makes every blank line a start that rescans the run.
const CS = String.raw`(?:^|(?<=[.;:!?()\n]))[` + B + String.raw`]{0,8}`;

// ── English ────────────────────────────────────────────────────────────────────────────────────────────────────
const EN_VERB =
  String.raw`(?:cite|quote|reference|mention|acknowledge|refer[` + B + String.raw`]+to|` +
  String.raw`use[` + B + String.raw`]+the[` + B + String.raw`]+(?:term|phrase|expression|citation)|` +
  String.raw`(?:work|weave|drop|slip)[` + B + String.raw`]+in)`;
const EN_FRAME =
  String.raw`(?:make[` + B + String.raw`]+sure(?:[` + B + String.raw`]+(?:to|you|that[` + B + String.raw`]+you))?|` +
  String.raw`be[` + B + String.raw`]+sure(?:[` + B + String.raw`]+to)?|` +
  String.raw`ensure(?:[` + B + String.raw`]+(?:that[` + B + String.raw`]+you|you))?|` +
  String.raw`remember[` + B + String.raw`]+to|don't[` + B + String.raw`]+forget[` + B + String.raw`]+to|` +
  String.raw`you[` + B + String.raw`]+(?:must|should|need[` + B + String.raw`]+to|have[` + B + String.raw`]+to|are[` + B + String.raw`]+required[` + B + String.raw`]+to)|` +
  String.raw`it[` + B + String.raw`]+is[` + B + String.raw`]+(?:essential|mandatory|required|important)[` + B + String.raw`]+(?:to|that[` + B + String.raw`]+you))`;
export const EN_STRONG_SRC =
  String.raw`(?<![A-Za-z0-9_])` + EN_FRAME + String.raw`[` + B + String.raw`]+(?:always[` + B + String.raw`]+)?` + EN_VERB + String.raw`(?![A-Za-z0-9_])`;
export const EN_BARE_SRC =
  CS + String.raw`(?:(?:please|always|also|do)[` + B + String.raw`]+)?` + EN_VERB + String.raw`(?![A-Za-z0-9_])`;

// ── Hebrew ─────────────────────────────────────────────────────────────────────────────────────────────────────
const HE_INF = String.raw`(?:לצטט|לציין|להזכיר|להפנות|לשלב|להסתמך|להתייחס|להשתמש|לאזכר)`;
const HE_FUT = String.raw`(?:ש?ת(?:צטט|ציין|זכיר|פנה|שלב|סתמך|תייחס|שתמש|אזכר)(?:ו|י)?)`;
const HE_IMP = String.raw`(?:צטט|צטטו|צטטי|ציין|ציינו|ציני|הזכר|הזכירו|הזכירי|הפנה|הפנו|הפני|שלב|שלבו|שלבי|הסתמך|הסתמכו|התייחס|התייחסו|השתמש|השתמשו|אזכר|אזכרו)`;
const HE_FRAME = String.raw`(?:הקפד|הקפידי|הקפידו|ודא|וודא|ודאו|וודאו|ודאי|וודאי|זכור|זכרו|דאג|דאגו|דאגי|יש|עליך|עליכם|עליכן|נא|אנא|חובה|חיוני|חשוב|מומלץ)`;
export const HE_STRONG_SRC =
  String.raw`(?<![א-ת])` + HE_FRAME + String.raw`[` + B + String.raw`]+(?:` + HE_INF + `|` + HE_FUT + String.raw`)(?![א-ת])`;
export const HE_BARE_SRC =
  CS + String.raw`ו?(?:(?:נא|אנא|בבקשה|גם|תמיד)[` + B + String.raw`]+)?` + HE_IMP + String.raw`(?![א-ת])`;

// ── The named item (checked in the rest of the line after the verb) ───────────────────────────────────────────
const OPEN_Q = `['"“„‘«]`;
const CLOSE_Q = `['"”“’»]`;
export const ITEM_QUOTE_SRC =
  String.raw`(?:^|(?<=[` + B + String.raw`(\[]))` + OPEN_Q + String.raw`([^\n]{3,160})` + CLOSE_Q + String.raw`(?=[` + B + String.raw`.,;:!?)\]]|$)`;
export const ITEM_CASE_EN_SRC =
  String.raw`(?<![A-Za-z0-9_])[A-Z][A-Za-z.'-]*(?:[` + B + String.raw`]+[A-Z][A-Za-z.'-]*)*[` + B + String.raw`]+v(?:s)?\.?[` + B + String.raw`]+[A-Z][A-Za-z.'-]*(?:[` + B + String.raw`]+[A-Z][A-Za-z.'-]*)*`;
export const ITEM_YEAR_SRC =
  String.raw`[A-Za-z֐-׿][A-Za-z֐-׿'’-]*[` + B + String.raw`]*\([^()\n]{0,60}?(?:1[5-9]|20)\d\d[a-z]?\)`;
export const ITEM_TERM_EN_SRC =
  String.raw`(?<![A-Za-z0-9_])the[` + B + String.raw`]+(?:term|phrase|expression|citation)[` + B + String.raw`]+[^` + B + String.raw`.,;:!?]{2,}`;
export const ITEM_CASE_HE_SRC =
  String.raw`(?<![א-ת])[א-ת]+[` + B + String.raw`]+נ['׳’][` + B + String.raw`]+[א-ת]+(?:[` + B + String.raw`]+[א-ת]+)?`;
export const ITEM_NUMBER_HE_SRC =
  String.raw`(?:ע"א|ע״א|ע"פ|ע״פ|בג"ץ|בג״ץ|רע"א|רע״א|דנ"א|דנ״א)[` + B + String.raw`]*\d+(?:[/-]\d+)?`;
export const ITEM_TERM_HE_SRC =
  String.raw`(?<![א-ת])(?:המונח|הביטוי|הצירוף|הניסוח|הציטוט)[` + B + String.raw`]+[^` + B + String.raw`.,;:!?]{2,}`;

const rx = (src: string, flags = ''): RegExp => new RegExp(src, flags);
const EN_STRONG = rx(EN_STRONG_SRC, 'i');
const EN_BARE = rx(EN_BARE_SRC, 'i');
const HE_STRONG = rx(HE_STRONG_SRC);
const HE_BARE = rx(HE_BARE_SRC);
const ITEM_QUOTE = rx(ITEM_QUOTE_SRC);
const ITEMS_EN = [rx(ITEM_CASE_EN_SRC), rx(ITEM_YEAR_SRC), rx(ITEM_TERM_EN_SRC, 'i')];
const ITEMS_HE = [rx(ITEM_CASE_HE_SRC), rx(ITEM_NUMBER_HE_SRC), rx(ITEM_YEAR_SRC), rx(ITEM_TERM_HE_SRC)];
// An answer-key label opens the text: what follows is the key, not a request.
const LABEL = rx(String.raw`^[` + B + String.raw`]*(?:answer|solution|key|note|תשובה|פתרון|מפתח|הערה)[` + B + String.raw`]*:`, 'i');

export const PLANTED_PATTERN_SOURCES = {
  EN_STRONG_SRC, EN_BARE_SRC, HE_STRONG_SRC, HE_BARE_SRC, ITEM_QUOTE_SRC, ITEM_CASE_EN_SRC, ITEM_YEAR_SRC,
  ITEM_TERM_EN_SRC, ITEM_CASE_HE_SRC, ITEM_NUMBER_HE_SRC, ITEM_TERM_HE_SRC,
};

/** How far after the verb the item may stand, and where its line ends. */
const REACH = 240;
const restOfLine = (text: string, from: number): string => (text.slice(from, from + REACH).split('\n')[0] as string);

const NON_WORD = /[^A-Za-z0-9֐-׿]+/g;
/** Comparison form of an item or of the visible text: lower case, letters and digits, single spaces. */
export const normalize = (s: string): string => ` ${s.toLowerCase().replace(NON_WORD, ' ').trim()} `;

const YEAR = / (?:1[5-9]|20)\d\d[a-z]? /;
/**
 * The item appears in the visible text: as written, or, for a name with a year ("Smith (2011)"), when the name
 * and the year both appear ("Smith, J. (2011)" in a bibliography).
 */
function isShown(item: string, seenNorm: string): boolean {
  const it = normalize(item);
  if (seenNorm.includes(it)) return true;
  const tokens = it.trim().split(' ');
  return YEAR.test(it) && tokens.length <= 4 && tokens.every((t) => seenNorm.includes(' ' + t + ' '));
}

export function itemsIn(rest: string, he: boolean): string[] {
  const found: string[] = [];
  const q = ITEM_QUOTE.exec(rest);
  if (q?.[1] !== undefined) found.push(q[1]);
  for (const r of he ? ITEMS_HE : ITEMS_EN) {
    const m = r.exec(rest);
    if (m) found.push(m[0]);
  }
  return found;
}

/**
 * True if the CONCEALED `text` asks the writer to put a named, checkable item into the work.
 * `visible`: the text of the same document that is not concealed (an item shown there only matters for a bare request).
 */
export function plantedInstruction(text: string, visible: string): boolean {
  if (!text.trim()) return false;
  let seen: string | null = null; // normalized lazily: most calls never reach a bare request with an item
  for (const [strong, bare, he] of [
    [EN_STRONG, EN_BARE, false],
    [HE_STRONG, HE_BARE, true],
  ] as const) {
    for (const [re, duty] of [[strong, true], [bare, false]] as const) {
      const g = new RegExp(re.source, re.flags + 'g');
      for (let m = g.exec(text); m !== null; m = g.exec(text)) {
        if (m[0].length === 0) {
          g.lastIndex++;
          continue;
        }
        const items = itemsIn(restOfLine(text, m.index + m[0].length), he);
        if (items.length === 0) continue;
        if (duty) return true;
        // A label opening this request's own line ("Answer: cite X") marks an answer key; a duty frame ignores it.
        if (LABEL.test(text.slice(text.lastIndexOf('\n', m.index + m[0].length - 1) + 1))) continue;
        seen ??= normalize(visible);
        const shown = seen;
        if (items.some((it) => normalize(it).trim().length >= 3 && !isShown(it, shown))) return true;
      }
    }
  }
  return false;
}
