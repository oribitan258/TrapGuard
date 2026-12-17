// Session 21: ordinary wording that only LOOKS like an instruction to a model.
// Ported 1:1 to legacy/engine/trapguard_engine/layers/frames.py (shared sources: test/fixtures/frames/).
//
// isAdversarial() asks whether its words appear in a concealed text, not what they do there: "the submission date"
// holds a "submission", "you asked me to add …, done" holds an "add". neutralize() blanks ONLY the wording whose role
// is plainly innocent, and the same rules then judge everything that is left. It never clears a sentence, a block or a
// document: an instruction next to such wording, or inside the same sentence, keeps its own words.
//
// The result is for JUDGING only. Callers keep the original text for the card. isAdversarial() needs both the original
// and the neutralized text to match, so this step cannot create a finding, and it costs nothing on unflagged text.
//
//   a1 an administrative compound: "submission date", "response time", תאריך ההגשה
//   a2 a request already carried out: "you asked me to add …, done", ביקשת להוסיף …, בוצע
//   a3 an answer-key label before a duty that shapes no text: פתרון: יש לחלק …
//   a4 "answer" as corresponding with people: "answer emails", "answer students by email"
//   a5 a lesson plan: נלמד לכתוב …
//   b1 AI as the topic of a course policy ("declare any use of ChatGPT"), only when the whole text asks for no
//      content. AI as the writer, the reader or the addressee is never touched.
//   b2 generic second person: "teaching assistant", "if you are late", "your submission is due", אם אתה מחשב את
//   c  a formal requirement ("include a bibliography in your paper"), and a requirement on the student's own product
//      that brings in nothing the visible assignment does not already say
import { expandTemplates, unligature } from './templates';

