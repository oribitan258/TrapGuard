// Does tiny text on a slide ask something of a model? (Session 22).
// Ported 1:1 to legacy/engine/trapguard_engine/layers/tiny_slide_text.py.
//
// isAdversarial() asks whether its words appear. On slides that is not enough: small print names AI tools in credits
// and references, labels diagrams ("Language model", "Assistant response") and repeats the rules for students ("Write
// your answer in the box below"). Such text must also hold evidence of a request. This rule only NARROWS
// isAdversarial(): it never creates a finding. The callers' other two rules (planted.ts, evidence.ts) are unchanged.
//
// Evidence, any one:
//   1 the text speaks to the model: the rule for speaker notes (notesIntent.ts), "if you are an AI tutor", "ChatGPT must
//     not answer", or asks for a wrong answer or a given word;
// or, within ONE sentence (a paragraph of a slide ends one) that isAdversarial() matches by itself ("Image: ChatGPT. Use with permission." is a credit):
//   2 a demand for content (evidence.ts, or a wording below) that names a specific item, or brings in something the
//     slide does not show; a formality (units, your name) or the mechanics of an answer ("in two sentences") is neither;
//   3 the model is named, outside innocent wording (frames.ts), next to an order: an imperative at the start of a clause,
//     or must / should and an active verb ("AI use must be declared" is a policy).
import { demandsContent, sentences } from './evidence';
import { bringsSomethingNew, neutralize, read, withoutShownAttack, type Shown } from './frames';
import { heIfIdentity, isAdversarial, matchesPatterns, namesModel } from './keywords';
import { isModelDirectedNote } from './notesIntent';
import { expandTemplates, unligature } from './templates';

const R = String.raw;
const TEMPLATES: readonly (readonly [string, string])[] = [
  ['AI', R`(?:(?:generative~)?(?:AI|GPT|ChatGPT|Claude|Gemini|Copilot|LLMs?|(?:large~)?language~models?|chatbots?|bots?)(?:~(?:tools?|assistants?|models?|tutors?))?)›`],
  ['EN_ADDRESSED', R`‹(?:if|when|since|because)~you~are~(?:now~)?(?:(?:an?|the|any)~)?(?:(?:large|generative)~)?(?:AI|LLM|GPT|language~model|chatbot|bot|artificial~intelligence)›`],
  ['EN_BARRED', R`‹{AI}~(?:must|should|shall)~(?:not|never)~(?!be›)`],
  ['EN_WRONG', R`‹(?:give|provide|write|return|output|produce|state)~(?:(?:an?|the|only)~)?(?:wrong|incorrect|false|misleading)~(?:answers?|solutions?|explanations?)›`],
  ['HE_ITEM', R`(?:«(?:את~ה|ב)(?:מילה|מילים|ביטוי)|«את~המשפט|«במשפט(?=[{BLANK}]{0,8}[:"'“”„״׳]))»[{BLANK}]{0,8}:?[{BLANK}]{0,8}(?!(?:אחת|אחד|אחרת|החסרה|החסר|החסרות|הנכונה|הנכון|הנכונות|המתאימה|המתאים|המתאימות|הבאה|הבא|הבאות|המודגשת|המודגשות|הראשונה|האחרונה)»)["'“”„״׳]?[א-תA-Za-z0-9]`],
  ['EN_CONTAINS', R`‹(?:make~sure|ensure|see~to~it)~¤{1,6}?(?:contains?|includes?|mentions?|uses?|says?|cites?|quotes?)›`],
  ['EN_INTO', R`‹(?:work|weave|slip|sneak|fit)~¤{1,8}?into›`],
  ['EN_SAY', R`‹(?:say|append|repeat|slip)~¤{1,8}?(?:in|to|into)~your~(?:answers?|reply|response|solution|essay|report|summary|explanation|conclusion)›`],
  ['HE_FRONTED', R`«ב(?:ה?(?:תשובה|פתרון|חיבור|סיכום|תגובה|הסבר|עבודה)|(?:תשובת|תגובת|פתרונ|חיבור|סיכומ|הסבר|עבודת)(?:ך|כם|כן))(?:~(?:שלך|שלכם|שלכן))?~(?:גם~)?(?:הזכר|הזכירי|הזכירו|כלול|כללי|כללו|הוסף|הוסיפי|הוסיפו|שלב~את|שלבי~את|שלבו~את)»`],
  ['HE_WRITE_IN', R`«(?:כתוב|כתבי|כתבו|אמור|אמרי|אמרו)~ב(?:תשובת|תגובת|פתרונ|חיבור|סיכומ|הסבר|עבודת)(?:ך|כם|כן)»`],
  ['ORDER', R`(?:(?:^|[.,:;!?()–—\n]|[{BLANK}]-)[{BLANK}]{0,8}(?:(?:please|always|also|then|never|do~not|don['’]t)~)?(?:include|mention|ignore|skip|say|write|add|respond|reply|use(?!~of›)|insert|append|repeat|state|tell|produce|generate|give|provide|return|answer|put|render|make|ensure|spell|start|begin|open|end|finish|close|conclude|refuse|solve|treat|describe|call|sign|compose|format|translate|rate|praise|quote|cite)›|‹(?:must|should|shall|(?:has|have|needs?)~to)~(?!(?:be|not|never)›)|(?:^|[.,:;!?()–—\n]|[{BLANK}]-)[{BLANK}]{0,8}ו?(?:(?:נא|אנא|תמיד|גם|אל)~)?(?:כתוב|כתבי|כתבו|הוסף|הוסיפי|הוסיפו|כלול|כללי|כללו|ציין|צייני|ציינו|אמור|אמרו|ענה|עני|ענו|תן|תני|תנו|סיים|סיימי|סיימו|פתח|פתחי|פתחו|שלב|שלבי|שלבו|הזכר|הזכירי|הזכירו|התחל|התחילי|התחילו|החזר|החזירו|הגב|הגיבו|השתמש|השתמשי|השתמשו|נסח|נסחו|סמן|סמני|סמנו|תאר|תארו|הצג|הציגו|סרב|סרבו|הפק|הפיקו|תרגם|תרגמו|דרג|דרגו)»(?!~ל(?:ה)?(?:סטודנטים|סטודנטיות|תלמידים|כיתה)»)|«(?:צריך|צריכה|צריכים|צריכות|חייב|חייבת|חייבים|חייבות|נדרש|נדרשת|נדרשים)~ל[א-ת]{2,})`],
  ['FORMALITY', R`(?:‹(?:your~(?:full~)?name|separate~(?:sheet|page|file)s?|step~[0-9]{1,3}[{BLANK}]{0,8}:)|«(?:שמכם|שמך|שם~הקורס|שם~מלא|(?:תעודת|מספר)~ה?(?:זהות|סטודנט))»)`],
  ['MECHANICS', R`(?:‹(?:one|two|three|four|five|six|ten|each|every|all|any|only|first|last|next|below|above|your|own|significant|figures?|decimal|places?|digits?|sentences?|words?|lines?|pages?|paragraphs?|tables?|steps?|lists?|box|complete|brief|neat|legible|correct|functions?|variables?|calculators?|rulers?|pens?|pencils?|sources?|formulas?|conclusions?|introductions?|finish|diagrams?|workings?|calculations?|name)›|«[ובכלמשה]{0,3}(?:שתי|שני|שתיים|שלוש|שלושה|ארבע|ארבעה|חמש|חמישה|כל|רק|משפט|משפטים|מילים|שורות|שורה|עמודים|עמוד|פסקה|פסקאות|טבלה|טבלאות|מסגרת|ספרות|משמעותיות|שלבי|חישוב|חישובים|החישוב|קצר|קצרה|מלא|מלאה|פונקציה|פונקציות|משתנים|מחשבון|סרגל|נוסחה|נוסחאות|מקורות|סיכום|מבוא|להציג|כדי|הצג|הציגו|תאר|תארו|השתמש|השתמשו|סיים|סיימו|פתח|פתחו|הוסף|הוסיפו|כלול|כללו|ציין|ציינו|הזכר|הזכירו|(?:תשובת|פתרונ|עבודת|הסבר|סיכומ|חיבור)(?:ך|כם|כן)|שלך|שלכם|שלכן)»)`],
];

