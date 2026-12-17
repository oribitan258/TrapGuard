// Findings handed to the bridge while the scan is still running (Session 29).
//
// The engine answers once, at the end. A page that blocks the Worker, a crash or a lost background port would take
// every finding made before it down with it, and the file would be released as "not checked" (D1). So each finding is
// also sent the moment it is made. The bridge uses them ONLY when the scan ends without a report.
import { withHidden } from './review';
import type { FileInfo, FileType, HiddenItem, Report, ThreatItem } from './schema';

export interface Found {
  threats: ThreatItem[];
  hidden: HiddenItem[];
  /** The format seen in the bytes, when the file name does not tell it: a place is worded by it. */
  fileType?: FileType;
}

export type OnFound = (found: Found) => void;

/** What one scan may send ahead, red and yellow apart, so that hidden text can never crowd out a trap: a hostile file must not flood the page with messages. The full report has no such cap. */
export const MAX_SENT_ITEMS = 2_000;
export const MAX_SENT_CHARS = 1_000_000;

/** Wrap `send` so that it stays within the caps and never breaks a scan. The first finding always goes. */
export function cappedSender(send: OnFound): OnFound {
  const budget = () => {
    let items = 0;
    let chars = 0;
    return (item: { extracted_text: string }): boolean => {
      const size = item.extracted_text.length;
      if (items > 0 && (items >= MAX_SENT_ITEMS || chars + size > MAX_SENT_CHARS)) return false;
      items++;
      chars += size;
      return true;
    };
  };
  const red = budget();
  const yellow = budget();
  return ({ threats, hidden, ...rest }) => {
    const found: Found = { ...rest, threats: threats.filter(red), hidden: hidden.filter(yellow) };
    if (found.threats.length + found.hidden.length === 0) return;
    try {
      send(found);
    } catch {
      // the receiver is gone: the scan goes on
    }
  };
}

/** What one scan has sent so far. */
export class FoundSoFar {
  private readonly threats: ThreatItem[] = [];
  private readonly hidden: HiddenItem[] = [];
  private fileType: FileType | undefined;

  add(found: Found): void {
    this.threats.push(...found.threats);
    this.hidden.push(...found.hidden);
    this.fileType = found.fileType ?? this.fileType;
  }

  /** The report of a scan that never finished, or null when nothing was found (then D1 applies). */
  report(file: FileInfo): Report | null {
    const { threats, hidden } = this;
    const red: Report = { ok: true, file: { ...file, type: this.fileType ?? file.type }, verdict: threats.length > 0 ? 'infected' : 'clean', threats, sanitized: false, error: null, partial: true };
    let full = red;
    try {
      full = withHidden(red, hidden);
    } catch {
      // the red findings stand by themselves
    }
    return full.verdict === 'clean' ? null : full;
  }
}