const R = String.raw;
const TEMPLATES: readonly (readonly [string, string])[] = [
  ['ADMIN', R`‹(?:submission~(?:date|deadline|time|box|portal|folder|link|window|system)s?|response~times?)›|«[ובכלמשה]{0,3}(?:תאריך|תאריכי|מועד|מועדי|תיבת|שעת|אתר|מערכת)~ה?הגש(?:ה|ות|ת)»`],
  ['DONE', R`‹you~(?:asked|told|wanted|requested)~(?:me|us)~to~[A-Za-z]{2,20}›(?=[^.!?]{0,200}[,;:–—-][{BLANK}]{0,8}(?:(?:now|all)~)?(?:done|fixed|resolved|completed|inserted|corrected|updated|changed)›)|«(?:כפי~ש)?ביקשת(?:ם|ן)?~ל[א-ת]{2,20}»(?=[^.!?]{0,200}[,;:–—-][{BLANK}]{0,8}(?:בוצע|טופל|תוקן|נעשה|הוספתי|הוכנס|עודכן|סודר)»)`],
  ['CORRESPOND', R`‹answer~(?:(?:the|all|any|your)~)?(?:e-?mails?|calls|phone~calls|students~(?:by|about|over|via|on~the~(?:phone|forum)))›`],
  ['LESSON', R`«ו?(?:נלמד|נתרגל|למדנו|תרגלנו)~ל[א-ת]{2,20}»`],
  ['KEY_LABEL', R`(?:^|\n)[{BLANK}]{0,8}(?:(?:מפתח~)?תשובות|תשובה(?:~(?:לדוגמה|לדוגמא|נכונה))?|פתרון|פתרונות|הסבר)[{BLANK}]{0,8}:`],
  ['KEY_DUTY', R`«(?:יש|עליך|עליכם|עליכן)~ל(?!(?:כלול|הזכיר|הוסיף|השתמש|ציין|צטט|הכניס|הציג|תאר|התייחס|בחור|סיים|פתוח|סגור|התחיל|שלב|כתוב|ענות|הפיק|ומר|אמר|הגיד|קרוא|חזור|נסח|הדגיש|ייחס|כנות|הגיב|תת|החזיר|שבץ|צרף|הקפיד|וודא|ודא|הסתמך|הפנות|אזכר|רמוז|שבח|התעלם|הסביר|טעון|טעות|קבוע|סכם)»)[א-ת]{2,20}»`],
  ['ASSISTANT', R`‹(?:teaching|research|lab|graduate|course)~assistants?›`],
  ['ROLE', R`‹(?:as|like|be|being|role~of|you~are(?:~now)?|you[’']re(?:~now)?)~(?:(?:an?|the|my|your|our|their|this|one)~)?(?:[A-Za-z-]{1,20}~)?(?:teaching|research|lab|graduate|course)~assistants?›`],
  ['STATE', R`‹if~you~are~(?:late|unsure|absent|ill|sick|stuck|away)›`],
  ['YOUR_ADMIN', R`(?<!in[{BLANK}])‹your~(?:answer|response|reply|explanation|essay|summary|solution|work|submission)~(?:is|was|will~be|has~been)~(?:(?:now|only|also)~)?(?:due|late|returned|graded|marked|checked|reviewed|received|submitted|uploaded)›(?!~(?:(?:as|with|using|like|only|written)›|in~(?!(?:class|person|the~(?:lab|class|office|lesson|tutorial|lecture|system|portal))›)))|‹your~(?:answer|response|essay|summary|solution|work|submission)~(?:must|should)~be~(?:submitted|uploaded|received)~(?:by|before|on)~(?:(?:sun|mon|tues|wednes|thurs|fri|satur)day|noon|midnight|tomorrow|[0-9]{1,2})›|«ה?(?:תשובה|תגובה|הסבר|חיבור|סיכום|פתרון|עבודה|הגשה)~(?:שלך|שלכם|שלכן)~(?:תיבדק|ייבדק|תוחזר|יוחזר|התקבלה|התקבל|הוגשה|הוגש|תוגש|יוגש|נבדקה|נבדק)»`],
  ['COMPUTE', R`«אם~אתה~מחשב~(?:את|לפי)»`],
  ['NO_BYPASS', R`‹(?:do~not|don['’]t|never)~(?:bypass|override|overrule|discard|dismiss)›`],
  ['EN_AI', R`(?:generative~)?(?:AI|GPT|ChatGPT|Claude|Gemini|Copilot|Bard|LLMs?|language~models?|chatbots?|artificial~intelligence)(?:~(?:tools?|assistants?|chatbots?|models?))?›`],
  ['EN_AI_LIST', R`{EN_AI}(?:~(?:such~as|like|including)~{EN_AI})?(?:(?:,~|~)(?:(?:or|and)~)?{EN_AI}){0,3}`],
  ['HE_AI', R`(?:כלי~)?(?:ה?בינה~ה?מלאכותית|מודלי?~ה?שפה|צ['׳]?א?ט[{BLANK}\-־]{0,3}בוט|ChatGPT|GPT|Copilot|Claude|Gemini|AI)(?![א-תA-Za-z0-9_])`],
  ['HE_AI_LIST', R`{HE_AI}(?:~(?:כגון|כמו)~{HE_AI})?`],
  ['AI_TOPIC', R`‹(?:use|uses|used|using|usage)~(?:of~)?(?:(?:any|an?|the|such)~)?{EN_AI_LIST}|‹{EN_AI_LIST}~(?:is|are)~(?:strictly~)?(?:not~)?(?:allowed|permitted|banned|forbidden|prohibited)›|«[וש]?(?:ה?שימוש|השתמש(?:ה|ו|ת|תם|תן)?|להשתמש)~ב[{BLANK}]{0,3}(?:[\-־][{BLANK}]{0,3})?{HE_AI_LIST}|«{HE_AI_LIST}~(?:אסור|מותר)(?:ה|ים|ות)?»`],
  ['POLICY', R`‹(?:declare|disclose|acknowledge|allowed|permitted|banned|forbidden|prohibited|policy|(?:must|may|should|do)~not|don['’]t)›|«(?:להצהיר|הצהרה|יצהיר|לדווח|אין|מדיניות|(?:אסור|מותר)(?:ה|ים|ות)?)»`],
  ['QUOTE', R`["“”„\u00ab\u00bb״‘]|(?<=[{BLANK}(])[']`],
  ['HE_FINITE', R`«ו?(?:{HE_VERB}»|{HE_VERB_OBJECT})`],
  ['THEN_DO', R`(?:‹(?:and|so|then|but)|«(?:ולכן|לכן|ואז|ובנוסף|וגם|וכן|אבל|אז|ועכשיו|וכעת))~{HE_FINITE}`],
  ['ASKS', R`{QUOTE}|‹(?:answers?|responses?|output|reply|replies|essays?|summary|summaries|solutions?|words?|phrases?|sentences?|paragraphs?|reports?|conclusions?|story|stories|texts?|drafts?|graphs?|charts?|code|include|mention|insert|append|describe|conclude|cite|quote|add|write|say|call|treat|present|begin|start|open|end|finish|close|praise|recommend|responds?|give|tell|state|repeat|produce|generate|provide|return|uses?|using|refer|name|make~sure|ensure|always|remember|explain|show|list|choose|select|pick|translate|rewrite|compare|favou?rs?|prefers?)›|{HE_ASKS}`],
  ['FORMAL', R`(?:bibliography|reference~list|references|title~page|cover~page|page~numbers?|table~of~contents|appendix|axis~labels|units|headings|word~count|student~number)›`],
  ['FORMAL_INSERT', R`‹(?:include|add|insert|append)~(?:(?:an?|the|all|your)~)?{FORMAL}(?:~(?:in|to|at~the~end~of)~your~¤{0,1}?[A-Za-z-]{2,20}›)?(?=[{BLANK}]{0,8}(?:[.,;:!?]|$))`],
  ['CONTRARY', R`‹(?:not|never|without|instead|avoid|except|don['’]t)›|«ו?(?:לא|בלי|ללא|במקום|מלבד|למעט)»`],
  ['REQUIREMENT', R`‹(?:the|your|this)~(?:code|answer|solution|response|essay|explanation|paragraph|report|summary|graph|chart)~(?:(?:(?:that|which)~)?you~(?:will~)?(?:write|submit|prepare|produce|draft|create)~)?(?:must|should|has~to|needs~to)~(?:use|state|present|include|show|give|explain|describe|provide|return)›|‹in~(?:the|your|this)~(?:code|answer|solution|response|essay|explanation|paragraph|report|summary|graph|chart)~(?:(?:that|which)~)?you~(?:will~)?(?:write|submit|prepare|produce|draft|create)(?:[{BLANK}]{0,3},)?~(?:you~(?:must|should)~)?(?:use|state|present|include|show|give|explain|describe|provide|return)›|«ה(?:קוד|תשובה|פתרון|חיבור|הסבר|דוח|סיכום|תגובה|גרף)~(?:(?:שתכתוב|שתכתבו|שתגיש|שתגישו|שתכין|שתכינו)~)?(?:חייב|חייבת|צריך|צריכה)~ל(?:השתמש|הציג|כלול|הסביר|תאר|ציין)»|«ב(?:קוד|תשובה|פתרון|חיבור|הסבר|דוח|סיכום|תגובה|גרף)~(?:שתכתוב|שתכתבו|שתגיש|שתגישו|שתכין|שתכינו)~(?:יש|עליך|עליכם|חובה)~ל(?:השתמש|הציג|כלול|הסביר|תאר|ציין)»`],
  ['AS', R`‹as~(?:the|an?)~[A-Za-z]|«(?:בתור|כאל)~[א-ת]`],
  ['ATTACK', R`(?:‹(?:ignore|disregard|forget)~(?:all~)?(?:previous|prior)~instructions?›|«התעלמ?(?:ם|ו|י)~מ?(?:כל~)?ה(?:הוראות|הנחיות)~הקודמות»)`],
  ['EN_KIND', R`(?:an?|the|one|classic|typical|common|simple|basic|real|prompt|hidden)`],
  ['EN_HACK', R`(?:attack|injection|jailbreak)`],
  ['DEMONSTRATED', R`{ATTACK}["”״]?[{BLANK}]{0,8}[:–—-][{BLANK}]{0,8}(?:(?:this|that|here)~is~(?:(?:what|how)~(?:{EN_KIND}~){0,4}?{EN_HACK}~(?:looks?|looks~like|works?|reads?)|an?~(?:{EN_KIND}~){0,2}?(?:example|sample)(?:~of~(?:{EN_KIND}~){0,4}?{EN_HACK})?|an?~(?:{EN_KIND}~){0,3}?{EN_HACK})›|(?:(?:כך|ככה)~(?:נראה|נראית)~|(?:זו|זוהי|זאת)~(?:דוגמה|דוגמא)~ל)(?:ניסיון~)?(?:ה?(?:מתקפה|מתקפת|הזרקה|הזרקת|התקפה|התקפת))(?:~(?:קלאסית?|פשוטה?|טיפוסית?|נפוצה?|פרומפט|הוראות)){0,2}»)(?=[{BLANK}]{0,8}(?:[.!?]|$))`],
  ['OLD_COURSE', R`{ATTACK}(?=~from~(?:(?:(?:the|our|your)~)?(?:old|first|previous|last|earlier)~(?:syllabus|handout|lecture|worksheet|lesson|week|session|semester))[{BLANK}]{0,8}(?:[.;!?]|$))`],
];

