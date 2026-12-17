// Alert & Reveal overlay card, the red level: the core product value.
//
// Renders inside a Shadow DOM root injected by the bridge. Receives the full
// Report from the engine and shows:
//   • the first instruction verbatim, how it is hidden and where
//   • every further finding on request: the other instructions, then hidden text of unknown intent (yellow)
//   • Block upload / Allow anyway buttons, with an auto-BLOCK countdown
//
// The countdown runs only while the page is in view: no file is blocked before its card could be seen. It stops for good when the user opens further findings: nobody should race a clock to read them. The
// upload is still blocked after five minutes without a choice (overlay/cardQueue.ts).
//
// SECURITY: `extracted_text` is attacker-controlled. React escapes all text
// nodes automatically. NEVER pass it to dangerouslySetInnerHTML or eval.
import { useMemo, useState } from 'react';
import type { Report } from '../engine/schema';
import { CardShell, FOCUS_RING } from './CardShell';
import { FindingsList, HiddenText } from './FindingsList';
import { HiddenSection } from './HiddenSection';
import { findingsOf } from './findings';
import { useCountdown } from './useCountdown';
import { LAYER_DESCRIPTIONS, PARTIAL_NOTE, WAITING_NOTE, YELLOW_IN_RED, formatPlaces, moreFindings } from './localize';

// Auto-block countdown in seconds (safety net if user ignores the overlay).
const AUTO_BLOCK_SECONDS = 30;

interface Props {
  report: Report;
  /** Resolved theme — toggles the `light` token overrides on this root (Phase 6). */
  theme?: 'light' | 'dark';
  /** The scanned body had no filename (an upload request, not a picked file):
   *  show "בקשת העלאה ללא שם" instead of a synthetic name like upload.bin. */
  unnamed?: boolean;
  onBlock: () => void;
  onAllow: () => void;
}

export function OverlayCard({ report, theme = 'dark', unnamed = false, onBlock, onAllow }: Props) {
  const [reading, setReading] = useState(false);
  const [more, setMore] = useState(false);
  const findings = useMemo(() => findingsOf(report), [report]);

  const countdown = useCountdown(AUTO_BLOCK_SECONDS, reading, onBlock);

  const [first, ...others] = findings.red;
  if (!first) return null;

  const fileType = report.file.type;
  const where = formatPlaces(first.places, fileType);

  return (
    <CardShell
      title="זוהתה מלכודת אקדמית"
      level="red"
      theme={theme}
      path={report.file.path}
      unnamed={unnamed}
      closeLabel="סגור וחסום"
      onClose={onBlock}
      corner={
        !reading && (
          <span
            role="timer"
            data-testid="tg-countdown"
            aria-label={`חסימה אוטומטית בעוד ${countdown} שניות`}
            className="text-[11px] tabular-nums text-text-secondary"
          >
            {countdown}
          </span>
        )
      }
      footer={
        <>
          <div className="flex items-center gap-2.5">
            {/* PRIMARY: Block upload */}
            <button
              type="button"
              data-testid="tg-block-btn"
              onClick={onBlock}
              className={`h-9 flex-1 cursor-pointer rounded-lg border-0 bg-crimson font-ui text-[13px] font-semibold text-white transition-[filter] hover:brightness-[1.15] focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-white`}
            >
              חסום העלאה
            </button>

            {/* SECONDARY: Allow anyway — quieter ghost so Block clearly leads */}
            <button
              type="button"
              data-testid="tg-allow-btn"
              onClick={onAllow}
              className={`h-9 shrink-0 cursor-pointer whitespace-nowrap rounded-lg border-0 bg-transparent px-3.5 font-ui text-[13px] font-medium text-text-secondary transition-colors hover:bg-white/5 hover:text-text-primary ${FOCUS_RING}`}
            >
              אפשר בכל זאת
            </button>
          </div>
          {reading && <p data-testid="tg-waiting" className="m-0 text-xs leading-snug text-text-secondary">{WAITING_NOTE}</p>}
        </>
      }
    >
      {/* ── META: how it is hidden · where ─────────────────────────── */}
      <div className="flex flex-col gap-0.5">
        <p className="m-0 text-[13px] leading-snug text-text-secondary">
          {first.layers.map((l) => LAYER_DESCRIPTIONS[l] ?? l).join(' · ')}
        </p>
        {where && <p data-testid="tg-location" className="m-0 text-xs text-text-secondary">נמצא ב: {where}</p>}
      </div>

      {/* ── PAYLOAD BLOCK (Alert & Reveal core value — the hero) ───── */}
      <div className="flex flex-col gap-1.5">
        <div className="text-start text-[11px] font-medium uppercase tracking-[0.06em] text-text-secondary">
          הוראה מוסתרת
        </div>
        <HiddenText text={first.text} level="red" testId="tg-payload" />
      </div>

      {others.length > 0 &&
        (more ? (
          <FindingsList findings={others} level="red" fileType={fileType} />
        ) : (
          <button
            type="button"
            data-testid="tg-more-red"
            onClick={() => { setMore(true); setReading(true); }}
            className={`h-9 w-full shrink-0 cursor-pointer rounded-lg border border-border bg-bg px-3 text-start font-ui text-[13px] font-medium text-text-primary transition-colors hover:border-text-secondary ${FOCUS_RING}`}
          >
            {moreFindings(others.length)}
          </button>
        ))}

      {findings.yellow.length > 0 && (
        <section className="flex flex-col gap-1.5 border-t border-border pt-3">
          <h3 className="m-0 text-[13px] font-semibold leading-snug">{YELLOW_IN_RED}</h3>
          <HiddenSection findings={findings} fileType={fileType} onReveal={() => setReading(true)} />
        </section>
      )}

      {report.partial === true && <p data-testid="tg-partial" className="m-0 text-xs leading-snug text-text-secondary">{PARTIAL_NOTE}</p>}

      {/* ── MANUAL REMOVAL GUIDANCE ───────────────────────────────── */}
      <p className="m-0 text-xs leading-snug text-text-secondary">
        הסר ידנית את ההוראה הנ"ל מהקובץ לפני העלאה חוזרת.
      </p>
    </CardShell>
  );
}
