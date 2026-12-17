// The yellow card: hidden text was found and its intent is unknown. Calm, no countdown, two equal choices.
// Closing it blocks, like the red card; the time without a choice is kept by overlay/cardQueue.ts.
import type { Report } from '../engine/schema';
import { CardShell, FOCUS_RING } from './CardShell';
import { HiddenSection } from './HiddenSection';
import { findingsOf } from './findings';
import { PARTIAL_NOTE, WAITING_NOTE, YELLOW_BODY, YELLOW_CANCEL, YELLOW_CLOSE, YELLOW_CONTINUE, YELLOW_TITLE } from './localize';

interface Props {
  report: Report;
  theme?: 'light' | 'dark';
  unnamed?: boolean;
  onBlock: () => void;
  onAllow: () => void;
}

const CHOICE = `h-9 min-w-0 flex-1 cursor-pointer rounded-lg border border-border bg-transparent px-2 font-ui text-[13px] font-semibold text-text-primary transition-colors hover:border-text-secondary hover:bg-white/5 ${FOCUS_RING}`;

export function ReviewCard({ report, theme = 'dark', unnamed = false, onBlock, onAllow }: Props) {
  return (
    <CardShell
      title={YELLOW_TITLE}
      level="yellow"
      theme={theme}
      path={report.file.path}
      unnamed={unnamed}
      closeLabel={YELLOW_CLOSE}
      onClose={onBlock}
      footer={
        <>
          <div className="flex items-center gap-2.5">
            <button type="button" data-testid="tg-block-btn" onClick={onBlock} className={CHOICE}>
              {YELLOW_CANCEL}
            </button>
            <button type="button" data-testid="tg-allow-btn" onClick={onAllow} className={CHOICE}>
              {YELLOW_CONTINUE}
            </button>
          </div>
          <p data-testid="tg-waiting" className="m-0 text-xs leading-snug text-text-secondary">{WAITING_NOTE}</p>
        </>
      }
    >
      <p className="m-0 text-[13px] leading-snug text-text-secondary">{YELLOW_BODY}</p>
      {report.partial === true && <p data-testid="tg-partial" className="m-0 text-xs leading-snug text-text-secondary">{PARTIAL_NOTE}</p>}
      <HiddenSection findings={findingsOf(report)} fileType={report.file.type} />
    </CardShell>
  );
}
