// TrapGuard popup — compact, practical status surface (Phase 6; redesigned).
// Just the essentials in a normal extension-popup footprint: brand + live status,
// a settings-gear tap-through to the full options page, and the global pause
// toggle. The whole panel has rounded edges (the body is transparent so the
// rounded <main> reads as the popup's own corners). The 100%-local privacy line
// lives on the options page now. Hebrew/RTL only.
import { ShieldLogo, Toggle, Wordmark } from '../../src/ui/Brand';
import { usePause } from '../../src/settings';
import { useTheme } from '../../src/theme';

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
  const { theme } = useTheme();

  return (
    <main
      dir="rtl"
      lang="he"
      className={`flex w-60 flex-col overflow-hidden rounded-2xl bg-bg pb-3.5 font-ui text-text-primary${theme === 'light' ? ' light' : ''}`}
    >
      {/* ── Header: brand · live status · settings gear ────────── */}
      <header className="flex items-center gap-2 px-3.5 py-2.5">
        <ShieldLogo size={26} />
        <Wordmark className="text-sm leading-none" />
        <div className="ms-auto flex items-center gap-1.5">
          <span className={`flex items-center gap-1.5 text-xs font-medium ${paused ? 'text-amber' : 'text-emerald'}`}>
            <span
              aria-label={paused ? 'מושהה' : 'פעיל'}
              className={`size-2 rounded-full ${paused ? 'bg-amber' : 'bg-emerald shadow-[0_0_6px_#30D158aa]'}`}
            />
            {paused ? 'מושהה' : 'פעיל'}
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

      {/* ── Global pause (the one control) ─────────────────────── */}
      <section className="mx-3.5 flex items-center justify-between gap-3 rounded-2xl border border-border bg-surface px-3.5 py-2.5">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-sm font-medium">הגנה פעילה</span>
          <span className="text-xs text-text-secondary">
            {paused ? 'הסריקה מושהית' : 'סורק העלאות לכלי AI'}
          </span>
        </div>
        <Toggle on={!paused} onChange={() => setPaused(!paused)} label="הפעל/השהה הגנה" />
      </section>
    </main>
  );
}
