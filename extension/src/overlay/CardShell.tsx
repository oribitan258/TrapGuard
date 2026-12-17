// The frame that the red and the yellow card share: brand, title, filename, close button, a middle part that scrolls
// and a footer that never does. The card is never larger than the window, so the buttons stay in reach on a small
// screen or with the browser zoomed in.
//
// KEYBOARD: the card takes the focus when it opens (the frame, not a button, so a stray Enter or Space chooses
// nothing) and gives it back when it closes, unless the user has gone on to another control meanwhile. It is not modal: Tab can leave it, and no key is a hidden choice.
//
// STYLING: Tailwind v4 logical-property classes only (no inline `style`); resolved inside the shadow root. RTL.
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { ShieldLogo } from '../ui/Brand';
import { FileName } from '../ui/FileName';
import { HISTORY_UNNAMED, sanitizeDisplayName } from './localize';

/** A visible focus ring for the controls of the cards, drawn inside them: the card and its list clip what is outside. */
export const FOCUS_RING = 'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue';

interface Props {
  title: string;
  level: 'red' | 'yellow';
  theme: 'light' | 'dark';
  /** Path or name of the file; sanitized here (bidi-spoof-safe). */
  path: string;
  /** The body had no filename: say so instead of showing a synthetic name. */
  unnamed: boolean;
  closeLabel: string;
  onClose: () => void;
  /** Next to the close button (the countdown). */
  corner?: ReactNode;
  children: ReactNode;
  footer: ReactNode;
}

/** The yellow level's mark: an eye with a slash (text that is there but not seen). Decorative. */
function HiddenTextIcon() {
  return (
    <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center rounded-full bg-amber-soft text-amber-ink">
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
        <path d="M1.5 8S3.8 3.5 8 3.5 14.5 8 14.5 8 12.2 12.5 8 12.5 1.5 8 1.5 8Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        <circle cx="8" cy="8" r="1.9" stroke="currentColor" strokeWidth="1.4" />
        <path d="M2.5 13.5 13.5 2.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    </span>
  );
}

export function CardShell({ title, level, theme, path, unnamed, closeLabel, onClose, corner, children, footer }: Props) {
  const card = useRef<HTMLElement>(null);
  const titleId = useId();
  const bodyId = useId();

  useEffect(() => {
    const before = document.activeElement;
    card.current?.focus({ preventScroll: true });
    return () => {
      const now = document.activeElement;
      if (now !== null && now !== document.body) return; // the user is elsewhere by now: never pull them back
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  const filename = sanitizeDisplayName(path.split(/[\\/]/).pop() ?? path);

  return (
    <div dir="rtl" lang="he" className={`tg-theme-anim pointer-events-none fixed inset-x-0 bottom-6 z-[2147483647] flex justify-center px-4 font-ui [@media(max-height:420px)]:bottom-2 ${theme === 'light' ? 'light [color-scheme:light]' : '[color-scheme:dark]'}`}>
      <aside
        ref={card}
        tabIndex={-1}
        role="alertdialog"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        data-testid="tg-overlay"
        data-level={level}
        className="pointer-events-auto relative flex max-h-[calc(100vh-3rem)] w-90 max-w-full flex-col gap-3 overflow-hidden rounded-2xl border border-border bg-surface p-3.5 text-text-primary shadow-[0_8px_32px_rgba(0,0,0,0.55)] outline-none [scrollbar-width:thin] animate-tg-slide-in [@media(max-height:420px)]:max-h-[calc(100vh-1rem)] [@media(max-height:420px)]:overflow-y-auto"
      >
        {level === 'yellow' && <div aria-hidden="true" data-testid="tg-level-bar" className="absolute inset-x-0 top-0 h-[3px] bg-amber" />}
        <div className="flex shrink-0 items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <ShieldLogo size={22} />
              <h2 id={titleId} className="m-0 text-sm font-semibold leading-tight">{title}</h2>
              {level === 'yellow' && <HiddenTextIcon />}
            </div>
            {unnamed ? (
              <span data-testid="tg-filename" className="text-start text-xs text-text-secondary">
                {HISTORY_UNNAMED}
              </span>
            ) : (
              <FileName name={filename} testId="tg-filename" className="max-w-full self-start font-payload text-xs text-text-secondary" />
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {corner}
            <button
              type="button"
              onClick={onClose}
              aria-label={closeLabel}
              title={closeLabel}
              className={`flex size-6 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent p-0 text-text-secondary transition-colors hover:bg-white/5 hover:text-text-primary ${FOCUS_RING}`}
            >
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                <path d="M2 2 12 12M12 2 2 12" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </div>

        <div id={bodyId} data-testid="tg-card-body" className="flex min-h-0 flex-col gap-3 overflow-y-auto [scrollbar-width:thin] [@media(max-height:420px)]:shrink-0 [@media(max-height:420px)]:overflow-visible">
          {children}
        </div>

        <div className="flex shrink-0 flex-col gap-2">{footer}</div>
      </aside>
    </div>
  );
}
