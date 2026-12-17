// Ported 1:1 from src/main.overlay.tsx — layer descriptions + location formatter.
// Hebrew-only (CLAUDE.md language mandate). Runs in the bridge's isolated world.
import { ZERO_WIDTH_CHARS } from '../engine/layers/zeroWidth';
import { HOLD_FALLBACK_MS, SCAN_DEADLINE_MS } from '../scanDeadline';

/**
 * Strip invisible Unicode format/direction controls from an attacker-influenced
 * DISPLAY string (filenames in the overlay header and scan history). A crafted
 * filename embedding an RTL override (U+202E) would otherwise visually reorder
 * in the UI (the classic "gnp.exe" shown as "exe.png" spoof). Reuses the
 * engine's own Trojan-Source codepoint set — single source of truth.
 *
 * NEVER applied to the payload: Alert & Reveal shows the hidden instruction
 * VERBATIM (doctrine); the payload block is already bidi-isolated.
 */
export function sanitizeDisplayName(name: string): string {
  return [...name].filter((c) => !ZERO_WIDTH_CHARS.has(c)).join('');
}

/** Human-readable Hebrew description of each detection layer. */
export const LAYER_DESCRIPTIONS: Record<string, string> = {
  color_threshold: 'צבע הטקסט כמעט זהה לרקע - בלתי נראה לעין',
  micro_font:      'גופן זעיר מתחת ל-2 נקודות - בלתי נראה לעין',
  spatial:         'טקסט מוסתר מחוץ לגבולות הדף',
  z_index:         'טקסט קבור מתחת לתמונה',
  regex_keyword:   'הוראה לבינה מלאכותית בטקסט מוסתר',
  hidden_attr:     'מאפיין "מוסתר" הוחל על הטקסט',
  white_on_white:  'טקסט מוסתר באמצעות התאמת צבע לרקע',
  tiny_font:       'גופן זעיר בלתי נראה',
  speaker_notes:   'ההוראה הוסתרה בהערות הדובר של המצגת',
  off_slide:       'צורה עם טקסט הוסתרה מחוץ לגבולות השקף',
  zero_width:      'תווים בלתי נראים (Unicode) הוטמעו בתוך הטקסט',
  unshown:         'הטקסט קיים בקובץ אך אינו מוצג בעמוד',
};

// ── the yellow card (Session 29, owner's wording) ───────────────────────────
export const YELLOW_TITLE = 'נמצא טקסט מוסתר';
export const YELLOW_BODY = 'בקובץ נמצא טקסט מוסתר שעשוי להכיל הוראות לכלי AI. מומלץ לבדוק אותו לפני ההעלאה.';
export const YELLOW_CANCEL = 'בטל העלאה';
export const YELLOW_CONTINUE = 'המשך בהעלאה';
export const YELLOW_CLOSE = 'סגור ובטל את ההעלאה';
export const REVEAL = 'הצג את הטקסט המוסתר';
export const CONCEAL = 'הסתר את הטקסט';
/** In a red card, above the yellow findings of the same file. */
export const YELLOW_IN_RED = 'נמצא גם טקסט מוסתר שכוונתו אינה ברורה';
/** Shown wherever a card has no countdown. The number follows HOLD_FALLBACK_MS. */
export const WAITING_NOTE = `ההעלאה ממתינה לבחירה שלך. בלי בחירה תוך ${HOLD_FALLBACK_MS / 60_000} דקות היא תיחסם.`;
export const PARTIAL_NOTE = 'חלק מהקובץ לא נבדק. ייתכן שיש בו טקסט מוסתר נוסף.';
export const MORE_TEXT = 'הצג את המשך הטקסט';

/** "one" follows the noun in Hebrew and takes no digit. */
const counted = (n: number, one: string, many: string): string => (n === 1 ? one : `${n} ${many}`);
export const passagesFound = (n: number): string => (n === 1 ? 'נמצא קטע אחד' : `נמצאו ${n} קטעים`);
export const morePassages = (n: number): string => `הצג עוד ${counted(n, 'קטע אחד', 'קטעים')}`;
export const moreFindings = (n: number): string => `הצג עוד ${counted(n, 'ממצא אחד', 'ממצאים')}`;
export const cutNote = (total: number, shown: number): string => `נמצאו ${total} קטעים. מוצגים ${shown} הראשונים.`;