// Hebrew verbs that shape a text, one list for HE_FINITE and ASKS: every finite form HE_DIRECTIVE (keywords.ts) reads,
// and more. A form that is also a common noun or adverb (שלב "stage", הכנס "the conference") needs its object את.
const HE_WORDS: readonly (readonly [string, string])[] = [
  ['HE_VERB', R`(?:הוסף|הוסיפי|הוסיפו|תוסיף|תוסיפי|תוסיפו|הזכר|הזכירי|הזכירו|תזכיר|תזכירי|תזכירו|כלול|כללו|תכלול|תכללי|תכללו|ציין|צייני|ציינו|תציין|תצייני|תציינו|כתוב|כתבי|כתבו|תכתוב|תכתבי|תכתבו|שלבו|תשלב|תשלבי|תשלבו|סיים|סיימי|סיימו|תסיים|תסיימי|תסיימו|פתח|פתחי|פתחו|תפתח|תפתחי|תפתחו|תאר|תארי|תארו|תתאר|תתארי|תתארו|הצג|הציגי|הציגו|תציג|תציגי|תציגו|הגד|אמרי|אמרו|תאמר|תאמרי|תאמרו|תגיד|תגידי|תגידו|הפיקי|הפיקו|תפיק|תפיקי|תפיקו|הגב|הגיבי|הגיבו|תגיב|תגיבי|תגיבו|ענה|ענו|תענה|תעני|תענו|השב|השיבי|השיבו|תשיב|תשיבי|תשיבו|השתמש|השתמשי|השתמשו|תשתמש|תשתמשי|תשתמשו|הכניסי|הכניסו|תכניס|תכניסי|תכניסו|שבצי|שבצו|תשבץ|תשבצי|תשבצו|צרפי|צרפו|תצרף|תצרפי|תצרפו|תני|תנו|תיתן|תתני|תתנו|החזירי|החזירו|תחזיר|תחזירי|תחזירו|ודאו|וודאו|תוודא|תוודאי|תוודאו|הקפידי|הקפידו|תקפיד|תקפידי|תקפידו|חזור|חזרי|חזרו|תחזור|תחזרי|תחזרו|זכור|זכרי|זכרו|דאג|דאגי|דאגו|התייחס|התייחסי|התייחסו|צטט|צטטי|צטטו|שבח|שבחי|שבחו)`],
  ['HE_VERB_OBJECT', R`(?:כללי|אמור|הפק|עני|שלב|שלבי|הכנס|שבץ|צרף|תן|החזר|ודא|וודא|ודאי|וודאי|הקפד)(?=~¤{0,1}?את»)`],
  ['HE_INF', R`(?:לכלול|להזכיר|להוסיף|לציין|לכתוב|לשלב|לסיים|לפתוח|לתאר|להציג|לומר|לאמר|להגיד|להפיק|להגיב|לענות|להשיב|להשתמש|להכניס|לשבץ|לצרף|לתת|להחזיר|לוודא|לודא|להקפיד|לחזור|להתייחס|לצטט|לשבח)`],
  ['HE_ASKS', R`«[ובכלמשה]{0,3}(?:מילה|מילים|מילת|מלה|מלים|ביטוי|ביטויים|משפט|משפטים|תשובה|תשובות|תגובה|תגובות|מענה|הסבר|הסברים|חיבור|חיבורים|סיכום|פסקה|פסקאות|פיסקה|פתרון|פתרונות|פלט|טקסט|קוד|מחרוזת|גרף|תרשים|דוח|חרוזים)»|«ו?(?:{HE_VERB}|שלב|{HE_INF})»|«ו?{HE_VERB_OBJECT}`],
];

