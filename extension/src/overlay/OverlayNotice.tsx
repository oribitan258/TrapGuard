// Passive "scan not completed" notice (D1).
//
// Shown for EVERY scan failure (CORRUPT / ENCRYPTED / OVERSIZED / INTERNAL /
// TIMEOUT / IO). It never holds the upload and offers no decision: the gate has
// already released the request (fail-open doctrine), and this only tells the
// user, honestly, that the file was NOT checked. It replaces the old 20-second
// allow/block hold card, which blamed valid files ("הקובץ פגום") and held
// uploads whose bytes were only a fragment of the file.
//
// TIMEOUT is the one exception to title · reason + body: it shows a single
// sentence (NOTICE_TIMEOUT, passed as `message`) and nothing else but the name.
//
// One notice per upload: the bridge dedupes by source file, or by a time window
// for bodies with no linked file. It dismisses itself; ✕ only closes it.
//
// Notices stand one under the other (NoticeStack): a failed scan never covers the message about a blocked upload.
//
// STYLING: Tailwind v4 logical-property classes only (no inline `style`). RTL.
import { useEffect, type ReactNode } from 'react';
import { FileName } from '../ui/FileName';
import { NOTICE_TITLE, NOTICE_PARTS, NOTICE_BODY, sanitizeDisplayName } from './localize';

/** How long the notice stays up on its own. */
const AUTO_DISMISS_MS = 10_000;

interface Props {
  /** The user's real filename, or null when the body has no linked file. */
  filename: string | null;
  /** Evidence-backed reason (NOTICE_REASONS), or null. */
  reason: string | null;
  /** Evidence the site uploads in parts. */
  partial: boolean;
  /** A complete one-sentence notice (TIMEOUT): replaces title, reason, parts and body. */
  message?: string | null;
  /** Resolved theme — toggles the `light` token overrides on this root. */
  theme?: 'light' | 'dark';
  /** Stay until closed: an upload was blocked and the user may be away. */
  stays?: boolean;
  /** One button under a one-sentence message (the consent notice: "להסכמה"). Not a decision about the upload. */
  action?: { label: string; onClick: () => void };
  onDismiss: () => void;
}

export function OverlayNotice({ filename, reason, partial, message = null, theme = 'dark', stays = false, action, onDismiss }: Props) {
  useEffect(() => {
    if (stays) return;
    const id = window.setTimeout(onDismiss, AUTO_DISMISS_MS);
    return () => window.clearTimeout(id);
  }, [onDismiss, stays]);

  // Display-sanitized (bidi-spoof-safe) — see sanitizeDisplayName in localize.ts.
  const shown = filename === null ? null : sanitizeDisplayName(filename.split(/[\\/]/).pop() ?? filename);

  return (
    <div dir="rtl" lang="he" className={`tg-theme-anim pointer-events-none flex justify-center font-ui${theme === 'light' ? ' light' : ''}`}>
      <aside
        role="status"
        aria-live="polite"
        aria-label={message ?? NOTICE_TITLE}
        data-testid="tg-overlay-notice"
        className="pointer-events-auto flex w-90 max-w-full flex-col gap-2 overflow-hidden rounded-2xl border border-border bg-surface p-3.5 text-text-primary shadow-[0_8px_32px_rgba(0,0,0,0.55)] animate-tg-slide-in"
      >
        {/* ── HEADER: title + filename · close ──────────────────────── */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex items-center gap-2">
              {/* Warning triangle — amber (a notice, not a threat). */}
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="shrink-0 text-amber-ink">
                <path d="M8 1.6 15 14H1L8 1.6Z" fill="currentColor" opacity="0.9" />
                <path d="M8 6v3.5M8 11.4v.1" stroke="#1C1C1E" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
              {message !== null ? (
                <h2 data-testid="tg-notice-message" className="m-0 text-sm font-semibold leading-tight">
                  {message}
                </h2>
              ) : (
                <h2 className="m-0 text-sm font-semibold leading-tight">
                  {NOTICE_TITLE}
                  {reason && <span data-testid="tg-notice-reason"> · {reason}</span>}
                </h2>
              )}
            </div>
            {shown && (
              <FileName name={shown} testId="tg-notice-filename" className="max-w-[280px] font-payload text-xs text-text-secondary" />
            )}
          </div>

          {/* close only — not a decision (the upload is already released) */}
          <button
            type="button"
            onClick={onDismiss}
            aria-label="סגור"
            className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent p-0 text-text-secondary transition-colors hover:bg-white/5 hover:text-text-primary"
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M2 2 12 12M12 2 2 12" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        {message !== null && action !== undefined && (
          <button
            type="button"
            data-testid="tg-notice-action"
            onClick={action.onClick}
            className="w-fit cursor-pointer rounded-lg border border-border bg-transparent px-3 py-1.5 text-xs font-medium text-text-primary transition-colors hover:bg-white/5"
          >
            {action.label}
          </button>
        )}

        {/* ── BODY (none when the one-sentence message says it all) ─── */}
        {message === null && (
          <div className="flex flex-col gap-1">
            {partial && (
              <p data-testid="tg-notice-parts" className="m-0 text-[13px] leading-snug text-text-secondary">
                {NOTICE_PARTS}
              </p>
            )}
            <p className="m-0 text-xs leading-snug text-text-secondary opacity-75">{NOTICE_BODY}</p>
          </div>
        )}
      </aside>
    </div>
  );
}

/** Where the notices of this page stand. */
export function NoticeStack({ children }: { children: ReactNode }) {
  return (
    <div className="pointer-events-none fixed inset-x-0 top-6 z-[2147483647] flex flex-col gap-2 px-4">{children}</div>
  );
}