/** An upload that was blocked although the user chose nothing. */
export const BLOCKED_NOTICES = {
  'no-choice': `ההעלאה נחסמה: לא התקבלה בחירה תוך ${HOLD_FALLBACK_MS / 60_000} דקות.`,
  hidden: 'ההעלאה נחסמה: כרטיס הבחירה הוסתר על ידי הדף. אפשר להעלות את הקובץ שוב.',
  'too-many': 'ההעלאה נחסמה: יותר מדי קבצים ממתינים להחלטה. אפשר להעלות את הקובץ שוב.',
  'consent-withdrawn': 'ההעלאה נחסמה כי ההסכמה בוטלה לפני שבחרתם מה לעשות. TrapGuard כבוי.',
} as const;

/** TrapGuard is off because the user has not agreed (or withdrew): shown once per tab, at the first file pick. */
export const NOTICE_NO_CONSENT = 'TrapGuard כבוי: לא ניתנה הסכמה, הקובץ לא נבדק.';
export const NOTICE_NO_CONSENT_ACTION = 'להסכמה';
/** A scan was stopped because the user withdrew consent; the upload goes on, unchecked. */
export const NOTICE_CONSENT_WITHDRAWN = 'הבדיקה הופסקה כי ההסכמה בוטלה. הקובץ לא נבדק וההעלאה ממשיכה.';

/** Scan history: verdict `infected` (a trap suspected) and the filter chip for it. */
export const HISTORY_TRAP = 'חשד למלכודת';

/** The privacy line at the bottom of the settings page. Scanning is local; TrapGuard has no server to send a file to. */
export const PRIVACY_STATEMENT = 'הסריקה מתבצעת מקומית בדפדפן. הקבצים אינם נשלחים לשרתי TrapGuard.';

/** Scan history: a file with hidden text of unknown intent. Its text is never stored. */
export const HISTORY_HIDDEN_TEXT = 'טקסט מוסתר';
export const HISTORY_TEXT_NOT_KEPT = 'הטקסט עצמו אינו נשמר בהיסטוריה.';
export const HISTORY_MORE = 'ממצאים נוספים';
export const HISTORY_FINDINGS = 'הממצאים';

/**
 * Passive "scan not completed" notice (D1). ONE wording for every scan failure:
 * it never calls the user's file corrupt — a failure to OPEN a fragment or a
 * file is not proof the file is broken. The reason line appears only when the
 * engine has evidence for it.
 */
export const NOTICE_TITLE = 'הסריקה לא הושלמה';

/** Evidence-backed reason per engine error code (others → no reason line). */
export const NOTICE_REASONS: Record<string, string> = {
  CORRUPT: 'לא ניתן לפתוח את הקובץ',
  ENCRYPTED: 'הקובץ מוצפן',
  OVERSIZED: 'הקובץ גדול מדי',
  INTERNAL: 'תקלה פנימית',
  TIMEOUT: 'הסריקה לא הושלמה בזמן',
  IO: 'תקלה פנימית',
};

/**
 * The TIMEOUT notice, whole (owner decision 2026-12-06): this one sentence
 * replaces title · reason and the body line. History still records
 * "לא נבדק" with NOTICE_REASONS.TIMEOUT. The number follows SCAN_DEADLINE_MS.
 */
export const NOTICE_TIMEOUT = `הסריקה לא הושלמה בתוך ${SCAN_DEADLINE_MS / 1000} שניות. ההעלאה ממשיכה.`;

/** Shown ONLY with evidence: a partial Content-Range or a slice of a larger file. */
export const NOTICE_PARTS = 'האתר מעלה את הקובץ בחלקים';

/** The honest consequence: the file was NOT checked, the upload goes on. */
export const NOTICE_BODY = 'TrapGuard לא בדק את הקובץ הזה. ההעלאה ממשיכה כרגיל.';

/** A scanned upload body that had no filename (not a picked file): history row + infected card. */
export const HISTORY_UNNAMED = 'בקשת העלאה ללא שם';