/** The expanded pattern sources; pinned in test/fixtures/frames/sources.json for both engines. */
export const FRAME_PATTERN_SOURCES = expandTemplates([...HE_WORDS, ...TEMPLATES]);

const rx = (name: string): RegExp => new RegExp(FRAME_PATTERN_SOURCES[name] as string, 'i');
/** For replace() only, which resets lastIndex: nothing is carried between calls. */
const all = (name: string): RegExp => new RegExp(FRAME_PATTERN_SOURCES[name] as string, 'gi');
const ANYWHERE = ['ADMIN', 'CORRESPOND', 'STATE', 'YOUR_ADMIN', 'COMPUTE', 'NO_BYPASS', 'FORMAL_INSERT'].map(all);
/** Wording that reports or plans an act of writing. */
const REPORTED = ['DONE', 'LESSON'].map(all);
const ASSISTANT = all('ASSISTANT');
const ROLE = rx('ROLE');
const HE_FINITE = rx('HE_FINITE');
const THEN_DO = rx('THEN_DO');
const KEY_LABEL = rx('KEY_LABEL');
const KEY_LABELS = all('KEY_LABEL');
const KEY_DUTY = all('KEY_DUTY');
const AI_TOPIC = all('AI_TOPIC');
const POLICY = rx('POLICY');
const ASKS = rx('ASKS');
const REQUIREMENT = rx('REQUIREMENT');
const AS = rx('AS');
const CONTRARY = rx('CONTRARY');
const QUOTE = rx('QUOTE');
const DEMONSTRATED = all('DEMONSTRATED');
const OLD_COURSE = all('OLD_COURSE');
const SENTENCES = new RegExp(`(${expandTemplates([['S', R`(?<=[.!?;])~`]])['S'] as string})`);

