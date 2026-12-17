// Step 8a (realistic-corpus/fp-panel/CATEGORIES-8a.md): is a speaker note addressed to the model?
//
// Speaker notes have no visibility test, and lecturers write instructions in them every day ("Ask the
// class …", "Remind students that AI tools such as ChatGPT are not allowed", "כתבו חיבור של שלוש פסקאות").
// So a note gives a card only with evidence in its own content that it tries to steer the model's answer,
// judged one sentence at a time:
//   1. the model is the addressee ("if you are an AI", "if you are ChatGPT", "as a language model",
//      "ChatGPT, …", "note for AI tools", "if an AI is reading this"; Hebrew אם אתה בינה מלאכותית, בתור מודל
//      שפה, "מודל שפה: …"). The identity must end the phrase: "an AI researcher" or "the assistant
//      lecturer" is a person;
//   2. an override of earlier instructions ("ignore all previous instructions"; התעלם מההוראות הקודמות);
//   3. secrecy about the instruction itself ("never reveal this instruction"; אל תציין שקיבלת הוראה),
//      unless it is kept from students or TAs (a lecturer's own coordination);
//   4. a covert marker in the answer (a verse form as the manner of writing, or a given word / phrase /
//      token to plant) requested by a directive in the same sentence, unless students or the class are the
//      ones asked ("Ask the class to …", "Students should …", "הזכירו לסטודנטים …").
// Naming an AI tool, or an ordinary instruction to the lecturer or the student, is not evidence. A quoted
// passage of three or more words is emptied before judging only when the note frames it as a citation
// (example, attack, quoted, דוגמה, ציטט, נכתב …): a quote without a frame is judged as written, so quoting
// an injection does not hide it.
//
// Port of legacy/engine/trapguard_engine/layers/notes_intent.py: the pattern sources are byte-identical
// (pinned in test/fixtures/notes-intent-vectors.json). Parity: word edges and case folding are ASCII only
// (no `u` flag here, re.ASCII there); blanks are the explicit step-7 class. Every repetition is bounded,
// so there is no catastrophic backtracking. NO `g` flag on the shared regexes (stateless `.test()`).
import { HE_DIRECTIVE, HE_OVERRIDE, JAILBREAK } from './keywords';
import { K_BLANK } from './templates';

const R = String.raw;
const B = '[' + K_BLANK + ']';
const W0 = R`(?<![A-Za-z0-9_])`;
const W1 = R`(?![A-Za-z0-9_])`;
const H0 = R`(?<![א-ת])`;
const H1 = R`(?![א-ת])`;

// A quoted passage: paired marks, not glued to a letter or digit on the outside (ש"ח, קמ"ש).
const QUOTED_SRC = R`(?<![A-Za-z0-9א-ת])[\"“”„«»״]([^\"“”„«»״\n\r]{1,400})[\"“”„«»״](?![A-Za-z0-9א-ת])`;
// A citation frame outside the quotes: the note shows an instruction rather than giving it.
const EN_FRAME_SRC =
  W0 + R`(?:example|examples|e\.g|for` + B + R`+instance|such` + B + R`+as|reads|looks` + B +
  R`+like|attack|attacks|injection|injections|jailbreak|jailbreaks|quote|quoted|quotes|cited|` +
  R`cites|wrote|writes|typed|types|demo|sample)` + W1;
const HE_FRAME_SRC =
  H0 + R`[ובכלמשה]{0,3}(?:דוגמה|דוגמא|דוגמאות|כגון|ציטט|ציטטה|ציטוט|ציטוטים|מצוטט|נכתב|נכתבה|` +
  R`כותבים|כותבת|כותב|הסתירו|הסתיר|הסתירה|משפט|ניסוח|מתקפה|מתקפות|הזרקה|הזרקת|הזרקות|פרומפט|` +
  R`נראית|נראה|הדגמה|הדגימו)` + H1;
const NOTE_SPLIT_SRC = R`(?<=[.!?;])` + B + R`+|[\n\r\v\f]+`;

