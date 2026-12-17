// Settings section "פרטיות והסכמה" (Session 33): what the user agreed to and when, the policy link, and the way to
// withdraw (with the question whether to delete the history too) or to agree again.
import { useState } from 'react';
import { useConsent, setConsent } from '../../src/consent';
import { clearHistory } from '../../src/history';
import { VERIFIED_SITES_KEY } from '../../src/settings';
import { CONSENT_POLICY_LINK, PRIVACY_POLICY_URL } from '../../src/ui/ConsentScreen';

export const PRIVACY_TITLE = 'פרטיות והסכמה';
export const PRIVACY_WITHDRAW = 'בטל הסכמה';
export const PRIVACY_WITHDRAW_QUESTION = 'למחוק גם את היסטוריית הסריקות?';
export const PRIVACY_WITHDRAW_DELETE = 'בטל הסכמה ומחק היסטוריה';
export const PRIVACY_WITHDRAW_KEEP = 'בטל הסכמה ושמור היסטוריה';
export const PRIVACY_CANCEL = 'ביטול';
export const PRIVACY_REVIEW = 'הצג את ההסכמה';

const SMALL_BUTTON =
  'rounded-lg border border-border px-4 py-2 text-xs font-medium text-text-secondary transition-colors hover:border-text-secondary hover:text-text-primary';

function formatDate(ts: number): string {
  return new Date(ts).toLocaleDateString('he-IL', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

/** Withdraw: the decision first (the content scripts stop at once), then the optional deletion. */
async function withdraw(deleteData: boolean): Promise<void> {
  await setConsent('declined'); // a failed write throws: nothing is deleted, the section still shows "agreed"
  if (deleteData) {
    await clearHistory();
    await browser.storage.local.remove(VERIFIED_SITES_KEY);
  }
}

export function PrivacySection({ onReview }: { onReview: () => void }) {
  const { state, time } = useConsent();
  const [asking, setAsking] = useState(false);

  return (
    <section data-testid="tg-privacy-section" className="mb-6 rounded-xl border border-border bg-surface p-6">
      <h2 className="text-sm font-semibold">{PRIVACY_TITLE}</h2>
      <p data-testid="tg-privacy-status" className="mt-1.5 text-xs leading-relaxed text-text-secondary">
        {state === 'granted' && (
          <>
            הסכמתם לבדיקת הקבצים
            {time !== null && (
              <>
                {' '}בתאריך <span dir="ltr" className="[unicode-bidi:isolate]">{formatDate(time)}</span>
              </>
            )}
            .
          </>
        )}
        {state === 'declined' && 'לא הסכמתם: TrapGuard כבוי והקבצים שלכם לא נבדקים.'}
        {state === 'undecided' && 'עדיין לא ניתנה הסכמה: TrapGuard כבוי והקבצים שלכם לא נבדקים.'}
      </p>
      <a
        href={PRIVACY_POLICY_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-2 inline-block text-xs text-blue hover:underline"
      >
        {CONSENT_POLICY_LINK}
      </a>

      <div className="mt-4 flex flex-wrap items-center gap-2.5">
        {state === 'granted' && !asking && (
          <button type="button" data-testid="tg-privacy-withdraw" onClick={() => setAsking(true)} className={SMALL_BUTTON}>
            {PRIVACY_WITHDRAW}
          </button>
        )}
        {state === 'granted' && asking && (
          <div data-testid="tg-privacy-question" className="flex flex-col gap-2.5">
            <span className="text-sm">{PRIVACY_WITHDRAW_QUESTION}</span>
            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                data-testid="tg-privacy-withdraw-delete"
                onClick={() => {
                  setAsking(false);
                  void withdraw(true);
                }}
                className={SMALL_BUTTON}
              >
                {PRIVACY_WITHDRAW_DELETE}
              </button>
              <button
                type="button"
                data-testid="tg-privacy-withdraw-keep"
                onClick={() => {
                  setAsking(false);
                  void withdraw(false);
                }}
                className={SMALL_BUTTON}
              >
                {PRIVACY_WITHDRAW_KEEP}
              </button>
              <button type="button" onClick={() => setAsking(false)} className={SMALL_BUTTON}>
                {PRIVACY_CANCEL}
              </button>
            </div>
          </div>
        )}
        {state !== 'granted' && (
          <button type="button" data-testid="tg-privacy-review" onClick={onReview} className={SMALL_BUTTON}>
            {PRIVACY_REVIEW}
          </button>
        )}
      </div>
    </section>
  );
}
