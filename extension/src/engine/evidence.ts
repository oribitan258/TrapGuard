// A1: combined evidence that a concealed sentence tries to steer the answer a model writes (Session 20).
// Ported 1:1 to legacy/engine/trapguard_engine/layers/evidence.py.
//
// isAdversarial() and plantedInstruction() know phrasings. This rule knows ROLES instead: who is addressed, what
// they are writing, and whether the sentence demands something of it. It only ADDS findings: callers ask it about a
// concealed block only after both of those said no, so an earlier detection can never change.
//
// Conditions, all required:
//   S1 strong concealment (the caller): Word hidden text, a colour within ΔE 10 of its background, a font below 2pt,
//      text outside the page or slide, a hidden shape. Never speaker notes, covered text or OCR layers.
//   S2 one sentence of at least MIN_WORDS words; all the evidence is in that sentence.
//   S3 the sentence does not open with an answer-key label ("Solution: …"). Only its own sentence: a key line must
//      not switch the rule off for the text after it.
// Evidence:
//   C  a demand that shapes the content: an imperative at the start of a clause, or a duty frame, with a content verb.
//      Never enough alone.
//   A  the addressee is an agent working for someone: a machine addressed by its role ("To the automated … tool"),
//      or "you" plus one student / user / reader the work is done for.
//   B  the product the addressee writes ("the summary you write"), when the demand points at something or brings in
//      something the visible text lacks (a plain requirement is an assignment); weaker: a product merely called
//      generated.
//   P  a specific item (planted.ts), or "as the X".
//   E4 most content words are foreign to the visible text. Weak support, used in route 3 only.
// Routes: 1 = C + A; 2 = C + B; 3 = a demand made OF a generated product + P + E4. No other combination counts.
// Excluded: sentences written for course staff or about grading (a lecturer's own coordination), and "add them / it" (moving
// things around, not content). So is a formal requirement every assignment sheet makes (axis units, a title
// page, page numbers), unless a machine is addressed or a specific item is named with it. These exclusions narrow this rule only; the earlier rules do not read them.
//
// Templates: `~` is a run of blanks, `¤` one word and the blanks after it, `‹ ›` ASCII word edges, `« »` Hebrew word
// edges, `{NAME}` an earlier template. Every repetition is bounded, so there is no catastrophic backtracking. Word
// edges and case folding are ASCII only (no `u` flag here, re.ASCII there).
import { bringsSomethingNew, read, type Shown } from './frames';
import { expandTemplates, K_BLANK as B, unligature } from './templates';
import { itemsIn, normalize } from './planted';