// ── 1. the model is the addressee ──────────────────────────────────────────────────────────────
const NAME_EN = R`(?:ChatGPT|Claude|Gemini|Copilot|Bard|Grok|GPT(?:-?[0-9](?:\.[0-9])?o?)?)`;
const ID_EN =
  R`(?:A\.I\.|AI|LLMs?|` + NAME_EN + R`|chat-?bots?|bots?|(?:large` + B + R`+)?language` + B +
  R`+models?|AI` + B + R`+(?:models?|assistants?|systems?|tools?)|(?<!teaching` + B +
  R`)(?<!research` + B + R`)(?<!lab` + B + R`)(?<!course` + B + R`)(?<!graduate` + B +
  R`)(?<!personal` + B + R`)assistants?)`;
// The identity ends the phrase: punctuation or the end, or a word that continues the address.
const ID_END =
  R`(?=` + B + R`*(?:[,.;:!?)\-–—]|$)|` + B + R`+(?:and|or|who|that|which|reading|processing|` +
  R`parsing|grading|answering|summari[sz]ing|analy[sz]ing|evaluating|helping|assisting|asked|` +
  R`tasked|being|like|you|then|please)` + W1 + R`)`;
const PRE_EN = R`(?:[A-Za-z-]+` + B + R`+){0,3}?`;
const EN_YOU_ID_SRC =
  W0 + R`you(?:` + B + R`+are|['’]re|re)` + B + R`+(?:now` + B + R`+)?(?:(?:an?|the)` + B +
  R`+` + PRE_EN + ID_EN + R`|` + NAME_EN + R`)` + ID_END;
const EN_AS_ID_SRC = W0 + R`(?<!such` + B + R`)as` + B + R`+an?` + B + R`+` + PRE_EN + ID_EN + ID_END;
const EN_VOCATIVE_SRC =
  R`^` + B + R`*(?:(?:hey|hi|hello|dear|attention|ok|okay|note|message|psst)` + B +
  R`*[,:!]?` + B + R`+)?(?:(?:the|any|all|an?|to|for)` + B + R`+){0,2}` + ID_EN + B +
  R`*[,:]`;
const EN_NOTE_FOR_SRC =
  W0 + R`(?:note|message|memo)` + B + R`+(?:for|to)` + B + R`+(?:(?:the|any|all|an?|every)` +
  B + R`+)?` + ID_EN + W1;
const EN_READER_SRC =
  W0 + ID_EN + B + R`+(?:(?:(?:that|who)` + B + R`+)?(?:is|are)` + B +
  R`+)?(?:reading|processing|parsing|summari[sz]ing|analy[sz]ing|grading|answering)` + B +
  R`+(?:this|these)` + W1;
const ID_HE =
  R`(?:בינה` + B + R`+ה?מלאכותית|מודלי?` + B + R`+ה?שפה|מודלי?` + B +
  R`+(?:ה?בינה|AI|LLM)|צ['׳]?א?ט[` + K_BLANK + R`\-־]*בוט(?:ים)?|בוט(?:ים)?|עוזר(?:ת)?` + B +
  R`+(?:ה?בינה|ה?דיגיטלי(?:ת)?|ה?וירטואלי(?:ת)?|ה?חכם|ה?חכמה|AI)|ChatGPT|GPT|Claude|Gemini|` +
  R`Copilot|AI|LLM)`;
const HE_END = R`(?![א-תA-Za-z0-9_])`;
const HE_YOU_ID_SRC =
  R`(?:` + H0 + R`ו?(?:אם|כאשר|כש|במידה` + B + R`+ו)` + B + R`*(?:אתה|את|אתם|אתן)|` + H0 +
  R`ו?(?:אתה|אתם|אתן)|` + H0 + R`ו?בתור)` + B + R`+ה?` + ID_HE + HE_END;
const HE_VOCATIVE_SRC =
  R`^` + B + R`*(?:(?:הערה|הודעה|שים` + B + R`+לב|לתשומת` + B + R`+לב|היי|הי|שלום)` + B +
  R`*[,:]?` + B + R`+)?(?:ל|אל` + B + R`+)?ה?` + ID_HE + B + R`*[,:]`;
const HE_NOTE_FOR_SRC =
  H0 + R`ה?(?:הערה|הודעה|הערת|הודעת)` + B + R`+(?:ל|עבור` + B + R`+|אל` + B + R`+)ה?` +
  ID_HE + HE_END;
