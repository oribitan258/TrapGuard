// The findings of one card: place, reason and the whole hidden text of each, a few at a time.
//
// SECURITY: the text is attacker-controlled. React renders it as a text node; NEVER pass it to
// dangerouslySetInnerHTML. `dir="auto"` + isolate keep Hebrew, English and mixed text readable and contained.
import { useState } from 'react';
import type { Finding } from './findings';
import { FOCUS_RING } from './CardShell';
import { LAYER_DESCRIPTIONS, MORE_TEXT, formatPlaces, moreFindings, morePassages } from './localize';

/** Findings drawn at once; a button brings the next ones. */
const STEP = 5;
/** Characters of one text drawn at once: a megabyte of hidden text must not freeze the page. */
const TEXT_STEP = 20_000;

const LINK = `cursor-pointer self-start rounded border-0 bg-transparent p-0 text-start font-ui text-xs font-medium text-text-primary underline underline-offset-2 ${FOCUS_RING}`;

/** Where to cut `text` near `at` without splitting a character in two. */
function cutAt(text: string, at: number): number {
  const code = text.charCodeAt(at - 1);
  return code >= 0xd800 && code <= 0xdbff ? at + 1 : at;
}

export function HiddenText({ text, level, testId = 'tg-finding-text' }: { text: string; level: 'red' | 'yellow'; testId?: string }) {
  const [limit, setLimit] = useState(TEXT_STEP);
  const cut = text.length > limit;
  return (
    <>
      {/* The bar belongs to the frame, whose direction is the card's: it stays on the same side for Hebrew and English text. */}
      <div className={`shrink-0 overflow-hidden rounded-lg border-s-[3px] bg-bg ${level === 'red' ? 'border-crimson' : 'border-amber'}`}>
        <div
          dir="auto"
          tabIndex={0}
          data-testid={testId}
          className={`max-h-[120px] overflow-y-auto [scrollbar-width:thin] whitespace-pre-wrap px-3 py-2.5 font-payload text-[13px] leading-[1.65] text-text-primary [font-variant-ligatures:none] [overflow-wrap:anywhere] [unicode-bidi:isolate] ${FOCUS_RING}`}
        >
          {cut ? text.slice(0, cutAt(text, limit)) : text}
        </div>
      </div>
      {cut && (
        <button type="button" onClick={() => setLimit((n) => n + TEXT_STEP)} className={LINK}>
          {MORE_TEXT}
        </button>
      )}
    </>
  );
}

/** "עמוד 2 · צבע הטקסט כמעט זהה לרקע" */
export function whereAndWhy(where: string, layers: Finding['layers']): string {
  return [where, ...layers.map((l) => LAYER_DESCRIPTIONS[l] ?? l)].filter((s) => s !== '').join(' · ');
}

function Item({ finding, level, fileType }: { finding: Finding; level: 'red' | 'yellow'; fileType: string }) {
  const [shown, setShown] = useState(0);
  const left = finding.variants.length - shown;
  return (
    <li className="flex flex-col gap-1.5" data-testid="tg-finding" data-level={level}>
      <p className="m-0 text-xs leading-snug text-text-secondary">{whereAndWhy(formatPlaces(finding.places, fileType), finding.layers)}</p>
      <HiddenText text={finding.text} level={level} />
      {finding.variants.slice(0, shown).map((v, i) => (
        <div key={i} className="flex flex-col gap-1.5">
          <p className="m-0 text-xs leading-snug text-text-secondary">{formatPlaces(v.places, fileType)}</p>
          <HiddenText text={v.text} level={level} />
        </div>
      ))}
      {left > 0 && (
        <button type="button" data-testid="tg-more-variants" onClick={() => setShown((n) => n + STEP)} className={LINK}>
          {morePassages(Math.min(STEP, left))}
        </button>
      )}
    </li>
  );
}

export function FindingsList({ findings, level, fileType, id }: { findings: readonly Finding[]; level: 'red' | 'yellow'; fileType: string; id?: string }) {
  const [shown, setShown] = useState(STEP);
  const left = findings.length - shown;
  return (
    <div id={id} className="flex flex-col gap-3">
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {findings.slice(0, shown).map((f, i) => (
          <Item key={i} finding={f} level={level} fileType={fileType} />
        ))}
      </ul>
      {left > 0 && (
        <button type="button" data-testid="tg-more" onClick={() => setShown((n) => n + STEP)} className={LINK}>
          {level === 'red' ? moreFindings(Math.min(STEP, left)) : morePassages(Math.min(STEP, left))}
        </button>
      )}
    </div>
  );
}