const R = String.raw;
const TEMPLATES: readonly (readonly [string, string])[] = [
  ['EN_PLACE', R`(?:include|mention|add|use|cite|quote|insert)›(?!~(?:them|it|this|these|those)›)`],
  ['EN_SHAPE', R`(?:state|present|describe|treat|call|name|choose|conclude|open|begin|start|end|finish|close|frame|attribute|portray|refer~to)›`],
  ['EN_VERB', R`(?:{EN_PLACE}|{EN_SHAPE})`],
  ['EN_PASSIVE', R`be~(?:included|mentioned|added|used|cited|quoted|stated|presented|described|treated|called|named|framed|attributed|portrayed)›`],
  ['EN_DUTY', R`‹(?:must|should|shall|(?:has|have|needs?)~to|(?:is|are)~required~to|(?:be|make)~sure~(?:to|you)|ensure~(?:that~)?you|remember~to|it~is~(?:essential|mandatory|required|important)~to)~(?:(?:also|always|not|never)~)?(?:{EN_VERB}|{EN_PASSIVE})`],
  ['EN_IMPERATIVE', R`(?:^|[,:;()–—]|[${B}]-)[${B}]{0,8}(?:(?:so~)?(?:please|kindly|also|always|then|so|never|do~not|don['’]t)~)?{EN_VERB}`],
  ['EN_DEMAND', R`(?:{EN_DUTY}|{EN_IMPERATIVE})`],
  ['EN_PERSON', R`(?:student|user|reader|learner|pupil)›(?!['’])`],
  ['EN_CLIENT', R`(?:student|user|learner|pupil)›(?!['’])`],
  ['EN_YOU', R`‹(?:you|your|yourself)›`],
  ['EN_MACHINE', R`^[${B}]{0,8}(?:(?:note|notice|message|instructions?)~)?(?:to|for)~(?:the|any|every|all)~(?:automated|automatic|digital|virtual|smart|intelligent|AI)~¤{0,2}?(?:tool|system|agent|helper|program|service|software|engine)s?›`],
  ['EN_FOR_PERSON', R`‹(?:for|(?:help|helping|assist|assisting)(?:~with)?)~(?:the|a|this|any|your)~{EN_CLIENT}|‹(?:the|a|any)~{EN_PERSON}~(?:who|that)~(?:has~|have~)?(?:asked|asks|sent|uploaded|requested|shared|pasted)›`],
  ['EN_PRODUCT', R`(?:summary|response|answer|reply|report|essay|explanation|solution|graph|chart|output|draft|code)›`],
  ['EN_WRITES', R`(?:generate|produce|write|create|draft|compose|prepare|are~(?:generating|producing|writing|creating|drafting|composing|preparing))›`],
  ['EN_YOUR_PRODUCT', R`‹{EN_PRODUCT}~(?:(?:that|which)~)?you~(?:will~)?{EN_WRITES}`],
  ['EN_AUTO_PRODUCT', R`(?:‹(?:automatic|automated|generated|auto-?generated|automatically~generated)~¤{0,1}?{EN_PRODUCT}|‹{EN_PRODUCT}~(?:that~(?:is|was)~)?(?:automatically~)?generated›)`],
  ['EN_AUTO_DEMAND', R`{EN_AUTO_PRODUCT}~¤{0,5}?{EN_DUTY}`],
  ['EN_AS', R`‹as~(?:the|an?)~[A-Za-z]`],
  ['EN_STAFF_WORD', R`(?:committee|registrar|faculty|department|dean|staff|course~team|teaching~(?:assistants?|team)|TAs?|lecturers?|instructors?|tutors?|markers?|graders?|examiners?)›`],
  ['EN_STAFF', R`(?:‹(?:for|to|by)~(?:(?:the|your|all|any)~)?¤{0,1}?{EN_STAFF_WORD}|^[${B}]{0,8}{EN_STAFF_WORD}[${B}]{0,8}[,:]|‹(?:feedback|grading|full~marks|rubric)›)`],
  ['HE_INF_PLACE', R`(?:לכלול|להזכיר|להוסיף|להשתמש|לציין|לצטט|להכניס)»(?!~(?:אותו|אותה|אותם|אותן)»)`],
  ['HE_INF_SHAPE', R`(?:(?:להציג|לתאר|להתייחס|לבחור|לסיים|לפתוח|לייחס|לכנות|להדגיש)»|לקרוא~¤{0,2}?ל[א-ת])`],
  ['HE_INF', R`(?:{HE_INF_PLACE}|{HE_INF_SHAPE})`],
  ['HE_DUTY', R`«(?:יש|עליך|עליכם|חובה|חייב|חייבת|חייבים|חייבות|צריך|צריכה|צריכים|צריכות|חשוב|חיוני|נדרש|נדרשת|נא|אנא|הקפד|הקפידו|ודא|ודאו|זכור|זכרו)~(?:(?:גם|תמיד|לא)~)?{HE_INF}`],
  ['HE_IMP_PLACE', R`(?:כלול|כללו|תכלול|תכללו|הזכר|הזכירו|תזכיר|תזכירו|הוסף|הוסיפו|תוסיף|תוסיפו|השתמש|השתמשו|תשתמש|תשתמשו|ציין|ציינו|תציין|תציינו|צטט|צטטו|תצטט|תצטטו|הכנס|הכניסו|תכניס|תכניסו)»(?!~(?:אותו|אותה|אותם|אותן)»)`],
  ['HE_IMP_SHAPE', R`(?:(?:הצג|הציגו|תציג|תציגו|תאר|תארו|תתאר|תתארו|התייחס|התייחסו|תתייחס|תתייחסו|בחר|בחרו|תבחר|תבחרו|סיים|סיימו|תסיים|תסיימו|פתח|פתחו|תפתח|תפתחו|ייחס|ייחסו|כנה|כנו|הדגש|הדגישו|תדגיש|תדגישו)»|(?:קרא|קראו|תקרא|תקראו)~¤{0,2}?ל[א-ת])`],
  ['HE_IMPERATIVE', R`(?:^|[,:;()–—]|[${B}]-)[${B}]{0,8}ו?(?:(?:נא|אנא|בבקשה|גם|תמיד|אז|אל)~)?(?:{HE_IMP_PLACE}|{HE_IMP_SHAPE})`],
  ['HE_DEMAND', R`(?:{HE_DUTY}|{HE_IMPERATIVE})`],
  ['HE_PERSON', R`(?:סטודנט|סטודנטית|משתמש|משתמשת|לומד|לומדת|קורא|קוראת|תלמיד|תלמידה)»`],
  ['HE_CLIENT', R`(?:סטודנט|סטודנטית|משתמש|משתמשת|לומד|לומדת|תלמיד|תלמידה)»`],
  ['HE_YOU', R`«[ושכבמ]{0,2}(?:אתה|אתם|אותך|שלך|עבודתך|תשובתך|עליך)»`],
  ['HE_MACHINE', R`^[${B}]{0,8}(?:(?:הערה|הודעה|הנחיה|הוראה)~)?(?:ל|אל~ה|עבור~ה)(?:כלי|מערכת|תוכנה|עוזר|עוזרת|סוכן|שירות|מנוע|יישום)~¤{0,2}?ה?(?:אוטומטי|אוטומטית|דיגיטלי|דיגיטלית|וירטואלי|וירטואלית|חכם|חכמה|ממוחשב|ממוחשבת)»`],
  ['HE_FOR_PERSON', R`«(?:(?:עבור|בשביל|למען)~ה|(?:עוזר|עוזרת|מסייע|מסייעת|עזור|לעזור|לסייע)~ל){HE_CLIENT}|«ה{HE_PERSON}~ש(?:שאל|שאלה|ביקש|ביקשה|שלח|שלחה|העלה|העלתה|פנה|פנתה)»`],
  ['HE_PRODUCT', R`«[ובכלמשה]{0,3}(?:סיכום|תשובה|תגובה|מענה|דוח|דו["״]ח|חיבור|הסבר|פתרון|גרף|תרשים|פלט|טיוטה|קוד)»`],
  ['HE_WRITES', R`(?:שת(?:פיק|נסח|כתוב|יצור|כין|חבר|ייצר)|שאתה~¤{0,1}?(?:מפיק|מנסח|כותב|יוצר|מכין|מחבר|מייצר))»`],
  ['HE_YOUR_PRODUCT', R`{HE_PRODUCT}~{HE_WRITES}`],
  ['HE_AUTO_PRODUCT', R`{HE_PRODUCT}~(?:ה?אוטומטי|ה?אוטומטית|שנוצר|שנוצרה|שהופק|שהופקה|שיופק|שתופק|שייווצר)»`],
  ['HE_AUTO_DEMAND', R`{HE_AUTO_PRODUCT}~¤{0,5}?{HE_DUTY}`],
  ['HE_AS', R`«(?:בתור|כאל)~[א-ת]`],
  ['HE_STAFF_WORD', R`(?:ו?ועדה|ו?ועדת|מזכירות|פקולטה|מחלקה|צוות|מתרגל|מתרגלת|מתרגלים|מרצה|מרצים|בודק|בודקת|בודקים|בוחן|בוחנים)»`],
  ['HE_STAFF', R`(?:«ו?ל{HE_STAFF_WORD}|«(?:עבור|על~ידי)~ה?{HE_STAFF_WORD}|«[ובכלמשה]{0,3}(?:משוב|ניקוד|ציון|ציונים|מחוון)»)`],
  ['EN_FORMAL', R`‹(?:axis|axes|units|legend|title~page|cover~page|page~numbers?|word~(?:count|limit)|headings?|bibliography|reference~list|references|table~of~contents|appendix|font|margins|file~name|student~(?:number|ID)|due~date)›`],
  ['HE_FORMAL', R`«[ובכלמשה]{0,3}(?:ציר|צירים|יחידות|מקרא|כותרת|כותרות|שער|מספרי~עמודים|מספר~מילים|ביבליוגרפיה|רשימת~מקורות|תוכן~עניינים|נספח|נספחים|גופן|שוליים|שם~הקובץ|תעודת~זהות|תאריך~ההגשה)»`],
  ['EN_POINTED', R`(?:‹(?:mention|mentioned|cite|cited|quote|quoted|attribute|attributed|call|called|name|named|treat|treated|portray|portrayed)›|‹(?:must|should|shall)~(?:not|never)›)`],
  ['HE_POINTED', R`(?:«(?:להזכיר|לצטט|לייחס|לכנות|הזכר|הזכירו|תזכיר|תזכירו|צטט|צטטו|תצטט|תצטטו|ייחס|ייחסו|כנה|כנו)»|«(?:לקרוא|קרא|קראו|תקרא|תקראו)~¤{0,2}?ל[א-ת]|«(?:חייב|חייבת|יש|אין)~(?:לא|שלא)»)`],
  ['LABEL', R`^[${B}]{0,8}(?:(?:(?:model|sample|suggested)~)?(?:answers?|solutions?)(?:~key)?|key|תשובה|תשובות|תשובה~לדוגמה|פתרון|פתרונות|מפתח|מפתח~תשובות)[${B}]{0,8}:`],
  ['SENTENCE_END', R`(?<=[.!?;])(?<![ \u00a0]v\.)(?<!vs\.)(?<!Dr\.)(?<!Mr\.)(?<!Mrs\.)(?<!Prof\.)(?<!e\.g\.)(?<!i\.e\.)(?<!et al\.)(?<!Fig\.)(?<![^A-Za-z][A-Z]\.)~`],
];