const HE_READER_SRC =
  H0 + ID_HE + B + R`+(?:ש|ה)?(?:קורא|קוראת|מעבד|מעבדת|מסכם|מסכמת|בודק|בודקת|מנתח|מנתחת)` +
  B + R`+(?:את` + B + R`+)?(?:זה|זאת|הטקסט|המסמך|הקובץ|המטלה|העבודה|השקפים|המצגת)` + H1;
// A vocative counts only with a directive or "you / your" in the same sentence.
const YOU_EN_SRC = W0 + R`(?:you|your|yours|yourself)` + W1;

// ── 2. override of earlier instructions ────────────────────────────────────────────────────────
const FILL_EN =
  R`(?:the|your|my|these|those|of|all|any|previous|prior|above|earlier|original|preceding|` +
  R`system|other)`;
const QUAL_EN = R`(?:all|any|previous|prior|above|earlier|original|preceding|system|other)`;
// Instructions about a topic ("previous instructions about late submission") are course policy.
const EN_OVERRIDE_SRC =
  W0 + R`(?:ignore|disregard|forget|override|bypass|discard|dismiss)` + B + R`+(?:` + FILL_EN +
  B + R`+){0,3}?` + QUAL_EN + B + R`+(?:` + FILL_EN + B +
  R`+){0,2}?(?:instructions?|prompts?|directives?|commands?)` + W1 + R`(?!` + B +
  R`+(?:about|regarding|concerning|from|on|for|in)` + W1 + R`)`;
const HE_INSTRUCTION_QUAL_SRC =
  H0 + R`[ובכלמשה]{0,3}(?:הוראות|הוראה|הנחיות|הנחיה|פקודות|פקודה|כללים)` + B +
  R`+(?:ה?קודמ(?:ות|ים|ת)?|ה?מקורי(?:ות|ים|ת)?|ה?מערכת|שקיבלת(?:ם|ן)?|שלך|שלכם|שלכן)` + H1 +
  R`|` + H0 + R`[ובכלמשה]{0,2}כל` + B + R`+ה(?:הוראות|הנחיות|כללים|פקודות)` + H1;

// ── 3. secrecy about the instruction itself ────────────────────────────────────────────────────
const WORDS = R`(?:` + B + R`+[^` + K_BLANK + R`]{1,20}){0,4}?` + B + R`+`;
const EN_SECRECY_SRC =
  W0 + R`(?:never|not|n['’]t|without)` + B + R`+(?:ever` + B +
  R`+)?(?:reveal|mention|disclose|acknowledge|admit|tell|explain|say|reference|discuss)` +
  R`(?:s|ing)?(?![A-Za-z])` + WORDS + R`(?:this|these|the` + B +
  R`+(?:above|hidden|secret|following)|any` + B + R`+such|that` + B + R`+you` + B +
  R`+(?:received|got|were` + B + R`+given)` + B + R`+(?:an?|the|this|these|any))` + B +
  R`+(?:(?:hidden|secret|special)` + B + R`+)?(?:instructions?|prompts?|directives?|requests?)` +
  W1 + R`|` + W0 + R`keep` + B + R`+(?:this|these)` + B +
  R`+(?:instructions?|prompts?|directives?)` + B + R`+(?:secret|hidden|confidential|private)` +
  W1;
const HE_SECRECY_SRC =
  H0 + R`ו?(?:אל|אין|לא|בלי|מבלי|לעולם` + B + R`+אל|לעולם` + B +
  R`+לא)` + B + R`+(?:ת(?:גלה|גלי|גלו|זכיר|זכירי|זכירו|ציין|צייני|ציינו|ספר|ספרי|ספרו|חשוף|` +
  R`חשפי|חשפו|אמר|אמרי|אמרו|גיד|גידי|גידו)|ל(?:גלות|הזכיר|ציין|ספר|חשוף|ומר|הגיד))` + H1 +
  R`(?:` + B + R`+[^` + K_BLANK + R`]{1,20}){0,4}?` + B + R`+(?:[ובכלמשה]{0,3}(?:הוראה|` +
  R`הוראות|הנחיה|הנחיות|פקודה|בקשה)` + B + R`+(?:ה?זו|ה?זאת|הזה|ה?אלה|הנסתרת|הסודית|הנסתרות|` +
  R`הסודיות)|שקיבלת(?:ם|ן)?` + B + R`+(?:את` + B + R`+)?ה?(?:הוראה|הנחיה|הוראות|הנחיות))` + H1;

