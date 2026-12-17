// The yellow findings: what was found and where, and the text itself only after an explicit click.
import { useId, useState } from 'react';
import type { Findings } from './findings';
import { placesOf } from './findings';
import { FOCUS_RING } from './CardShell';
import { FindingsList } from './FindingsList';
import { CONCEAL, REVEAL, cutNote, formatPlaces, passagesFound } from './localize';

interface Props {
  findings: Findings;
  fileType: string;
  /** The user opened the list (the red card stops its countdown). */
  onReveal?: () => void;
}

export function HiddenSection({ findings, fileType, onReveal }: Props) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const { yellow, yellowTotal } = findings;
  // Word and text files name long places: they are summed up only when there is one finding.
  const short = fileType === 'pdf' || fileType === 'pptx' || yellow.length === 1;
  const places = short ? formatPlaces(placesOf(yellow), fileType) : '';

  return (
    <div className="flex flex-col gap-2.5">
      <p data-testid="tg-hidden-summary" className="m-0 text-xs leading-snug text-text-secondary">
        {yellowTotal !== null ? cutNote(yellowTotal, yellow.length) : [passagesFound(yellow.length), places].filter((s) => s !== '').join(' · ')}
      </p>
      <button
        type="button"
        data-testid="tg-reveal-btn"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => {
          if (!open) onReveal?.();
          setOpen(!open);
        }}
        className={`flex h-9 w-full shrink-0 cursor-pointer items-center justify-between rounded-lg border border-amber-line bg-amber-soft px-3 font-ui text-[13px] font-medium text-text-primary transition-colors hover:border-amber ${FOCUS_RING}`}
      >
        {open ? CONCEAL : REVEAL}
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true" className={`shrink-0 text-amber-ink transition-transform ${open ? 'rotate-180' : ''}`}>
          <path d="M3.5 5.5 7 9l3.5-3.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && <FindingsList id={listId} findings={yellow} level="yellow" fileType={fileType} />}
    </div>
  );
}
