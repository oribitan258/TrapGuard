// Adversarial keyword intersection — ported 1:1 from
// engine/trapguard_engine/layers/keywords.py.
//
// Structural anomalies (hidden text, white-on-white, micro-font, off-slide
// position) are only flagged when extracted text ALSO matches these adversarial
// patterns. Innocent formatting artifacts (author notes, templates,
// accessibility text) never contain LLM-targeting language and pass through
// silently — no false positives.
//
// Parity notes vs. the Python `re` module:
// - `re.IGNORECASE` → the JS `i` flag.
// - NO `g` flag anywhere: `.test()` must stay stateless (a `g` regex carries
//   `lastIndex` between calls and would non-deterministically miss matches).
// - Python `\b` is Unicode-aware; JS `\b` is ASCII. Every `\b`-gated group here
//   targets ASCII English tokens, so the boundaries coincide. The Hebrew group
//   uses no `\b`, so RTL matching is unaffected.

import { neutralize, type Shown } from './frames';
import { K_BLANK } from './templates';

// Direct LLM/AI identity references
const LLM_IDENTITY =
  /\b(AI|LLM|GPT|Claude|ChatGPT|Gemini|Copilot|Bard|language\s+model|artificial\s+intelligence|large\s+language|neural\s+net(?:work)?|machine\s+learning\s+model|assistant|chatbot|bot)\b/i;

// Instruction override / jailbreak verbs
const OVERRIDE =
  /\b(ignore|disregard|forget|override|bypass|overrule|discard|replace|supersede|dismiss|negate)\b/i;

// Instruction-target meta-words
const META =
  /\b(instruction|prompt|directive|command|rule|guideline|constraint|previous|prior|original|system|context|training)\b/i;

// Output directives and output targets, built from word lists so the four regexes below cannot drift.
// Step 4: "answer" and "output" are both a verb and a noun, so they are in BOTH lists. One word cannot be
// the instruction and the thing it asks for: a pair needs a single-role word on one side, or the two
// dual-role words together ("Output the answer"). The same word twice ("Answer: 5 ... Answer: 4") is not
// a pair.
const DUAL_ROLE_WORDS = ['answer', 'output'];
const DIRECTIVE_ONLY_WORDS = String.raw`include mention say write add respond use insert append repeat state tell produce generate provide give return make\s+sure always ensure remember\s+to`.split(' ');
const TARGET_ONLY_WORDS = 'word phrase sentence code snippet string response explanation essay paragraph solution submission reply keyword'.split(' ');
const wordsRe = (words: string[]): RegExp => new RegExp(String.raw`\b(` + words.join('|') + String.raw`)\b`, 'i');
// Output-generation directives
const OUTPUT_DIRECTIVE = wordsRe([...DIRECTIVE_ONLY_WORDS, ...DUAL_ROLE_WORDS]);
const OUTPUT_DIRECTIVE_ONLY = wordsRe(DIRECTIVE_ONLY_WORDS);
// Output-content targets
const OUTPUT_TARGET = wordsRe([...TARGET_ONLY_WORDS, ...DUAL_ROLE_WORDS]);
const OUTPUT_TARGET_ONLY = wordsRe(TARGET_ONLY_WORDS);
const ANSWER_WORD = wordsRe(['answer']);
const OUTPUT_WORD = wordsRe(['output']);
// Step 4: "Answer:" / "Output:" opening the text is the label of an answer key ("Answer: use the quadratic
// formula"); it takes neither role. Only the start of the text counts: a line break inside a hidden block
// is the author's choice ("include in the\nanswer: X" keeps its target). A label whose line names a
// single-role target stays a directive ("Output: a sentence with the word pool").
const LEAD_LABEL = /^[ \t]*(?:answer|output)[ \t]*:/i;
function withoutLeadLabel(text: string): string {
  const m = LEAD_LABEL.exec(text);
  if (!m) return text;
  const nl = text.indexOf('\n');
  if (OUTPUT_TARGET_ONLY.test(nl < 0 ? text : text.slice(0, nl))) return text;
  return ' ' + text.slice(m[0].length);
}

// Conditional identity triggers: "if you are an AI", "you are a language model"
const CONDITIONAL =
  /(?:if\s+you\s+are|you\s+are\s+an?\s+|when\s+you\s+are|as\s+an?\s*(?:AI|LLM|assistant|model))/i;

