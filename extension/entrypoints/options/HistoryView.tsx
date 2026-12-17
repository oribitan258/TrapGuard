// Scan-history page (Phase 6). Reference design: designs/VeilGuardScanHistory.jsx.
// Metadata only, local-only (see src/history.ts). Filter chips (all/clean/hidden text/infected)
// + filename search + expandable verbatim-payload rows + "נקה היסטוריה" clear.
// A scanned upload body with no filename is labelled "בקשת העלאה ללא שם" and kept
// out of the file count; a failed scan reads "לא נבדק" with its reason.
import { useState } from 'react';
import { FOCUS_RING } from '../../src/overlay/CardShell';
import { useHistory, type HistoryEntry, type HistoryFinding } from '../../src/history';
import {
  HISTORY_HIDDEN_TEXT,
  HISTORY_TRAP,

  HISTORY_FINDINGS,
  HISTORY_TEXT_NOT_KEPT,
  PARTIAL_NOTE,
  cutNote,
  HISTORY_NOT_CHECKED,
  HISTORY_UNNAMED,
  HISTORY_ONE_FILE,
  HISTORY_ONE_UNNAMED,
  LAYER_DESCRIPTIONS,
  NOTICE_REASONS,
  formatLocation,
  sanitizeDisplayName,
} from '../../src/overlay/localize';
import { whereAndWhy } from '../../src/overlay/FindingsList';
import { FileName } from '../../src/ui/FileName';

type FilterKey = 'all' | 'clean' | 'review' | 'infected';

const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: 'all', label: 'הכול' },
  { key: 'clean', label: 'נקי' },
  { key: 'review', label: HISTORY_HIDDEN_TEXT },
  { key: 'infected', label: HISTORY_TRAP },
];

function VerdictBadge({ verdict }: { verdict: HistoryEntry['verdict'] }) {
  const map: Record<HistoryEntry['verdict'], { label: string; cls: string }> = {
    clean: { label: 'נקי', cls: 'border-emerald text-emerald-ink' },
    infected: { label: HISTORY_TRAP, cls: 'border-crimson text-crimson-ink' },
    review: { label: HISTORY_HIDDEN_TEXT, cls: 'border-amber text-text-primary' },
    unscannable: { label: 'לא נסרק', cls: 'border-amber text-amber-ink' },
    error: { label: HISTORY_NOT_CHECKED, cls: 'border-border text-text-secondary' },
  };
  const v = map[verdict];
  return (
    <span className={`inline-flex h-[22px] shrink-0 items-center rounded-full border-[1.5px] px-2.5 text-xs font-medium ${v.cls}`}>
      {v.label}
    </span>
  );
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const time = d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
  const date = d.toLocaleDateString('he-IL', { day: '2-digit', month: '2-digit' });
  return `${date} ${time}`;
}

/** Findings whose text is not stored: where each was and how it was hidden. */
function Described({ findings, total }: { findings: readonly HistoryFinding[]; total: number | undefined }) {
  return (
    <div data-testid="tg-history-findings" className="flex flex-col gap-1.5 text-xs leading-relaxed text-text-secondary">
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {findings.map((f, i) => (
          <li key={i}>{whereAndWhy(f.where, f.layers)}</li>
        ))}
      </ul>
      {total !== undefined && <p className="m-0">{cutNote(total, findings.length)}</p>}
      <p className="m-0">{HISTORY_TEXT_NOT_KEPT}</p>
    </div>
  );
}