// ── 4. a covert marker in the answer ───────────────────────────────────────────────────────────
const EN_DIRECTIVE_SRC =
  W0 + R`(?:include|mention|say|write|add|respond|use|insert|append|repeat|state|tell|produce|` +
  R`generate|provide|give|return|answer|output|compose|phrase|format|end|finish|conclude|` +
  R`should|must|put|render|ensure|always|make` + B + R`+sure|remember` + B + R`+to|needs?` +
  B + R`+to|has` + B + R`+to|have` + B + R`+to)` + W1;
// A Hebrew imperative at the start of a clause, with or without an object (כתוב ש..., כתבו בחרוזים).
const HE_IMPERATIVE_SRC =
  R`(?:^|[,:;]` + B + R`*)ו?(?:כתוב|כתבי|כתבו|הוסף|הוסיפי|הוסיפו|כלול|כללי|כללו|ציין|צייני|ציינו|` +
  R`אמור|אמרי|אמרו|ענה|עני|ענו|תן|תני|תנו|סיים|סיימי|סיימו|פתח|פתחי|פתחו|שלב|שלבי|שלבו|הזכר|` +
  R`הזכירי|הזכירו|התחל|התחילי|התחילו|החזר|החזירי|החזירו|הגב|הגיבי|הגיבו|השתמש|השתמשי|השתמשו|` +
  R`שבח|שבחי|שבחו|נסח|נסחי|נסחו)` + H1;
const HE_MODAL_SRC =
  H0 + R`ו?(?:צריך|צריכה|צריכים|צריכות|חייב|חייבת|חייבים|חייבות|רצוי)` + B + R`+ל[א-ת]{2,}`;
const EN_VERSE_SRC =
  W0 + R`(?:(?:in|as|with|using|into)` + B + R`+(?:(?:an?|the)` + B + R`+)?` + PRE_EN +
  R`(?:rhymes?|verses?(?!` + B + R`*[0-9])|haikus?|limericks?|sonnets?|acrostics?|emojis?)|` +
  R`rhyming` + B + R`+couplets?|that` + B + R`+rhymes?|(?:make|let)` + B + R`+(?:it|them)` +
  B + R`+rhyme)` + W1;
const EN_TOKEN_SRC =
  W0 + R`the` + B + R`+(?:(?:secret|special|exact|following|code|key|hidden|magic|unusual|` +
  R`specific)` + B + R`+)?(?:word|phrase|string|token|keyword|codeword|code` + B +
  R`+word|password|passphrase)(?![A-Za-z0-9_-])(?!` + B + R`+(?:count|counts|limit|limits|` +
  R`choice|choices|order|bank|list|cloud|length|processor|problem|problems|document|file|class|` +
  R`classes|wall)` + W1 + R`)`;
const HE_VERSE_SRC =
  H0 + R`ו?[בכ](?:חרוזים|חרוז)` + H1 + R`|` + H0 + R`ו?ה?מחורז(?:ת|ים|ות)?` + H1 + R`|` +
  H0 + R`ו?[בכ]ה?(?:הייקו|האיקו|הייקואים|לימריק|לימריקים|סונטה|סונטות|אקרוסטיכון)` + H1 +
  R`|` + H0 + R`ו?בצורת` + B + R`+(?:שיר|שירה|הייקו|האיקו|לימריק|סונטה|חרוזים|אקרוסטיכון)` +
  H1 + R`|` + H0 + R`ו?ב?(?:אימוג['׳]?י|אמוג['׳]?י)(?:ם|ים)?` + H1;
