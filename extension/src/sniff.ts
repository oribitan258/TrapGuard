// Content-type sniffing + upload-eligibility for binary payloads.
//
// Two jobs:
//  1. `sniffFileType` / `sniffUploadName` — classify NAMELESS bytes (the alt
//     egress sinks: WebSocket / WebRTC / sendBeacon, and presigned raw-blob
//     PUTs) so `scan()` routes them down the right detection path instead of
//     guessing from a filename it does not have.
//  2. `isScannableUpload` — the gate's cheap early-out so images/video/audio
//     never reach the engine at all (no worker traffic, no scan-history row).
//
// Conservative by design: only unambiguous magic numbers are classified, and a
// name is rejected ONLY when its extension positively identifies a
// non-document. Everything else — including a file with no extension at all —
// still goes to the engine. The engine routes an UNRECOGNISED extension by
// content, so an extension-less document is never skipped. (A file that declares
// .txt/.md keeps the text path even if its bytes are a PDF — see scan.ts for why
// that scope is deliberate.)

import type { FileType } from './engine/schema';

/** Binary sink payloads smaller than this are treated as control/ping frames,
 *  not file uploads, and are NOT scanned (avoids breaking small messaging). */
export const FILE_SINK_MIN_BYTES = 512;

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46]; // "%PDF"
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04]; // "PK\x03\x04" (OOXML container)

function startsWith(bytes: Uint8Array, sig: readonly number[]): boolean {
  if (bytes.length < sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (bytes[i] !== sig[i]) return false;
  return true;
}

/**
 * Does the byte prefix POSITIVELY identify a scannable document (PDF or OOXML
 * zip)? Used to gate the fetch/XHR generic-binary scan path so only documents are
 * scanned — image/video/RPC payloads (no PDF/zip magic) are skipped, keeping the
 * hot path cheap and false-positive-free. (The low-traffic alt-sinks still scan
 * everything ≥ FILE_SINK_MIN_BYTES, falling back to the text path.)
 */
export function isDocumentBytes(bytes: Uint8Array): boolean {
  return startsWith(bytes, PDF_MAGIC) || startsWith(bytes, ZIP_MAGIC);
}

/** Naive forward search for an ASCII substring in the bytes (bounded scan). */
function containsAscii(bytes: Uint8Array, ascii: string): boolean {
  const needle = ascii.split('').map((c) => c.charCodeAt(0));
  const limit = bytes.length - needle.length;
  for (let i = 0; i <= limit; i++) {
    let hit = true;
    for (let j = 0; j < needle.length; j++) {
      if (bytes[i + j] !== needle[j]) { hit = false; break; }
    }
    if (hit) return true;
  }
  return false;
}

/**
 * Classify bytes as a document type by magic number, or null when they are not a
 * recognisable document container. OOXML (a ZIP) is disambiguated by peeking for
 * a `ppt/` or `word/` member path; an unclassifiable ZIP yields null.
 *
 * This is the CONTENT half of `scan()`'s routing: it is what lets an
 * extension-less PDF/DOCX/PPTX still be detected, and what keeps an image out of
 * the text path. `bytes` may be a bounded prefix of the file — magic numbers sit
 * at offset 0 and OOXML member names appear in the first local file headers.
 */
export function sniffFileType(bytes: Uint8Array): FileType | null {
  if (startsWith(bytes, PDF_MAGIC)) return 'pdf';
  if (startsWith(bytes, ZIP_MAGIC)) {
    if (containsAscii(bytes, 'ppt/')) return 'pptx';
    if (containsAscii(bytes, 'word/')) return 'docx';
  }
  return null;
}

/**
 * Return a synthetic upload filename whose extension routes the bytes to the
 * correct `scan()` engine path. Unrecognised bytes get a NEUTRAL `.bin` name:
 * naming them `.txt` used to send image/video bytes down the text path, where
 * random 3-byte sequences decode to zero-width codepoints and produced a false
 * `infected` verdict. `.bin` has no extension mapping, so `scan()` routes it by
 * content and the binary guard rejects it as `unscannable`.
 */
export function sniffUploadName(bytes: Uint8Array): string {
  const type = sniffFileType(bytes);
  return type === null ? 'upload.bin' : `upload.${type}`;
}

// Extensions that POSITIVELY identify a non-document upload. A student's photo,
// screenshot, screen recording or voice note is not an assignment file and has
// no honeypot surface — scanning it wastes a worker round-trip and, before the
// engine's binary guard, produced the zero-width false positive that made almost
// every image upload alarm. Deliberately a DENYLIST, not an allowlist: an
// unknown or absent extension must still reach the engine, which routes by
// content, so document detection can never be weakened by this filter.
const NON_DOCUMENT_EXT =
  /\.(png|jpe?g|gif|webp|avif|heic|heif|bmp|tiff?|svg|ico|psd|mp4|m4v|mov|avi|mkv|webm|wmv|flv|mp3|wav|m4a|aac|ogg|oga|opus|flac|zip|rar|7z|gz|bz2|xz|tar|tgz|exe|dll|dmg|iso|msi|apk|woff2?|ttf|otf|eot)$/i;

/** Should the gate hand this filename to the engine at all? */
export function isScannableUpload(name: string): boolean {
  return !NON_DOCUMENT_EXT.test(name);
}