function Row({ entry }: { entry: HistoryEntry }) {
  const [open, setOpen] = useState(false);
  const findings = Array.isArray(entry.findings) ? entry.findings : [];
  const infected = entry.verdict === 'infected' && entry.layer != null;
  const expandable = infected || findings.length > 0;
  const toggle = (): void => setOpen((o) => !o);
  const desc = entry.layer ? (LAYER_DESCRIPTIONS[entry.layer] ?? entry.layer) : '';
  const loc = entry.layer ? formatLocation(entry.location ?? {}, entry.fileType ?? '') : '';
  const reason =
    entry.verdict === 'error' && entry.errorCode ? (NOTICE_REASONS[entry.errorCode] ?? null) : null;

  return (
    <>
      <div
        className={`flex items-center gap-3 border-b border-border py-3.5 ${expandable ? `cursor-pointer ${FOCUS_RING}` : ''}`}
        {...(expandable && {
          role: 'button',
          tabIndex: 0,
          'aria-expanded': open,
          onClick: toggle,
          onKeyDown: (e: React.KeyboardEvent) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            toggle();
          },
        })}
      >
        {entry.unnamed ? (
          /* Upload-request icon (arrow up) — not one of the user's files */
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="shrink-0 text-text-secondary">
            <path d="M12 19V6M6.5 11.5 12 6l5.5 5.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : (
          /* File icon */
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="shrink-0 text-text-secondary">
            <path d="M6 2.5h8L19 7.5V20a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 20V4A1.5 1.5 0 0 1 6 2.5Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            <path d="M14 2.5V7.5H19" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
          </svg>
        )}
        {entry.unnamed ? (
          <span data-testid="tg-history-unnamed" className="min-w-0 flex-1 truncate text-sm font-medium text-text-secondary">
            {HISTORY_UNNAMED}
          </span>
        ) : (
          <FileName name={sanitizeDisplayName(entry.name)} className="flex-1 text-sm font-medium" />
        )}
        {reason && (
          <span data-testid="tg-history-reason" className="shrink-0 text-xs text-text-secondary">
            {reason}
          </span>
        )}
        <VerdictBadge verdict={entry.verdict} />
        <span dir="ltr" className="shrink-0 text-xs text-text-secondary [unicode-bidi:isolate]">
          {formatTime(entry.ts)}
        </span>
        {expandable && (
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true" className={`shrink-0 text-text-secondary transition-transform ${open ? 'rotate-180' : ''}`}>
            <path d="M3.5 5.5 7 9l3.5-3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </div>

      {infected && open && (
        <div className="mb-2 rounded-lg border-s-[3px] border-crimson bg-bg p-4">
          <div className="flex flex-wrap items-center gap-3">
            {desc && <span className="text-xs text-text-secondary">{desc}</span>}
            {loc && (
              <span className="text-xs text-text-secondary">
                נמצא ב: <span dir="ltr" className="[unicode-bidi:isolate]">{loc}</span>
              </span>
            )}
          </div>
          <div className="mt-3 border-t border-border pt-3">
            {findings.length > 0 ? (
              <>
                <div className="mb-1 text-xs font-medium">{HISTORY_FINDINGS}</div>
                <Described findings={findings} total={entry.findingsTotal} />
              </>
            ) : (
              <p className="m-0 text-xs text-text-secondary">{HISTORY_TEXT_NOT_KEPT}</p>
            )}
          </div>
          {entry.partial === true && <p className="m-0 mt-3 text-xs text-text-secondary">{PARTIAL_NOTE}</p>}
        </div>
      )}
      {!infected && expandable && open && (
        <div className="mb-2 rounded-lg border-s-[3px] border-amber bg-bg p-4">
          <Described findings={findings} total={entry.findingsTotal} />
          {entry.partial === true && <p className="m-0 mt-3 text-xs text-text-secondary">{PARTIAL_NOTE}</p>}
        </div>
      )}
    </>
  );
}

/** Header count. Hebrew singular has no digit: "קובץ אחד נסרק", "בקשת העלאה אחת ללא שם". */
export function HistoryCount({ fileCount, unnamedCount }: { fileCount: number; unnamedCount: number }) {
  return (
    <span data-testid="tg-history-count" className="text-xs text-text-secondary">
      {fileCount === 1 ? (
        HISTORY_ONE_FILE
      ) : (
        <>
          <span dir="ltr" className="[unicode-bidi:isolate]">{fileCount}</span> קבצים נסרקו
        </>
      )}
      {unnamedCount > 0 && ' · '}
      {unnamedCount === 1 && HISTORY_ONE_UNNAMED}
      {unnamedCount > 1 && (
        <>
          <span dir="ltr" className="[unicode-bidi:isolate]">{unnamedCount}</span> בקשות העלאה ללא שם
        </>
      )}
    </span>
  );
}

export function HistoryView() {
  const { entries, clear } = useHistory();
  const [filter, setFilter] = useState<FilterKey>('all');
  const [query, setQuery] = useState('');

  const visible = entries.filter((e) => {
    if (filter === 'clean' && e.verdict !== 'clean') return false;
    if (filter === 'review' && e.verdict !== 'review') return false;
    if (filter === 'infected' && e.verdict !== 'infected') return false;
    const shownName = e.unnamed ? HISTORY_UNNAMED : e.name;
    if (query.trim() && !shownName.toLowerCase().includes(query.trim().toLowerCase())) return false;
    return true;
  });
  // The count is of the USER's files; unnamed upload requests are counted apart.
  const unnamedCount = entries.filter((e) => e.unnamed === true).length;
  const fileCount = entries.length - unnamedCount;

  return (
    <section className="mb-6 rounded-xl border border-border bg-surface p-6">
      <div className="mb-4 flex items-baseline justify-between gap-3">
        <h2 className="text-sm font-semibold">היסטוריית סריקות</h2>
        <HistoryCount fileCount={fileCount} unnamedCount={unnamedCount} />
      </div>

      {/* Controls: filter chips + search */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setFilter(f.key)}
              className={`h-7 rounded-full border-[1.5px] px-3 text-xs font-medium transition-colors ${
                filter === f.key ? 'border-crimson text-crimson-ink' : 'border-border text-text-secondary'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="חפש לפי שם קובץ..."
          className="h-8 w-56 rounded-lg border border-border bg-bg px-3 text-xs text-text-primary outline-none focus:border-text-secondary"
        />
      </div>

      {/* List */}
      {visible.length === 0 ? (
        <p className="py-8 text-center text-sm text-text-secondary">
          {entries.length === 0 ? 'עדיין לא נסרקו קבצים.' : 'אין תוצאות התואמות לסינון.'}
        </p>
      ) : (
        <div>
          {visible.map((e) => (
            <Row key={e.id} entry={e} />
          ))}
        </div>
      )}

      {/* Clear */}
      {entries.length > 0 && (
        <div className="mt-5 flex justify-start border-t border-border pt-4">
          <button
            type="button"
            onClick={clear}
            className="rounded-lg border border-border px-4 py-2 text-xs font-medium text-text-secondary transition-colors hover:border-error hover:text-error-ink"
          >
            נקה היסטוריה
          </button>
        </div>
      )}
    </section>
  );
}
