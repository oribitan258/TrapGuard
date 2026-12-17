// The one-time consent screen (Session 33). It is shown by the options page whenever the user has not decided
// (new install, or an upgrade from 1.0.1), takes over the whole page, and has two answers of the same size:
// agree, or do not agree. Until the user agrees TrapGuard reads no file (src/consent.ts).
// Hebrew/RTL only. Tailwind v4 logical properties. No inline styles.
import { useState } from 'react';
import { ShieldLogo } from './Brand';

/** The full privacy policy (GitHub Pages of the public repo). */
export const PRIVACY_POLICY_URL = 'https://oribitan258.github.io/TrapGuard/privacy-policy.html';

export const CONSENT_TITLE = 'לפני שמתחילים: מה TrapGuard קורא ומה הוא שומר';
export const CONSENT_POINTS: readonly string[] = [
  'כשאתם מעלים קובץ לאתר AI נתמך, TrapGuard קורא אותו בדפדפן שלכם כדי לחפש טקסט מוסתר. הקובץ לא נשלח לשרת של TrapGuard ולא נשמר.',
  'בהיסטוריית הסריקות, במכשיר שלכם בלבד, נשמרים שם הקובץ, התוצאה, השעה ומקום הממצא בקובץ. טקסט הממצא עצמו לא נשמר. אפשר למחוק את ההיסטוריה בכל עת.',
  'אם תבחרו להמשיך בהעלאה, הקובץ נשלח לאתר ה־AI כרגיל.',
  'ההגדרות (ערכת נושא ואתרים שהוספתם) מסונכרנות על ידי Chrome אם הפעלתם סנכרון.',
  'בלי הסכמה TrapGuard לא בודק קבצים, והעלאות לא נעצרות.',
];
export const CONSENT_POLICY_LINK = 'מדיניות הפרטיות המלאה';
export const CONSENT_AGREE = 'אני מסכים/ה, הפעל את TrapGuard';
export const CONSENT_DECLINE = 'לא מסכים/ה';
export const CONSENT_DECLINED_TEXT =
  'TrapGuard כבוי. הקבצים שלכם לא נבדקים ולא מוגנים. אפשר להפעיל בכל עת בהגדרות.';
export const CONSENT_BACK = 'חזרה להסכמה';

const BUTTON =
  'h-11 flex-1 rounded-lg border px-4 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue';

export function ConsentScreen({ onDecide }: { onDecide: (decision: 'granted' | 'declined') => void }) {
  // "לא מסכים/ה" is an answer too (recorded as declined, TrapGuard stays off), but the screen first says plainly what
  // it means and offers the way back. Closing the tab records nothing: undecided is off as well.
  const [declined, setDeclined] = useState(false);

  return (
    <section
      data-testid="tg-consent"
      className="mx-auto flex w-full max-w-xl animate-tg-fade-in flex-col gap-5 rounded-xl border border-border bg-surface p-7"
    >
      <div className="flex items-center gap-3">
        <ShieldLogo size={30} />
        <h1 className="m-0 text-lg font-semibold leading-snug">{CONSENT_TITLE}</h1>
      </div>

      {declined ? (
        <>
          <p data-testid="tg-consent-declined" className="m-0 text-sm leading-relaxed text-text-secondary">
            {CONSENT_DECLINED_TEXT}
          </p>
          <div className="flex">
            <button
              type="button"
              data-testid="tg-consent-back"
              onClick={() => setDeclined(false)}
              className={`${BUTTON} border-crimson bg-crimson text-white hover:opacity-90`}
            >
              {CONSENT_BACK}
            </button>
          </div>
        </>
      ) : (
        <>
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {CONSENT_POINTS.map((point) => (
              <li key={point} className="flex items-start gap-2.5 text-sm leading-relaxed text-text-secondary">
                <span aria-hidden="true" className="mt-2 size-1.5 shrink-0 rounded-full bg-text-tertiary" />
                <span>{point}</span>
              </li>
            ))}
          </ul>
          <a
            href={PRIVACY_POLICY_URL}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="tg-consent-policy"
            className="text-sm text-blue hover:underline"
          >
            {CONSENT_POLICY_LINK}
          </a>
          <div className="flex gap-3">
            <button
              type="button"
              data-testid="tg-consent-agree"
              onClick={() => onDecide('granted')}
              className={`${BUTTON} border-crimson bg-crimson text-white hover:opacity-90`}
            >
              {CONSENT_AGREE}
            </button>
            <button
              type="button"
              data-testid="tg-consent-decline"
              onClick={() => {
                setDeclined(true);
                onDecide('declined');
              }}
              className={`${BUTTON} border-border bg-transparent text-text-primary hover:border-text-secondary`}
            >
              {CONSENT_DECLINE}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
