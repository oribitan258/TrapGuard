// The engine's file-size limit — ONE definition, shared by the engine (`scan()`)
// and the bridge (which must refuse an oversized file BEFORE it reads the bytes
// into memory for the background-engine fallback). Kept in its own tiny module
// so the bridge can import it without pulling pdf.js / JSZip into its bundle.
//
// Above the limit we refuse to allocate the ArrayBuffer (pdf.js / JSZip would
// buffer the whole file) and return a structured OVERSIZED error — the gate
// fails open, so the upload is allowed unscanned (D1: one passive notice) rather
// than risking an OOM crash. 50 MB comfortably covers real assignment files
// (the largest honeypot fixtures are a few MB) while bounding memory.
import type { FileInfo, FileType, Report } from './schema';

/** Largest file the engine reads. A file of EXACTLY this size is scanned. */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;

// Hebrew, user-facing (CLAUDE.md language mandate). Internal enum stays English.
const ERR_OVERSIZED = 'הקובץ גדול מדי לסריקה (מעל 50 מ"ב)';

/** The boundary condition, in one place: strictly greater than the limit. */
export function exceedsScanLimit(size: number): boolean {
  return size > MAX_FILE_BYTES;
}

/**
 * Map a filename to its detection path, or null when the extension says nothing.
 * NOTE: null is NOT "treat as text" — an unknown extension is routed by CONTENT
 * in scan().
 */
export function fileTypeFromName(name: string): FileType | null {
  const lower = name.toLowerCase();
  if (lower.endsWith('.md')) return 'md';
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.pptx')) return 'pptx';
  if (lower.endsWith('.txt')) return 'txt';
  return null;
}

/** The file metadata every Report starts from (no bytes read). */
export function baseFileInfo(name: string, size: number): FileInfo {
  return {
    path: name,
    // FileType is a closed 5-value enum shared with the Python schema; an
    // unknown extension reports 'txt' unless the content sniff upgrades it.
    // The VERDICT, not this field, decides what the user sees.
    type: fileTypeFromName(name) ?? 'txt',
    size_bytes: size,
    pages: null,
  };
}

/** The OVERSIZED report — identical whichever realm produces it. */
export function oversizedReport(fileInfo: FileInfo): Report {
  return {
    ok: false,
    file: fileInfo,
    verdict: 'error',
    threats: [],
    sanitized: false,
    error: { code: 'OVERSIZED', message: ERR_OVERSIZED },
  };
}
