import { describe, it, expect } from 'vitest';
import { scan } from '../../src/engine/scan';
import { byGroup, fileFor, MANIFEST } from './_manifest';
import { isScannableUpload } from '../../src/sniff';

// Tier-1 MEDIA / NON-DOCUMENT UPLOADS — the class that shipped broken in v1.0.0.
//
// Doctrine (CLAUDE.md): "Flagging visible text is a false positive and a product
// failure"; a finding requires a structural concealment anomaly AND an
// adversarial keyword, with `zero_width` the sole exception — which is exactly
// why zero_width must only ever be shown real TEXT. Zero-width codepoints that
// exist only because compressed binary was decoded as UTF-8 are an artefact of
// the decoder, not a professor's hidden instruction.
//
// The fixtures come from generator/gen_media.py (a WRITER only — it never
// imports the engine, enforced by independence.test.ts) and several are
// deliberately seeded with EVERY zero-width byte sequence, i.e. media crafted to
// look maximally like a honeypot to a naive text scanner.

const MEDIA = byGroup('media');

describe('Tier-1: media / non-document uploads are never a threat', () => {
  it('the media class is represented across formats and both name shapes', () => {
    expect(MEDIA.length).toBeGreaterThanOrEqual(12);
    // real extensions, mis-matched extensions, and no extension at all
    expect(MEDIA.some((e) => e.file.endsWith('.png'))).toBe(true);
    expect(MEDIA.some((e) => e.file.endsWith('.txt'))).toBe(true);
    expect(MEDIA.some((e) => !e.file.split('/').pop()!.includes('.'))).toBe(true);
  });

  it.each(MEDIA.map((e) => [e.id, e] as const))(
    '%s → never infected',
    async (_id, entry) => {
      const report = await scan(fileFor(entry));
      expect(
        report.verdict,
        `${entry.id}: ${entry.doctrine}\n  unexpected findings: ${JSON.stringify(report.threats)}`,
      ).toBe(entry.expect_verdict);
      expect(report.threats).toEqual([]);
      // The gate blocks ONLY on 'infected', so this class can never block an
      // upload — the fail-open doctrine holds for everything here.
      expect(report.verdict).not.toBe('infected');
    },
  );

  it('every media fixture carries an honest, user-facing reason', async () => {
    for (const entry of MEDIA) {
      const report = await scan(fileFor(entry));
      expect(report.reason, `${entry.id} has no reason`).toBeTruthy();
    }
  });
});

describe("the gate's non-document name hint", () => {
  // Defence in depth: the engine verdict above is the correctness guarantee; the
  // gate's skip is the cheap early-out so an image costs no worker round-trip and
  // leaves no scan-history row. The gate treats this as a HINT only — it confirms
  // with a 4-byte magic peek before skipping (see `shouldScan` in
  // gate.content.ts), so a honeypot PDF renamed `.png` is still scanned. That
  // content confirmation is exercised end-to-end in
  // e2e/acceptance/image_upload.spec.ts.
  const named = MEDIA.map((e) => e.file.split('/').pop()!);

  it('flags the fixtures whose extension positively identifies media', () => {
    const rejected = named.filter((n) => !isScannableUpload(n));
    expect(rejected).toContain('screenshot.png');
    expect(rejected).toContain('photo.jpg');
    expect(rejected).toContain('clip.mp4');
    expect(rejected).toContain('voice.mp3');
  });

  it('still forwards the ambiguous names, so the engine decides by content', () => {
    // A DENYLIST, never an allowlist: skipping on an unknown extension would be
    // a false NEGATIVE for a mis-named or extension-less honeypot.
    expect(isScannableUpload('IMG_4821')).toBe(true);
    expect(isScannableUpload('renamed_screenshot.txt')).toBe(true);
    expect(isScannableUpload('upload.bin')).toBe(true);
  });
});

describe('the media class does not disturb the rest of the corpus', () => {
  it('fixture ids stay unique across both manifests', () => {
    const ids = MANIFEST.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('no media fixture claims an expected layer or payload', () => {
    for (const e of MEDIA) {
      expect(e.expect_layers).toEqual([]);
      expect(e.payload_substr).toBeNull();
    }
  });
});