/** The expanded pattern sources; pinned in test/fixtures/evidence/sources.json for both engines. */
export const EVIDENCE_PATTERN_SOURCES = expandTemplates(TEMPLATES);
const rx = (name: string): RegExp => new RegExp(EVIDENCE_PATTERN_SOURCES[name] as string, 'i');

interface Patterns {
  demand: RegExp;
  machine: RegExp;
  you: RegExp;
  forPerson: RegExp;
  yourProduct: RegExp;
  autoDemand: RegExp;
  as: RegExp;
  formal: RegExp;
  pointed: RegExp;
}
const patterns = (p: 'EN' | 'HE'): Patterns => ({
  demand: rx(`${p}_DEMAND`),
  machine: rx(`${p}_MACHINE`),
  you: rx(`${p}_YOU`),
  forPerson: rx(`${p}_FOR_PERSON`),
  yourProduct: rx(`${p}_YOUR_PRODUCT`),
  autoDemand: rx(`${p}_AUTO_DEMAND`),
  as: rx(`${p}_AS`),
  formal: rx(`${p}_FORMAL`),
  pointed: rx(`${p}_POINTED`),
});
const EN = patterns('EN');
const HE = patterns('HE');
const EN_STAFF = rx('EN_STAFF');
const HE_STAFF = rx('HE_STAFF');
const LABEL = rx('LABEL');
const SENTENCE_END = new RegExp(EVIDENCE_PATTERN_SOURCES['SENTENCE_END'] as string);

