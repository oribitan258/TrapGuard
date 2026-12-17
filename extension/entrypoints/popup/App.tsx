// TrapGuard popup — compact, practical status surface (Phase 6; redesigned).
// Just the essentials in a normal extension-popup footprint: brand + live status,
// a settings-gear tap-through to the full options page, and the global pause
// toggle. The whole panel has rounded edges: <main> itself is rounded +
// clipped (we don't rely on Chrome to round the popup frame — it doesn't on
// every build), and <body> is kept in the same theme so the clipped corners
// blend rather than leaking a mismatched-colour sliver (see tailwind.css).
// The 100%-local privacy line lives on the options page now. Hebrew/RTL only.
//
// The onboarding guide is NOT shown here or auto-triggered anywhere — it only
// appears when the user opens it themselves via "הצג מדריך מחדש" in settings
// (entrypoints/options/App.tsx), inline on that same page.
import { useEffect } from 'react';
import { ShieldLogo, Toggle, Wordmark } from '../../src/ui/Brand';
import { usePause } from '../../src/settings';
import { useTheme } from '../../src/theme';
import { useConsent } from '../../src/consent';

/** Settings cog — opens the full options page (Feather "settings" glyph). */
function GearIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="shrink-0">
      <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.8" />
      <path
        d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function App() {
  const { paused, setPaused } = usePause();
  const { state: consent, hydrated } = useConsent();
  const noConsent = hydrated && consent !== 'granted';
  const { theme, ready } = useTheme();

  // Mirror the theme onto <body> too — <main>'s rounded corners clip to
  // reveal body behind them, so body needs the same `--color-bg` or the clip
  // shows a mismatched-colour leak (see the comment on `body` in tailwind.css).
  // `tg-theme-anim` rides along so a live toggle crossfades body in step with
  // <main> instead of jumping a frame ahead of it at the corners.
  useEffect(() => {
    document.body.classList.toggle('light', theme === 'light');
    document.body.classList.toggle('tg-theme-anim', ready);
  }, [theme, ready]);

  return (
    <main
      dir="rtl"
      lang="he"
      className={`flex w-60 flex-col overflow-hidden rounded-2xl bg-bg pb-3.5 font-ui text-text-primary${ready ? ' tg-theme-anim' : ''}${theme === 'light' ? ' light' : ''}`}
    >
      {/* ── Header: brand · live status · settings gear ────────── */}
      <header className="flex items-center gap-2 px-3.5 py-2.5">
        <ShieldLogo size={26} />
        <Wordmark className="text-sm leading-none" />
        {/* Build number. A version is the first thing anyone needs when a report
            says "it still does X" — and it is the only way to tell, at a glance,
            that the copy actually running is the one you think it is. LTR-isolated
            per the RTL mandate (inline numbers). */}
        <span
          dir="ltr"
          className="text-[10px] leading-none text-text-secondary/70 [unicode-bidi:isolate]"
        >
          {browser.runtime.getManifest().version}
        </span>
        <div className="ms-auto flex items-center gap-1.5">
          <span
            data-testid="tg-popup-status"
            className={`flex items-center gap-1.5 text-xs font-medium ${paused || noConsent ? 'text-amber-ink' : 'text-emerald-ink'}`}
          >
            <span
              aria-hidden="true"
              className={`size-2 rounded-full ${paused || noConsent ? 'bg-amber' : 'bg-emerald shadow-[0_0_6px_#30D158aa]'}`}
            />
            {noConsent ? 'כבוי' : paused ? 'מושהה' : 'פעיל'}
          </span>
          <button
            type="button"
            onClick={() => browser.runtime.openOptionsPage()}
            aria-label="הגדרות והיסטוריה"
            className="flex size-7 items-center justify-center rounded-lg text-text-secondary transition-colors duration-150 hover:bg-white/5 hover:text-text-primary"
          >
            <GearIcon />
          </button>
        </div>
      </header>

      {/* ── No consent: TrapGuard reads nothing; one button to the consent screen ───────────── */}
      {noConsent && (
        <section
          data-testid="tg-popup-no-consent"
          className="mx-3.5 flex flex-col gap-2.5 rounded-2xl border border-amber bg-surface px-3.5 py-2.5"
        >
          <span className="text-sm font-medium">{consent === 'declined' ? 'כבוי: לא ניתנה הסכמה' : 'ממתין להסכמה'}</span>
          <span className="text-xs leading-relaxed text-text-secondary">
            בלי הסכמה TrapGuard לא בודק קבצים והעלאות לא נעצרות.
          </span>
          <button
            type="button"
            data-testid="tg-popup-consent-button"
            onClick={() => void browser.runtime.openOptionsPage()}
            className="h-8 rounded-lg border border-border text-xs font-medium transition-colors hover:border-text-secondary"
          >
            הצג ואשר
          </button>
        </section>
      )}

      {/* ── Global pause (the one control) ─────────────────────── */}
      {!noConsent && <section className="mx-3.5 flex items-center justify-between gap-3 rounded-2xl border border-border bg-surface px-3.5 py-2.5">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-sm font-medium">הגנה פעילה</span>
          <span className="text-xs text-text-secondary">
            {paused ? 'הסריקה מושהית' : 'סורק העלאות לכלי AI'}
          </span>
        </div>
        <Toggle on={!paused} onChange={() => setPaused(!paused)} label="הפעל/השהה הגנה" />
      </section>}
    </main>
  );
}