/** History header, singular forms (Hebrew: "one" follows the noun, no digit). */
export const HISTORY_ONE_FILE = 'קובץ אחד נסרק';
export const HISTORY_ONE_UNNAMED = 'בקשת העלאה אחת ללא שם';

/** Scan history badge for verdict 'error': the scan failed, so the file was NOT checked. */
export const HISTORY_NOT_CHECKED = 'לא נבדק';

/** Error codes that produce the notice (UNSUPPORTED stays silent, as before). */
export function isNoticeCode(code: string | undefined): boolean {
  return code !== undefined && Object.hasOwn(NOTICE_REASONS, code);
}

/** DOCX part names (location `part`, absent for the main document) → Hebrew. */
const DOCX_PARTS: readonly [RegExp, string][] = [
  [/^header/, 'כותרת עליונה'],
  [/^footer/, 'כותרת תחתונה'],
  [/^footnotes$/, 'הערות שוליים'],
  [/^endnotes$/, 'הערות סיום'],
];

const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);

/** "כותרת עליונה, טבלה 1, שורה 3, תא 2, פסקה 1" — only the parts the location has. */
function formatDocxLocation(location: Record<string, unknown>): string {
  const out: string[] = [];
  const part = location['part'];
  if (typeof part === 'string') {
    const label = DOCX_PARTS.find(([re]) => re.test(part));
    if (label !== undefined) out.push(label[1]);
  }
  const textbox = num(location['textbox']);
  if (textbox !== undefined) out.push(`תיבת טקסט ${textbox}`);
  const table = num(location['table']);
  if (table !== undefined) {
    out.push(`טבלה ${table}`);
    const row = num(location['row']);
    const cell = num(location['cell']);
    if (row !== undefined) out.push(`שורה ${row}`);
    if (cell !== undefined) out.push(`תא ${cell}`);
  }
  const para = num(location['paragraph']);
  if (para !== undefined) out.push(`פסקה ${para}`);
  return out.join(', ');
}

/** Return a Hebrew location string for a threat's location object + file type. */
export function formatLocation(
  location: Record<string, unknown>,
  fileType: string,
): string {
  if (fileType === 'pdf') {
    const page = location['page'] as number | undefined;
    return page != null ? `עמוד ${page}` : '';
  }
  if (fileType === 'docx') {
    return formatDocxLocation(location);
  }
  if (fileType === 'pptx') {
    const slide = num(location['slide']);
    if (slide === undefined) return '';
    const para = num(location['paragraph']);
    return para !== undefined ? `שקף ${slide}, פסקה ${para}` : `שקף ${slide}`;
  }
  if (fileType === 'txt' || fileType === 'md') {
    const line = location['line'] as number | undefined;
    const col  = location['col']  as number | undefined;
    if (line != null && col != null) return `שורה ${line}, עמודה ${col}`;
    if (line != null) return `שורה ${line}`;
  }
  return '';
}

/** At most this many places are written out; the rest are counted. */
const MAX_PLACES = 6;
/** [one, many] for file types whose places are plain numbers. */
const NUMBERED: Partial<Record<string, { key: string; many: string }>> = {
  pdf: { key: 'page', many: 'עמודים' },
  pptx: { key: 'slide', many: 'שקפים' },
};

/** Several places as one Hebrew line: "עמודים 1, 2, 5". Equal places are named once. */
export function formatPlaces(locations: readonly Record<string, unknown>[], fileType: string): string {
  const labels = [...new Set(locations.map((l) => formatLocation(l, fileType)).filter((l) => l !== ''))];
  const [only] = labels;
  if (only === undefined) return '';
  if (labels.length === 1) return only;
  const more = (n: number): string => (n > 0 ? ` ועוד ${n}` : '');
  const numbered = NUMBERED[fileType];
  if (numbered !== undefined) {
    const all = [...new Set(locations.map((l) => num(l[numbered.key])).filter((n) => n !== undefined))].sort((a, b) => a - b);
    if (all.length === 1) return formatLocation({ [numbered.key]: all[0] }, fileType);
    return `${numbered.many} ${all.slice(0, MAX_PLACES).join(', ')}${more(all.length - MAX_PLACES)}`;
  }
  return `${labels.slice(0, MAX_PLACES).join(' · ')}${more(labels.length - MAX_PLACES)}`;
}