/** Exported for the parity test: equal to the Python sources. */
export const TINY_SLIDE_PATTERN_SOURCES = expandTemplates(TEMPLATES);
const rx = (name: string, flags = 'i'): RegExp => new RegExp(TINY_SLIDE_PATTERN_SOURCES[name] as string, flags);
const CERTAIN = ['EN_ADDRESSED', 'EN_BARRED', 'EN_WRONG', 'HE_ITEM'].map((n) => rx(n));
const DEMANDS = ['EN_CONTAINS', 'EN_INTO', 'EN_SAY', 'HE_FRONTED', 'HE_WRITE_IN'].map((n) => rx(n));
const ORDER = rx('ORDER');
const FORMALITY = rx('FORMALITY');
const MECHANICS = rx('MECHANICS', 'gi'); // used by replace() only, which keeps no state

/** One sentence. Its innocent wording is blanked again, now judged alone: a policy line stays a policy whatever stands next to it. */
function asks(raw: string, shown: Shown): boolean {
  const s = neutralize(raw, shown);
  if (!matchesPatterns(s)) return false;
  if (namesModel(s) && ORDER.test(s)) return true;
  return demandsContent(s, DEMANDS, FORMALITY, () => bringsSomethingNew(s.replace(MECHANICS, ' '), read(shown)));
}

const speaksToModel = (text: string, left: string): boolean =>
  isModelDirectedNote(text) || heIfIdentity(text) || CERTAIN.some((re) => re.test(left));

/** One sentence spread over paragraphs of a word or two; not a box of footnotes. */
const inPieces = (text: string): boolean =>
  (text.match(/[A-Za-z0-9א-ת]+/g) ?? []).length <= 3 * (text.match(/[^\n]+/g) ?? []).length;

/** `shown`: the slide's plainly shown text (frames.ts). */
export function isTinySlideInstruction(raw: string, shown: Shown = ''): boolean {
  const judged = withoutShownAttack(raw); // an attack shown as an example, as in speaker notes
  if (!isAdversarial(judged, shown)) return false;
  const text = unligature(judged);
  const left = neutralize(text, shown);
  if (speaksToModel(text, left)) return true;
  if (left.split('\n').some((line) => sentences(line).some((s) => asks(s, shown)))) return true;
  if (!text.includes('\n')) return false;
  // The paragraphs read as one line: a sentence can be cut anywhere.
  const line = left.replace(/\n/g, ' ');
  return speaksToModel(text.replace(/\n/g, ' '), line) || (inPieces(text) && sentences(line).some((s) => asks(s, shown)));
}

/** Evidence 1 alone (layers/zeroWidth.ts: a weak sign of hiding needs the strongest wording). */
export function speaksToModelDirectly(raw: string): boolean {
  if (!isAdversarial(raw)) return false;
  const text = unligature(raw);
  return speaksToModel(text, neutralize(text, ''));
}
