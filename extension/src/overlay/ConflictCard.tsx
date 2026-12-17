// Conflict card (D3).
//
// The site is uploading bytes that match SEVERAL files the user picked, and the
// user decided differently on them (one blocked, another allowed). TrapGuard
// cannot tell which file this upload belongs to, so it never applies "the first
// match": it holds the upload and asks. With no answer the default is BLOCK —
// the bytes are identical to content the user blocked.
//
// Names are display-sanitized (bidi-spoof-safe). STYLING: Tailwind v4 logical-
// property classes only (no inline `style`). RTL.
import { FileName } from '../ui/FileName';
import { sanitizeDisplayName } from './localize';
import { useCountdown } from './useCountdown';

const AUTO_BLOCK_SECONDS = 30;

interface Props {
  files: ReadonlyArray<{ name: string; blocked: boolean }>;
  /** Resolved theme — toggles the `light` token overrides on this root. */
  theme?: 'light' | 'dark';
  onBlock: () => void;
  onAllow: () => void;
}

export function ConflictCard({ files, theme = 'dark', onBlock, onAllow }: Props) {
  const countdown = useCountdown(AUTO_BLOCK_SECONDS, false, onBlock);

  return (
    <div dir="rtl" lang="he" className={`tg-theme-anim pointer-events-none fixed inset-x-0 bottom-6 z-[2147483647] flex justify-center px-4 font-ui${theme === 'light' ? ' light' : ''}`}>
      <aside
        role="alertdialog"
        aria-live="assertive"
        aria-label="ההעלאה תואמת כמה קבצים"
        data-testid="tg-conflict"
        className="pointer-events-auto flex w-90 flex-col gap-3 overflow-hidden rounded-2xl border border-border bg-surface p-3.5 text-text-primary shadow-[0_8px_32px_rgba(0,0,0,0.55)] animate-tg-slide-in"
      >
        <div className="flex items-start justify-between gap-2">
          <h2 className="m-0 text-sm font-semibold leading-tight">ההעלאה תואמת כמה קבצים</h2>
          <div className="flex shrink-0 items-center gap-1.5">
            <span
              aria-label={`חסימה אוטומטית בעוד ${countdown} שניות`}
              className="text-[11px] tabular-nums text-text-secondary"
            >
              {countdown}
            </span>
            <button
              type="button"
              onClick={onBlock}
              aria-label="סגור וחסום"
              className="flex size-6 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent p-0 text-text-secondary transition-colors hover:bg-white/5 hover:text-text-primary"
            >
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                <path d="M2 2 12 12M12 2 2 12" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </div>

        <p className="m-0 text-[13px] leading-snug text-text-secondary">
          האתר מעלה נתונים שזהים לכמה קבצים שבחרת, והחלטת עליהם באופן שונה. לא ניתן לדעת לאיזה מהם שייכת ההעלאה.
        </p>

        <ul className="m-0 flex list-none flex-col gap-1 p-0" data-testid="tg-conflict-files">
          {files.map((f, i) => (
            <li key={i} className="flex items-center justify-between gap-2 text-xs">
              <FileName name={sanitizeDisplayName(f.name)} className="font-payload text-text-primary" />
              <span className={f.blocked ? 'shrink-0 text-crimson-ink' : 'shrink-0 text-text-secondary'}>
                {f.blocked ? 'נחסם' : 'אושר'}
              </span>
            </li>
          ))}
        </ul>

        <div className="mt-0.5 flex items-center gap-2.5">
          <button
            type="button"
            data-testid="tg-conflict-block-btn"
            onClick={onBlock}
            className="h-9 flex-1 cursor-pointer rounded-lg border-0 bg-crimson font-ui text-[13px] font-semibold text-white transition-[filter] hover:brightness-[1.15]"
          >
            חסום העלאה
          </button>
          <button
            type="button"
            data-testid="tg-conflict-allow-btn"
            onClick={onAllow}
            className="h-9 shrink-0 cursor-pointer whitespace-nowrap rounded-lg border-0 bg-transparent px-3.5 font-ui text-[13px] font-medium text-text-secondary transition-colors hover:bg-white/5 hover:text-text-primary"
          >
            אפשר בכל זאת
          </button>
        </div>
      </aside>
    </div>
  );
}
