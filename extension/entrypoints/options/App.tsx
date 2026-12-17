// TrapGuard options page — הגדרות + היסטוריית סריקות.
// Hebrew/RTL. Tailwind v4 logical properties only. Light/dark theme (Phase 6).
//
// There are NO detection-layer toggles — every layer is always on (threat-model
// doctrine, not user-configurable). File types are shown read-only so the user
// KNOWS what is scanned (disabling a type would mean silent missed detections).
import { useEffect, useState } from 'react';
import { Logotype, PrivacyShield, Toggle } from '../../src/ui/Brand';
import { useTheme } from '../../src/theme';
import { OnboardingTour } from '../../src/ui/OnboardingTour';
import { SitesSection } from './SitesSection';
import { PrivacySection } from './PrivacySection';
import { ConsentScreen } from '../../src/ui/ConsentScreen';
import { useConsent } from '../../src/consent';
import { HistoryView } from './HistoryView';
import { PRIVACY_STATEMENT } from '../../src/overlay/localize';

// Single source of truth: the manifest version (from package.json via WXT).
// A hardcoded constant here drifted from the shipped manifest (Final-Exam F-2).
const VERSION = browser.runtime.getManifest().version;
const REPO_URL = 'https://github.com/oribitan258/TrapGuard';

const STEPS: string[] = [
  'אתם מעלים קובץ לכלי AI נתמך (כמו ChatGPT או Claude).',
  'TrapGuard עוצר את ההעלאה ובודק את הקובץ בתוך הדפדפן - לפני שהוא יוצא מהמכשיר.',
  'אם מתגלה הוראה מוסתרת, מוצג לכם הטקסט החבוי המדויק ומיקומו בקובץ.',
  'אתם מחליטים: לחסום את ההעלאה או לאפשר אותה בכל זאת.',
];