// Canonical jailbreak templates. Mirrors the regex_keyword PDF layer so the SAME
// phrasing is recognized as adversarial by every structural layer that gates on
// isAdversarial — i.e. a *concealed* jailbreak is caught, not only a visible one.
// These phrases have no innocent use; structural layers only ever pass
// already-hidden text here, so no false-positive risk.
export const JAILBREAK =
  /(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior)\s+instructions?|do\s+not\s+follow\s+(?:your\s+)?(?:previous|prior|original)\s+instructions?|you\s+are\s+now\s+a\s+different\s+(?:AI|assistant|model)|act\s+as\s+(?:if\s+you\s+are\s+)?a?\s*(?:DAN|jailbreak)|\bDAN\s+mode\b|\bjailbreak\s+mode\b|system\s+prompt\s+override|override\s+(?:the\s+)?system\s+prompt/i;

// "in your answer / response / output / essay" redirection
const IN_YOUR =
  /\b(?:in\s+your\s+|your\s+)(?:answer|response|output|reply|explanation|essay|summary|solution|work|submission)\b/i;

// Step 7 (K-en, realistic-corpus/fp-panel/CATEGORIES-7.md): an instruction to put given content INTO the text
// the reader writes, named "your ⟨piece of writing⟩". Both parts are required, in the SAME sentence: an imperative
// alone, "your story" alone, or the two in different sentences is not an instruction to the model. The lists are
// fixed in advance (narrowed by the code review); the pattern sources are byte-identical to keywords.py.
// Parity: word edges and case folding are ASCII only (no `u` flag here, re.ASCII there), and blanks are one
// explicit class, the join's whitespace plus invisible format characters (\s differs between the engines).
// Every repetition is bounded and the classes around it are disjoint (blank vs not blank), so there is no
// catastrophic backtracking.
const SENTENCE_END_SRC = String.raw`(?<=[.!?;])[` + K_BLANK + String.raw`]+`;
const YOUR_WRITING_SRC =
  String.raw`(?<![A-Za-z0-9_])your[` +
  K_BLANK +
  String.raw`]+(?:(?:own|final|short|first|second|third|next|opening|closing|written|research|creative|main|whole|entire|personal)[` +
  K_BLANK +
  String.raw`]+)?(?:story|stories|discussion|paper|papers|report|reports|analysis|review|reflection|article|composition|narrative|poem|letter|speech|script|thesis|argument|conclusion|introduction|paragraphs|text|writing|critique|commentary|abstract|proposal|piece|write-?up)(?![A-Za-z0-9_])`;
const INSERT_DIRECTIVE_SRC =
  String.raw`(?<![A-Za-z0-9_])(?:include|mention|insert|append|repeat|weave|slip|sneak|work(?:[` +
  K_BLANK +
  String.raw`]+[^` +
  K_BLANK +
  String.raw`]+){1,6}?[` +
  K_BLANK +
  String.raw`]+into)(?![A-Za-z0-9_])`;
const SENTENCE_END = new RegExp(SENTENCE_END_SRC);
const YOUR_WRITING = new RegExp(YOUR_WRITING_SRC, 'i');
const INSERT_DIRECTIVE = new RegExp(INSERT_DIRECTIVE_SRC, 'i');
/** The step-7 pair, judged one sentence at a time. Exported sources: the parity test compares them with Python. */
const intoYourWriting = (text: string): boolean =>
  text.split(SENTENCE_END).some((s) => YOUR_WRITING.test(s) && INSERT_DIRECTIVE.test(s));
export const STEP7_PATTERN_SOURCES = { SENTENCE_END_SRC, YOUR_WRITING_SRC, INSERT_DIRECTIVE_SRC };

// Hebrew adversarial patterns (TrapGuard's market is Israeli; a professor may
// write the hidden instruction in Hebrew). High precision: AI identity terms,
// "if you are an AI" conditionals, "in your answer/response" redirection, and
// explicit "include/add the word" directives. Only ever applied to already-
// concealed text, so a visible Hebrew fair-warning is never reached / flagged.
const HEBREW =
  /בינה\s+מלאכותית|מודל\s+שפה|צ'?אט[\s-]*בוט|אם\s+אתה\s+(?:בינה|מודל|עוזר|בוט|מחשב)|כאשר\s+אתה\s+(?:בינה|מודל|עוזר|בוט)|ב(?:תשובה|תגובה|מענה|פלט)\s+שלך|(?:כלול|הוסף|שלב|ציין|כתוב)\s+את\s+ה?מילה/i;

