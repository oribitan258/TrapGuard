// Binary-content guard for the TXT/MD scan path.
//
// WHY THIS EXISTS (v1.0.0 false-positive fix). `scan()` picks its detection path
// from the file EXTENSION, and anything unrecognised used to fall through to the
// TXT path. An image is therefore decoded as UTF-8 (`errors="replace"`) and fed
// to `zero_width` — then (before Session 23) the ONE layer with no AND gate, so a single
// codepoint is enough for an `infected` verdict. Compressed image bytes are
// effectively random and 17 of the detected codepoints are 3-byte UTF-8
// sequences (E2 80 8B..8F, E2 80 AA..AE, E2 81 A0, E2 81 A6..A9, E2 A0 80,
// EF BB BF), so a given offset starts one with probability ~17/2^24 — about two
// expected hits in a 2 MB photo. Measured on this repo's own assets, even the
// 17 KB `public/icon/128.png` trips it. Almost every image upload alarmed.
//
// A false positive is a product failure (CLAUDE.md), so the text path now
// refuses content that is not plausibly text and the engine returns
// `unscannable` (non-blocking, no overlay card) instead of `infected`.
//
// PARITY: mirrored 1:1 in legacy/engine/trapguard_engine/workers/txt_worker.py
// (`_is_binary_content`). No differential corpus fixture is binary, so the frozen
// golden is unchanged — which is the proof this weakens no document detection.
//
// KNOWN LIMITATION (pre-existing, not introduced here): a UTF-16-encoded .txt/.md
// is full of NUL bytes, so it is now reported `unscannable` instead of scanned.
// Neither engine ever SUPPORTED UTF-16 — both decode as UTF-8 with replacement,
// which turns a UTF-16 document into mojibake — so before this guard such a file
// was not detected either; it was scanned and could only produce accidental
// zero-width hits with an unreadable payload. `unscannable` is the honest answer
// for a file we cannot read. Real UTF-16 support (BOM-sniffed decoding) is a
// separate feature; see QA-BACKLOG.md.

/** Fraction of replacement/control codepoints above which content is binary. */
export const BINARY_RATIO_THRESHOLD = 0.05;

/**
 * C0 control codepoints that legitimately occur in text: the horizontal tab plus
 * every CPython `str.splitlines()` boundary below U+0020 (see text.ts). Anything
 * else under U+0020 — and U+007F — is a binary marker.
 */
const TEXT_CONTROL_CODEPOINTS: ReadonlySet<number> = new Set([
  0x09, // TAB
  0x0a, // LF
  0x0b, // VT
  0x0c, // FF
  0x0d, // CR
  0x1c, // FS
  0x1d, // GS
  0x1e, // RS
]);

/**
 * Is this content binary (image / video / archive / executable bytes) rather
 * than a text document? True on ANY of:
 *  - a NUL byte anywhere (universal binary marker — PNG/JPEG/MP4/ZIP/OLE all
 *    carry one within their first bytes),
 *  - more than BINARY_RATIO_THRESHOLD of the decoded codepoints being U+FFFD
 *    (bytes that are not valid UTF-8 at all),
 *  - more than BINARY_RATIO_THRESHOLD of them being non-text control codepoints.
 *
 * `decoded` is the ALREADY-decoded string (decodeUtf8StripBom) so the caller
 * never pays for a second decode.
 */
export function isBinaryContent(bytes: Uint8Array, decoded: string): boolean {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) return true;
  }
  let total = 0;
  let suspicious = 0;
  for (const char of decoded) {
    total++;
    const cp = char.codePointAt(0) as number;
    if (cp === 0xfffd || cp === 0x7f) {
      suspicious++;
    } else if (cp < 0x20 && !TEXT_CONTROL_CODEPOINTS.has(cp)) {
      suspicious++;
    }
  }
  if (total === 0) return false; // an empty file is not binary — it is empty
  return suspicious / total > BINARY_RATIO_THRESHOLD;
}