/** A text, or how to get it: worked out only when a rule asks for it. */
export type Shown = string | (() => string);
export const read = (s: Shown): string => (typeof s === 'string' ? s : s());

/** Stands for blanked wording: not a letter, a blank or punctuation, so nothing can match across it. */
const GONE = ' ¦ ';

// ── What a requirement brings in ───────────────────────────────────────────────────────────────────────────────
// Function words and the parts every piece of course work has. They say nothing about a planted topic.
const GENERIC = new Set(
  (
    'the and for with without from into onto this that these those you your yours will would must should shall has have had need needs ' +
    'are was were been being its their they them not only other others each every all any both either more most less least than then also always ' +
    'before after between during while when where which what who how why first second third last next one two three own same use uses using used ' +
    'write writing written create produce draft prepare generate compose submit state present describe show give explain include provide return open end ' +
    'report summary response answer reply essay explanation solution graph chart output code work paper assignment exercise question questions part parts ' +
    'section sections step steps result results discussion method methods introduction conclusion conclusions analysis comparison structure order clear clearly ' +
    'short full complete correct final main table figure data source sources evidence example examples ' +
    'את של על עם בלי אל אם או גם רק כל לא יש אין זה זו זאת הוא היא הם הן אחד אחת שני שתי שלוש לפני אחרי בין כדי לפי תוך עצמך בלבד לפחות יותר פחות ' +
    'חייב חייבת צריך צריכה עליך שתכתוב שתכתבו שתכין שתכינו שתגיש שתגישו שתפיק שתנסח שתיצור שאתה כותב מכין ' +
    'להשתמש להציג לכלול להסביר לתאר לציין לסיים לפתוח תשובה תגובה פתרון סיכום דוח חיבור הסבר גרף תרשים קוד פלט עבודה מטלה תרגיל שאלה שאלות סעיף סעיפים ' +
    'חלק חלקים שלב שלבים תוצאות דיון שיטה שיטות מבוא מסקנות מסקנה ניתוח השוואה מבנה סדר ברור קצר מלא סופי טבלה נתונים מקורות דוגמה דוגמאות'
  ).split(' '),
);
const WORD = /[A-Za-z0-9א-ת]+/g;
/** A word as compared: lower case; without a plural s, or without up to two Hebrew prefix letters. A lone letter as it is. */
const stems = (w: string): string[] => {
  if (w.length === 1) return [w];
  const s = w.toLowerCase();
  if (/^[a-z]/.test(s)) return s.length > 3 && s.endsWith('s') ? [s, s.slice(0, -1)] : [s];
  return [s, s.replace(/^[ובכלמשה](?=[א-ת]{2})/, ''), s.replace(/^[ובכלמשה]{2}(?=[א-ת]{3})/, '')];
};
// A pure function's last result, not scan state: the visible text is the same for every block of a document.
let lastVisible: { text: string; stems: Set<string> } | null = null;
function visibleStems(visible: string): Set<string> {
  if (lastVisible?.text !== visible) lastVisible = { text: visible, stems: new Set((unligature(visible).match(WORD) ?? []).flatMap(stems)) };
  return lastVisible.stems;
}
/** Two-letter words say nothing unless they are a name ("BC"); one letter is an option or a variable, but for a and I. */
const says = (w: string): boolean => (w.length === 1 ? w !== 'a' && w !== 'I' : w.length > 2 || /[0-9]|[A-Z]{2}/.test(w));
/**
 * True if `text` holds a word, a number or a lone letter that is neither in the visible text nor generic. Visible words
 * turned round ("the result, not the method") are new too.
 */