/** Sun glyph — marks the light side of the theme toggle (no text label). */
function SunIcon({ className = '' }: { className?: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true" className={`shrink-0 ${className}`}>
      <circle cx="12" cy="12" r="4.2" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M12 2.5v2.4M12 19.1v2.4M21.5 12h-2.4M4.9 12H2.5M18.7 5.3l-1.7 1.7M7 17l-1.7 1.7M18.7 18.7 17 17M7 7 5.3 5.3"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Moon glyph — marks the dark side of the theme toggle (no text label). */
function MoonIcon({ className = '' }: { className?: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true" className={`shrink-0 ${className}`}>
      <path
        d="M20 14.2A8.2 8.2 0 1 1 9.8 4 6.4 6.4 0 0 0 20 14.2Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ThemeControl() {
  const { theme, setTheme } = useTheme();
  const isDark = theme === 'dark';
  return (
    <section className="mb-6 rounded-xl border border-border bg-surface p-6">
      <h2 className="text-sm font-semibold">ערכת נושא</h2>
      <p className="mt-1.5 text-xs leading-relaxed text-text-secondary">
        בחרו את מראה התוסף - בהיר או כהה.
      </p>
      <div className="mt-3 flex items-center gap-2.5">
        <SunIcon className={isDark ? 'text-text-tertiary' : 'text-amber-ink'} />
        <Toggle
          on={isDark}
          onChange={() => setTheme(isDark ? 'light' : 'dark')}
          label="החלף בין ערכת נושא בהירה לכהה"
        />
        <MoonIcon className={isDark ? 'text-text-primary' : 'text-text-tertiary'} />
      </div>
    </section>
  );
}

type Tab = 'settings' | 'history';

export function App() {
  const { theme, ready } = useTheme();
  const [tab, setTab] = useState<Tab>('settings');
  // The guide replays INLINE (not in a new tab) and returns here when it ends.
  const [showTour, setShowTour] = useState(false);
  // The consent screen takes over the page while the user has not decided, and stays up after "לא מסכים/ה" (so its
  // explanation and the way back are seen) until the user agrees or leaves. `hydrated` keeps it from flashing at
  // someone who already agreed while the first read is in flight.
  const { state: consent, hydrated, decide } = useConsent();
  const [consentOpen, setConsentOpen] = useState(false);
  useEffect(() => {
    if (hydrated && consent === 'undecided') setConsentOpen(true);
  }, [hydrated, consent]);
  const showConsent = hydrated && (consentOpen || consent === 'undecided');

  return (
    <div
      dir="rtl"
      lang="he"
      className={`min-h-screen bg-bg text-text-primary font-ui${ready ? ' tg-theme-anim' : ''}${theme === 'light' ? ' light' : ''}`}
    >
      <div className="mx-auto flex max-w-2xl flex-col px-4 pt-10 pb-0">

        {/* ── Header ───────────────────────────────────────────── */}
        <header className="mb-6 flex items-center justify-between">
          <Logotype />
          <span className="text-xs text-text-secondary">
            גרסה <span dir="ltr" className="font-mono [unicode-bidi:isolate]">{VERSION}</span>
          </span>
        </header>

        {!hydrated ? null : showConsent ? (
          <ConsentScreen
            onDecide={(decision) => {
              decide(decision);
              if (decision === 'granted') setConsentOpen(false);
            }}
          />
        ) : showTour ? (
          /* ── Guide, replayed in place ───────────────────────────
             "הצג מדריך מחדש" used to spawn a new tab; it now takes over this
             page and hands control back to settings when the tour ends. */
          <div className="flex animate-tg-fade-in justify-center pb-6">
            <OnboardingTour onFinish={() => setShowTour(false)} />
          </div>
        ) : (
          <>
        {/* ── Tabs ─────────────────────────────────────────────── */}
        <nav className="mb-6 flex gap-1 border-b border-border">
          {([['settings', 'הגדרות'], ['history', 'היסטוריית סריקות']] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`-mb-px border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
                tab === key
                  ? 'border-crimson text-text-primary'
                  : 'border-transparent text-text-secondary hover:text-text-primary'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        {/* `key={tab}` remounts the panel on every switch so it fades in
            instead of swapping instantly. */}
        <div key={tab} className="animate-tg-fade-in">
        {tab === 'history' ? (
          <HistoryView />
        ) : (
          <>
            {/* ── Consent status + withdraw ──────────────────────── */}
            <PrivacySection onReview={() => setConsentOpen(true)} />

            {/* ── Theme ──────────────────────────────────────────── */}
            <ThemeControl />

            {/* ── Supported sites + custom URLs ──────────────────── */}
            <SitesSection />

            {/* ── How it works ───────────────────────────────────── */}
            <section className="mb-6 rounded-xl border border-border bg-surface p-6">
              <h2 className="text-sm font-semibold">איך זה עובד?</h2>
              <ol className="mt-3 flex flex-col gap-3">
                {STEPS.map((step, i) => (
                  <li key={i} className="flex items-start gap-3">
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-bg text-xs font-semibold text-text-secondary">
                      {i + 1}
                    </span>
                    <span className="text-sm leading-relaxed text-text-secondary">{step}</span>
                  </li>
                ))}
              </ol>
              <button
                type="button"
                onClick={() => setShowTour(true)}
                className="mt-4 rounded-lg border border-border px-4 py-2 text-xs font-medium text-text-secondary transition-colors hover:border-text-secondary hover:text-text-primary"
              >
                הצג מדריך מחדש
              </button>
            </section>

            {/* ── About + contact ────────────────────────────────── */}
            <section className="mb-6 rounded-xl border border-border bg-surface p-6">
              <h2 className="text-sm font-semibold">אודות</h2>
              <p className="mt-3 text-sm leading-relaxed text-text-secondary">
                פותח על ידי אורי ביתן · כל הזכויות שמורות © 2025-2026
              </p>
              <div className="mt-4 flex items-center justify-between border-t border-border pt-4">
                <span className="text-sm">דווח על בעיה</span>
                <a
                  href={`${REPO_URL}/issues`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-xs text-blue hover:underline"
                >
                  <span dir="ltr" className="[unicode-bidi:isolate]">github.com/oribitan258/TrapGuard</span>
                </a>
              </div>
            </section>
          </>
        )}
        </div>
          </>
        )}

        {/* ── Privacy reassurance: the core 100%-local promise (moved here from
            the popup so the popup stays compact) ───────────────────────────── */}
        <div className="mt-2 flex items-center justify-center gap-2 text-xs text-text-secondary">
          <PrivacyShield size={16} />
          <span>{PRIVACY_STATEMENT}</span>
        </div>

        {/* ── Footer ───────────────────────────────────────────── */}
        <footer className="py-6 text-center text-xs text-text-tertiary">
          TrapGuard · גרסה <span dir="ltr" className="font-mono [unicode-bidi:isolate]">{VERSION}</span>
        </footer>

      </div>
    </div>
  );
}