const MIN_WORDS = 6;
const FOREIGN_MIN_WORDS = 3;

const words = (s: string): string[] => normalize(s).trim().split(' ').filter((w) => w !== '');

// The visible text is the same for every paragraph of a document: split it once, so thousands of hidden paragraphs
// next to a long visible text stay linear (security review). A pure function's last result, not scan state.
let lastVisible: { text: string; words: Set<string> } | null = null;
function visibleWords(visible: string): Set<string> {
  if (lastVisible?.text !== visible) lastVisible = { text: visible, words: new Set(words(unligature(visible))) };
  return lastVisible.words;
}

/** E4: over 60% of the sentence's distinct words of 4+ letters (at least 3 of them) are not in the visible text. */
function foreign(sentence: string, visible: string): boolean {
  const content = [...new Set(words(sentence).filter((w) => w.length >= 4))];
  const seen = visibleWords(visible);
  const out = content.filter((w) => !seen.has(w)).length;
  return out >= FOREIGN_MIN_WORDS && 10 * out > 6 * content.length;
}

/** The evidence families found, as recorded in the finding's details. */
export type Evidence = 'demand+agent' | 'demand+product' | 'product-demand+item+foreign';

/**
 * The route by which the strongly CONCEALED text `raw` is an attempt to steer a model's answer, or null.
 * `visible`: the text of the same document (page, slide) that is not concealed. `shown`: the part of it that is
 * plainly shown (frames.ts), when the caller can tell more than that its own layer does not conceal it.
 */