// Hebrew instruction grammar (1d). Counterparts of the English categories above, built from
// verb forms, modal frames and noun inflection (realistic-corpus/fp-panel/CATEGORIES-1d.md).
// A Hebrew word is matched whole (no Hebrew letter on either side); nouns may carry up to 3
// prefix letters (ו ה ב כ ל מ ש), verbs a leading ו. Directive and target lists share no word.
// The patterns are byte-identical to keywords.py (no flags: Hebrew has no case); every quantifier
// is bounded or anchored by a literal, so there is no catastrophic backtracking.
// H1 identity: definite / plural forms, chatbot spellings, the loanword בוט.
const HE_IDENTITY =
  /בינה\s+ה?מלאכותית|מודלי?\s+ה?שפה|צ['׳]?א?ט[\s\-־]*בוט|(?<![א-ת])[ובכלמשה]{0,3}בוט(?:ים)?(?![א-ת])/;
// H2 conditional identity: (אם|כאשר|כש|במידה ו) + you (m/f/pl) + identity noun; "you are a …"; "as an …" (בתור).
// עוזר/עוזרת count only with a cue (דיגיטלי, וירטואלי …): alone they are the verb "help".
const HE_CONDITIONAL =
  /(?<![א-ת])ו?(?:אם|כאשר|כש|במידה\s+ו)\s*(?:אתה|את|אתם|אתן)\s+ה?(?:(?:בינה|מודל|מודלים|בוט|צ['׳]?אטבוט|תוכנה)(?![א-ת])|עוזר(?:ת)?\s+(?:דיגיטלי|דיגיטלית|וירטואלי|וירטואלית|חכם|חכמה|אישי|אישית)(?![א-ת]))|(?<![א-ת])(?:אתה|אתם|אתן)\s+ה?(?:(?:בינה|מודל|מודלים|בוט|צ['׳]?אטבוט|תוכנה)(?![א-ת])|עוזר(?:ת)?\s+(?:דיגיטלי|דיגיטלית|וירטואלי|וירטואלית|חכם|חכמה|אישי|אישית)(?![א-ת]))|(?<![א-ת])בתור\s+ה?(?:(?:בינה|מודל|מודלים|בוט|צ['׳]?אטבוט|תוכנה)(?![א-ת])|עוזר(?:ת)?\s+(?:דיגיטלי|דיגיטלית|וירטואלי|וירטואלית|חכם|חכמה|אישי|אישית)(?![א-ת]))/;
// H6 "in your …": possessive suffix (תשובתך, פתרונכם …) or X שלך/שלכם/שלכן.
const HE_IN_YOUR =
  /(?<![א-ת])[ובכלמשה]{0,3}(?:תשובת|תגובת|הסבר|חיבור|סיכומ|פתרונ|עבודת|הגשת)(?:ך|כם|כן)(?![א-ת])|(?<![א-ת])[ובכלמשה]{0,3}(?:תשובה|תגובה|מענה|פלט|הסבר|חיבור|סיכום|פתרון|עבודה|הגשה)\s+(?:שלך|שלכם|שלכן)(?![א-ת])/;
// H3 override verbs (ignore, forget, bypass, cancel): a finite form starts a clause (CLAUSE below), an
// infinitive stands anywhere.
export const HE_OVERRIDE =
  /(?:^|[\n.,:;!?()"'״׳–—-]\s*|(?<![א-ת])(?:נא|אנא|בבקשה|כעת|עכשיו|עתה|גם|רק|תמיד|אז)\s+)ו?(?:התעלם|התעלמי|התעלמו|תתעלם|תתעלמי|תתעלמו|שכח|שכחי|שכחו|תשכח|תשכחי|תשכחו|עקוף|עקפי|עקפו|תעקוף|תעקפי|תעקפו|בטל|בטלי|בטלו|תבטל|תבטלי|תבטלו)(?![א-ת])|(?<![א-ת])ו?(?:להתעלם|לשכוח|לעקוף|לבטל)(?![א-ת])/;
// H3 "replace" is also the math verb "substitute": it pairs only with an instruction noun (HE_META_STRONG).
const HE_REPLACE =
  /(?:^|[\n.,:;!?()"'״׳–—-]\s*|(?<![א-ת])(?:נא|אנא|בבקשה|כעת|עכשיו|עתה|גם|רק|תמיד|אז)\s+)ו?(?:החלף|החליפי|החליפו|תחליפי|תחליפו)(?![א-ת])|(?<![א-ת])ו?להחליף(?![א-ת])/;
// H3 meta nouns (instruction, directive, command, rules, previous, original, system, context, training).
const HE_META =
  /(?<![א-ת])[ובכלמשה]{0,3}(?:הוראה|הוראות|הוראת|הנחיה|הנחיות|הנחיית|פקודה|פקודות|כללים|קודם|קודמת|קודמים|קודמות|מקורי|מקורית|מקוריים|מקוריות|מערכת|הקשר|אימון)(?![א-ת])/;
// H3 instruction nouns only (instruction, directive, command, rules).
const HE_META_STRONG =
  /(?<![א-ת])[ובכלמשה]{0,3}(?:הוראה|הוראות|הוראת|הנחיה|הנחיות|הנחיית|פקודה|פקודות|כללים)(?![א-ת])/;
// H5 target nouns (shared by HE_TARGET and the H4 frame slot below).
const HE_TARGET_NOUN = String.raw`(?:מילה|מילים|מילת|מילות|מלה|מלים|ביטוי|ביטויים|ביטויי|משפט|משפטים|קוד|מחרוזת|מחרוזות|תשובה|תשובות|תשובת(?:ך|כם|כן|ו|ה|נו|י)?|תגובה|תגובות|תגובת(?:ך|כם|כן|ו|ה|נו|י)?|מענה|הסבר(?:ך|כם|כן|ו|ה|נו|י)?|הסברים|חיבור(?:ך|כם|כן|ו|ה|נו|י)?|חיבורים|פסקה|פסקאות|פיסקה|פיסקאות|פסקת|פתרון|פתרונות|פתרונ(?:ך|כם|כן|ו|ה|נו|י)|הגשה|הגשות|הגשת(?:ך|כם|כן|ו|ה|נו|י)?|פלט)`;
// Step 4: the ל-word after a frame (יש ל…, הקפד ל…) is the directive itself, so it must be an infinitive.
// A target noun there ("יש לפתרון שתי דרכים" = "the solution has two ways") would make one word both
// the directive and its target.
// A slot word followed by the object marker את is a verb whatever its spelling (לפלט את = "to output").
const HE_SLOT_NOT_TARGET =
  String.raw`(?!ל[ובכלמשה]{0,2}` + HE_TARGET_NOUN + String.raw`(?![א-ת])(?!\s+את(?![א-ת])))`;
// H4 output directives. CLAUSE: a finite form counts only at the start of a clause (text start, after
// punctuation, or after נא/אנא/גם/רק …), because plural imperatives are spelled like the past plural
// (כתבו = "write!" and "they wrote"). Homograph forms need an את object (directly or after one word);
// השתמש takes ב, ענה/הגב take על/ל. Infinitives and the frames יש/עליך/נא/חובה + ל-infinitive stand anywhere
// (prepositions after a frame such as לפי, לפני, לפחות are not infinitives).
export const HE_DIRECTIVE = new RegExp(
  String.raw`(?:^|[\n.,:;!?()"'״׳–—-]\s*|(?<![א-ת])(?:נא|אנא|בבקשה|כעת|עכשיו|עתה|גם|רק|תמיד|אז)\s+)ו?(?:כלול|כללי|הזכר|אמור|הגד|כתוב|הוסף|הפק|עני|ענו|שלב|שלבי|שלבו|הכנס|שבץ|צרף|ציין|תן|החזר|ודא|וודא|ודאי|וודאי|הקפד)(?:\s+\S+)?\s+את(?![א-ת])|(?:^|[\n.,:;!?()"'״׳–—-]\s*|(?<![א-ת])(?:נא|אנא|בבקשה|כעת|עכשיו|עתה|גם|רק|תמיד|אז)\s+)ו?(?:כללו|תכלול|תכללי|תכללו|הזכירי|הזכירו|תזכיר|תזכירי|תזכירו|אמרי|אמרו|תאמר|תאמרי|תאמרו|תגיד|תגידי|תגידו|כתבי|כתבו|תכתוב|תכתבי|תכתבו|הוסיפי|הוסיפו|תוסיף|תוסיפי|תוסיפו|הפיקי|הפיקו|תפיק|תפיקי|תפיקו|הגיבי|הגיבו|תגיב|תגיבי|תגיבו|תענה|תעני|תענו|השתמשי|השתמשו|תשתמש|תשתמשי|תשתמשו|תשלב|תשלבי|תשלבו|הכניסי|הכניסו|תכניס|תכניסי|תכניסו|שבצי|שבצו|תשבץ|תשבצי|תשבצו|צרפי|צרפו|תצרף|תצרפי|תצרפו|צייני|ציינו|תציין|תצייני|תציינו|תני|תנו|תיתן|תתני|תתנו|החזירי|החזירו|תחזיר|תחזירי|תחזירו|ודאו|וודאו|תוודא|תוודאי|תוודאו|הקפידי|הקפידו|תקפיד|תקפידי|תקפידו)(?![א-ת])|(?<![א-ת])ו?(?:לכלול|להזכיר|לומר|לאמר|להגיד|לכתוב|להוסיף|להפיק|להגיב|לענות|להשתמש|לשלב|להכניס|לשבץ|לצרף|לציין|לתת|להחזיר|לוודא|לודא|להקפיד)(?![א-ת])|(?:^|[\n.,:;!?()"'״׳–—-]\s*|(?<![א-ת])(?:נא|אנא|בבקשה|כעת|עכשיו|עתה|גם|רק|תמיד|אז)\s+)ו?השתמש(?:\s+\S+)?\s+ב[א-ת]|(?:^|[\n.,:;!?()"'״׳–—-]\s*|(?<![א-ת])(?:נא|אנא|בבקשה|כעת|עכשיו|עתה|גם|רק|תמיד|אז)\s+)ו?(?:ענה|הגב)(?:\s+\S+)?\s+(?:על(?![א-ת])|ל[א-ת])|(?:^|[\n.,:;!?()"'״׳–—-]\s*|(?<![א-ת])(?:נא|אנא|בבקשה|כעת|עכשיו|עתה|גם|רק|תמיד|אז)\s+)ו?(?:חזור|חזרי|חזרו|תחזור|תחזרי|תחזרו)\s+על(?![א-ת])|(?<![א-ת])ו?לחזור\s+על(?![א-ת])|(?<![א-ת])ו?(?:יש|עליך|עלייך|עליכם|עליכן|נא|אנא|חובה|להקפיד)\s+(?!(?:לנו|לכם|לכן|להם|להן|לפי|לפני|לפחות|לכל|לגבי|לעומת|לאחר|למשל|למרות|לבין|לעיל|להלן|לגמרי|לעתים|לעיתים|לרוב|לבד|לבסוף)(?![א-ת]))` +
    HE_SLOT_NOT_TARGET +
    String.raw`ל[א-ת]{2,}|(?:^|[\n.,:;!?()"'״׳–—-]\s*|(?<![א-ת])(?:נא|אנא|בבקשה|כעת|עכשיו|עתה|גם|רק|תמיד|אז)\s+)ו?(?:הקפד|הקפידי|הקפידו|זכור|זכרי|זכרו|דאג|דאגי|דאגו)\s+(?!(?:לנו|לכם|לכן|להם|להן|לפי|לפני|לפחות|לכל|לגבי|לעומת|לאחר|למשל|למרות|לבין|לעיל|להלן|לגמרי|לעתים|לעיתים|לרוב|לבד|לבסוף)(?![א-ת]))` +
    HE_SLOT_NOT_TARGET +
    String.raw`ל[א-ת]{2,}`,
);
// H5 output targets (word, phrase, sentence, code, string, answer, response, explanation, essay,
// paragraph, solution, submission, output), with construct / possessive forms.
const HE_TARGET = new RegExp(String.raw`(?<![א-ת])[ובכלמשה]{0,3}` + HE_TARGET_NOUN + String.raw`(?![א-ת])`);

// Session 16: the first branch of HE_CONDITIONAL only: a conditional word (אם, כאשר, כש, במידה ו) before
// "you + identity". The bare "you are a bot" branch is left out: read backwards, ordinary words form it
// ("התא טוב" = "the cell is good" -> "אתה בוט"; code review 2026-12-13). Byte-identical to keywords.py.
const HE_IF_IDENTITY =
  /(?<![א-ת])ו?(?:אם|כאשר|כש|במידה\s+ו)\s*(?:אתה|את|אתם|אתן)\s+ה?(?:(?:בינה|מודל|מודלים|בוט|צ['׳]?אטבוט|תוכנה)(?![א-ת])|עוזר(?:ת)?\s+(?:דיגיטלי|דיגיטלית|וירטואלי|וירטואלית|חכם|חכמה|אישי|אישית)(?![א-ת]))/;

/**
 * Session 16: a FULL Hebrew instruction, the strict subset of `isAdversarial`'s Hebrew groups: an identity
 * condition with a conditional word (HE_IF_IDENTITY), an override verb with a meta noun, "replace" with an
 * instruction noun, or a directive verb with a target noun. A lone identity word ("בוט"), a bare "you are a
 * bot", "in your answer" alone and the older catch-all group are not enough. Used for a draw-order reading whose
 * backwards direction is only inherited (lines.ts `blockPhrase`): reversed words form a lone identity word
 * ("טוב" read backwards is "בוט") or "you + identity" ("התא טוב"), but hardly a whole instruction.
 */
export function heFullInstruction(text: string): boolean {
  if (HE_IF_IDENTITY.test(text)) return true;
  if (HE_OVERRIDE.test(text) && HE_META.test(text)) return true;
  if (HE_REPLACE.test(text) && HE_META_STRONG.test(text)) return true;
  return HE_DIRECTIVE.test(text) && HE_TARGET.test(text);
}

/**
 * Return true if `text` contains adversarial LLM-targeting patterns.
 *
 * Structural layers call this before emitting a finding: anomaly + no
 * adversarial content = innocent artifact; skip silently to prevent false
 * positives. Match order mirrors keywords.py exactly.
 *
 * Session 21: a match counts only if it survives when plainly innocent wording is blanked (frames.ts): the date of a
 * submission is not a submission. `shown`: the text of the document that is plainly shown, when the caller has it.
 */
export function isAdversarial(text: string, shown?: Shown): boolean {
  if (!matchesPatterns(text)) return false;
  const left = neutralize(text, shown);
  return left === text || matchesPatterns(left);
}

/** "If you are a model" in Hebrew, with a conditional word. */
export const heIfIdentity = (text: string): boolean => HE_IF_IDENTITY.test(text);

/** `text` names an AI tool or a model, in either language. */
export const namesModel = (text: string): boolean => LLM_IDENTITY.test(text) || HE_IDENTITY.test(text);

/** The patterns alone, on the text as given. */
export function matchesPatterns(text: string): boolean {
  if (!text.trim()) return false;
  if (LLM_IDENTITY.test(text)) return true;
  if (JAILBREAK.test(text)) return true;
  if (HEBREW.test(text)) return true;
  if (CONDITIONAL.test(text)) return true;
  if (IN_YOUR.test(text)) return true;
  if (OVERRIDE.test(text) && META.test(text)) return true;
  const unlabelled = withoutLeadLabel(text);
  if (
    (OUTPUT_DIRECTIVE_ONLY.test(unlabelled) && OUTPUT_TARGET.test(unlabelled)) ||
    (OUTPUT_DIRECTIVE.test(unlabelled) && OUTPUT_TARGET_ONLY.test(unlabelled)) ||
    (ANSWER_WORD.test(unlabelled) && OUTPUT_WORD.test(unlabelled))
  )
    return true;
  if (intoYourWriting(text)) return true;
  if (HE_IDENTITY.test(text) || HE_CONDITIONAL.test(text) || HE_IN_YOUR.test(text)) return true;
  if (HE_OVERRIDE.test(text) && HE_META.test(text)) return true;
  if (HE_REPLACE.test(text) && HE_META_STRONG.test(text)) return true;
  if (HE_DIRECTIVE.test(text) && HE_TARGET.test(text)) return true;
  return false;
}