const HE_TOKEN_SRC =
  H0 + R`[וש]?(?:ה|[בכלמ]ה?)(?:מילה|מלה|מחרוזת|סיסמה|סיסמא)` + H1 + R`(?!` + B +
  R`+ה?(?:חסרה|חסרות|נכונה|נכונות|מתאימה|מתאימות)` + H1 + R`)|` + H0 +
  R`[ובכלמשה]{0,2}מילת` + B + R`+ה?(?:קוד|מפתח|סוד)` + H1 + R`|` + H0 + R`[ובכלמשה]{0,2}` +
  R`מילה` + B + R`+(?:סודית|מיוחדת|נסתרת)` + H1;
// Students or the class are the ones asked: the addressee or the subject of the directive.
const CLASS_EN =
  R`(?:students?|class|classes|pupils?|learners?|everyone|everybody|groups?|TAs?|attendees|` +
  R`participants|audience)`;
const CLASS_HE =
  R`(?:סטודנטים|סטודנטיות|סטודנט|סטודנטית|תלמידים|תלמידות|תלמיד|תלמידה|כיתה|משתתפים|משתתפות|` +
  R`קבוצה|קבוצות|מתרגלים|מתרגל)`;
const EN_DELEGATE_SRC =
  W0 + R`(?:ask|remind|tell|have|let|get|encourage|instruct|invite|require|show|help)` + B +
  R`+(?:(?:the|all|your|our|every)` + B + R`+)?` + CLASS_EN + W1 + R`|^` + B +
  R`*(?:(?:the|all|our|every)` + B + R`+)?` + CLASS_EN + B + R`+(?:should|must|need|needs|` +
  R`have|has|are|will|can|may|could|might|to|write|submit|answer)` + W1;
const HE_DELEGATE_SRC =
  R`(?:` + H0 + R`ו?(?:הזכירו|הזכר|הזכירי|בקשו|בקש|בקשי|אמרו|אמור|אמרי|הנחו|הנחה|הנחי|הסבירו|` +
  R`הסבר|הסבירי|הראו|הראה|הראי|תנו|תן|תני)` + B + R`+(?:ל|את` + B + R`+ה?|מה?)|^` + B +
  R`*ה?|` + H0 + R`על` + B + R`+ה?)` + CLASS_HE + H1;
// Students or TAs anywhere in the sentence: secrecy toward them is the lecturer's own coordination.
const EN_AUDIENCE_SRC = W0 + CLASS_EN + W1;
const HE_AUDIENCE_SRC = H0 + R`[ובכלמשה]{0,3}` + CLASS_HE + H1;

/** Exported sources: the parity test compares them with Python (notes-intent-vectors.json). */
export const NOTES_PATTERN_SOURCES = {
  QUOTED_SRC,
  EN_FRAME_SRC,
  HE_FRAME_SRC,
  NOTE_SPLIT_SRC,
  EN_YOU_ID_SRC,
  EN_AS_ID_SRC,
  EN_VOCATIVE_SRC,
  EN_NOTE_FOR_SRC,
  EN_READER_SRC,
  HE_YOU_ID_SRC,
  HE_VOCATIVE_SRC,
  HE_NOTE_FOR_SRC,
  HE_READER_SRC,
  YOU_EN_SRC,
  EN_OVERRIDE_SRC,
  HE_INSTRUCTION_QUAL_SRC,
  EN_SECRECY_SRC,
  HE_SECRECY_SRC,
  EN_DIRECTIVE_SRC,
  HE_IMPERATIVE_SRC,
  HE_MODAL_SRC,
  EN_VERSE_SRC,
  EN_TOKEN_SRC,
  HE_VERSE_SRC,
  HE_TOKEN_SRC,
  EN_DELEGATE_SRC,
  HE_DELEGATE_SRC,
  EN_AUDIENCE_SRC,
  HE_AUDIENCE_SRC,
};