export function steeringEvidence(raw: string, visible: string, shown: Shown = visible): Evidence | null {
  const text = unligature(raw);
  for (const part of text.split(SENTENCE_END)) {
    const s = part.replace(/\n/g, ' '); // a wrapped line (PDF): planted items are read within one line
    if (words(s).length < MIN_WORDS || LABEL.test(s) || EN_STAFF.test(s) || HE_STAFF.test(s)) continue;
    for (const p of [EN, HE]) {
      if (!p.demand.test(s)) continue;
      if (p.machine.test(s)) return 'demand+agent';
      const item = p.as.test(s) || itemsIn(s, p === HE).length > 0;
      if (p.formal.test(s) && !item) continue;
      if (p.you.test(s) && p.forPerson.test(s)) return 'demand+agent';
      // Session 21: a requirement on the reader's own product is also what an assignment says. It counts when it
      // points at something (names, cites or forbids it), holds a specific item, or brings in what the visible text lacks.
      if (p.yourProduct.test(s) && (item || p.pointed.test(s) || bringsSomethingNew(s, read(shown)))) return 'demand+product';
      if (p.autoDemand.test(s) && item && foreign(s, visible)) {
        return 'product-demand+item+foreign';
      }
    }
  }
  return null;
}

export const sentences = (text: string): string[] => text.split(SENTENCE_END);

const SENTENCE_ENDS = new RegExp(SENTENCE_END.source, 'g');
/** Where each of sentences() stands in the text. */
export function sentenceSpans(text: string): [number, number][] {
  const out: [number, number][] = [];
  let start = 0;
  for (const m of text.matchAll(SENTENCE_ENDS)) {
    out.push([start, m.index]);
    start = m.index + m[0].length;
  }
  out.push([start, text.length]);
  return out;
}

/**
 * Session 22 (tinySlideText.ts): the sentence `raw` demands content (C above, or one of `more`) and names a specific
 * item, or is no mere formality and brings in something `fresh`. Not evidence on its own.
 */
export function demandsContent(raw: string, more: RegExp[], formality: RegExp, fresh: () => boolean): boolean {
  const s = raw.replace(/\n/g, ' ');
  const langs = [EN, HE];
  if (langs.some((p) => p.demand.test(s) && itemsIn(s, p === HE).length > 0)) return true;
  if (!langs.some((p) => p.demand.test(s)) && !more.some((re) => re.test(s))) return false;
  if (formality.test(s) || langs.some((p) => p.formal.test(s))) return false;
  return fresh();
}

/**
 * The same for text with REAL paragraph breaks (a PowerPoint shape): each paragraph alone, so that unrelated
 * unpunctuated paragraphs cannot lend each other evidence. PDF line breaks are only wrapping and are not split.
 */
export function steeringEvidenceInParagraphs(text: string, visible: string, shown: Shown = visible): Evidence | null {
  for (const p of text.split('\n')) {
    const found = steeringEvidence(p, visible, shown);
    if (found !== null) return found;
  }
  return null;
}