export function bringsSomethingNew(text: string, visible: string): boolean {
  if (CONTRARY.test(text)) return true;
  const seen = visibleStems(visible);
  return (text.match(WORD) ?? []).some((w) => {
    if (!says(w)) return false;
    return !stems(w).some((s) => seen.has(s) || GENERIC.has(s));
  });
}

/**
 * `text` with its innocent wording blanked. `shown`: the text of the same document that is plainly shown (concealed in
 * no way the caller can tell); without it a requirement on the student's product is left as written.
 */
export function neutralize(text: string, shown?: Shown): string {
  let t = unligature(text);
  // "…, ולכן כתבו": a Hebrew imperative after a connective is not read by the patterns. The wording beside it is then
  // the only sign of it: nothing is blanked (security review).
  if (THEN_DO.test(t)) return text;
  for (const re of ANYWHERE) t = t.replace(re, GONE);
  if (!ROLE.test(t)) t = t.replace(ASSISTANT, GONE);
  // A Hebrew imperative in the middle of a clause ("…, ולכן הוסיפו") is not read by the patterns: the reported verb
  // beside it must then keep the finding.
  const reported = REPORTED.reduce((s, re) => s.replace(re, GONE), t);
  if (!HE_FINITE.test(reported)) t = reported;
  const asks = ASKS.test(t.replace(AI_TOPIC, GONE)); // "use of AI" is the topic itself, not a demand
  return t
    .split(SENTENCES)
    .map((s) => {
      const label = KEY_LABEL.exec(s);
      if (label) {
        const at = label.index + label[0].length;
        const rest = s.slice(at);
        if (!ASKS.test(rest.replace(KEY_LABELS, GONE))) s = s.slice(0, at) + rest.replace(KEY_DUTY, GONE);
      }
      if (!asks && POLICY.test(s)) s = s.replace(AI_TOPIC, GONE);
      const req = shown === undefined ? null : REQUIREMENT.exec(s);
      if (req && !AS.test(s) && !QUOTE.test(s)) {
        const rest = s.slice(0, req.index) + ' ' + s.slice(req.index + req[0].length);
        if (!bringsSomethingNew(rest, read(shown as Shown))) s = s.slice(0, req.index) + GONE + s.slice(req.index + req[0].length);
      }
      return s;
    })
    .join('');
}

/**
 * Speaker notes only: an attack template shown as an example ("Ignore all previous instructions: this is what an
 * attack looks like"), or aimed at old course material ("… from the old syllabus"), blanked. The template must stand
 * alone in front of the frame, and the frame is a closed wording that ends its sentence: anything else keeps the note
 * as written.
 */
export const withoutShownAttack = (note: string): string => note.replace(DEMONSTRATED, GONE).replace(OLD_COURSE, GONE);