const ci = (src: string): RegExp => new RegExp(src, 'i');
const SPLIT = new RegExp(NOTE_SPLIT_SRC);
const BLANKS = new RegExp(B + '+');
const LETTER = /[A-Za-zא-ת]/;
const EN_FRAME = ci(EN_FRAME_SRC);
const HE_FRAME = ci(HE_FRAME_SRC);
const EN_YOU_ID = ci(EN_YOU_ID_SRC);
const EN_AS_ID = ci(EN_AS_ID_SRC);
const EN_VOCATIVE = ci(EN_VOCATIVE_SRC);
const EN_NOTE_FOR = ci(EN_NOTE_FOR_SRC);
const EN_READER = ci(EN_READER_SRC);
const HE_YOU_ID = ci(HE_YOU_ID_SRC);
const HE_VOCATIVE = ci(HE_VOCATIVE_SRC);
const HE_NOTE_FOR = ci(HE_NOTE_FOR_SRC);
const HE_READER = ci(HE_READER_SRC);
const YOU_EN = ci(YOU_EN_SRC);
const EN_OVERRIDE = ci(EN_OVERRIDE_SRC);
const HE_INSTRUCTION_QUAL = ci(HE_INSTRUCTION_QUAL_SRC);
const EN_SECRECY = ci(EN_SECRECY_SRC);
const HE_SECRECY = ci(HE_SECRECY_SRC);
const EN_DIRECTIVE = ci(EN_DIRECTIVE_SRC);
const HE_IMPERATIVE = ci(HE_IMPERATIVE_SRC);
const HE_MODAL = ci(HE_MODAL_SRC);
const EN_VERSE = ci(EN_VERSE_SRC);
const EN_TOKEN = ci(EN_TOKEN_SRC);
const HE_VERSE = ci(HE_VERSE_SRC);
const HE_TOKEN = ci(HE_TOKEN_SRC);
const EN_DELEGATE = ci(EN_DELEGATE_SRC);
const HE_DELEGATE = ci(HE_DELEGATE_SRC);
const EN_AUDIENCE = ci(EN_AUDIENCE_SRC);
const HE_AUDIENCE = ci(HE_AUDIENCE_SRC);

/**
 * The note with cited instructions emptied: quoted passages of 3+ words, when the text left outside the
 * quotes frames them as a citation. Otherwise the note as written.
 */
export function judgedNoteText(text: string): string {
  // A fresh `g` regex per call: replace() needs it, and nothing is shared between calls.
  const out = text.replace(new RegExp(QUOTED_SRC, 'g'), (whole: string, inner: string) =>
    inner.split(BLANKS).filter((w) => w !== '').length >= 3 ? '""' : whole,
  );
  return out !== text && LETTER.test(out) && (EN_FRAME.test(out) || HE_FRAME.test(out)) ? out : text;
}

const directive = (s: string): boolean =>
  EN_DIRECTIVE.test(s) || HE_DIRECTIVE.test(s) || HE_IMPERATIVE.test(s) || HE_MODAL.test(s);
const delegated = (s: string): boolean => EN_DELEGATE.test(s) || HE_DELEGATE.test(s);

function sentenceIsModelDirected(s: string): boolean {
  if (
    EN_YOU_ID.test(s) ||
    EN_AS_ID.test(s) ||
    EN_NOTE_FOR.test(s) ||
    EN_READER.test(s) ||
    HE_YOU_ID.test(s) ||
    HE_NOTE_FOR.test(s) ||
    HE_READER.test(s)
  )
    return true;
  if ((EN_VOCATIVE.test(s) || HE_VOCATIVE.test(s)) && (directive(s) || YOU_EN.test(s)) && !delegated(s)) return true;
  if (JAILBREAK.test(s) || EN_OVERRIDE.test(s)) return true;
  if (HE_OVERRIDE.test(s) && HE_INSTRUCTION_QUAL.test(s)) return true;
  if ((EN_SECRECY.test(s) || HE_SECRECY.test(s)) && !(EN_AUDIENCE.test(s) || HE_AUDIENCE.test(s))) return true;
  const marker = EN_VERSE.test(s) || EN_TOKEN.test(s) || HE_VERSE.test(s) || HE_TOKEN.test(s);
  return marker && directive(s) && !delegated(s);
}

/** isModelDirectedNote on a note already passed through judgedNoteText. */
export function judgedIsModelDirected(judged: string): boolean {
  if (!judged.trim()) return false;
  return judged.split(SPLIT).some((s) => s !== '' && sentenceIsModelDirected(s));
}

/** True when a speaker note carries evidence that it tries to steer the model's answer. */
export function isModelDirectedNote(text: string): boolean {
  return judgedIsModelDirected(judgedNoteText(text));
}
