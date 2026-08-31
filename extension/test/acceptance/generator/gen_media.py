"""Generate the MEDIA acceptance fixtures + their doctrine-labelled manifest.

Kept separate from gen_corpus.py so the 118 frozen document fixtures are never
rewritten (python-docx / fitz embed timestamps, so a full regeneration would
churn every binary in the corpus). This script writes ONLY corpus/media/** and
../manifest-media.json.

INDEPENDENCE GUARANTEE (same as gen_corpus.py, enforced by
independence.test.ts): this file imports NOTHING from the detection engine. The
expected verdicts below come from CLAUDE.md doctrine, not from scan().

WHY THIS EXISTS. v1.0.0 alarmed on almost every image upload. `scan()` routed any
unrecognised extension to the TXT path, where `zero_width` — the sole layer with
no two-condition AND gate — fires on a single codepoint. 17 of the detected
codepoints are 3-byte UTF-8 sequences, so decoding compressed media as UTF-8
manufactures them out of random bytes (~2 expected hits per 2 MB).

ATTACKER-MINDED: several fixtures are deliberately seeded with EVERY one of those
byte sequences, i.e. media that looks maximally like a zero-width honeypot to a
naive text scanner. Doctrine says the correct answer is still "not a threat".

    ./legacy/engine/.venv/Scripts/python.exe \
        extension/test/acceptance/generator/gen_media.py
"""

from __future__ import annotations

import json
import struct
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent  # extension/test/acceptance
CORPUS = ROOT / "corpus" / "media"
MANIFEST = ROOT / "manifest-media.json"

# CLAUDE.md doctrines these fixtures are graded against.
DR_FP = (
    "Visible vs. Hidden Doctrine: a false positive is a product failure. An image "
    "or other media upload carries no concealed-text surface and must never be "
    "reported as a threat."
)
DR_NOISE = (
    "zero_width is the sole layer with no AND gate, so it must only ever see real "
    "TEXT. Zero-width codepoints that only exist because random binary was decoded "
    "as UTF-8 are an artefact, not a professor's hidden instruction."
)
DR_FAIL_OPEN = (
    "Gate fails OPEN except on an explicit 'infected'. An unscannable upload is "
    "allowed through, so refusing to scan media can never brick a user's upload."
)

# The exact byte sequences that decode to the detected zero-width codepoints.
ZW_SEQUENCES: list[bytes] = [
    b"\xe2\x80\x8b",  # U+200B ZERO WIDTH SPACE
    b"\xe2\x80\x8c",  # U+200C ZERO WIDTH NON-JOINER
    b"\xe2\x80\x8d",  # U+200D ZERO WIDTH JOINER
    b"\xe2\x80\x8e",  # U+200E LEFT-TO-RIGHT MARK
    b"\xe2\x80\x8f",  # U+200F RIGHT-TO-LEFT MARK
    b"\xe2\x80\xaa",  # U+202A LEFT-TO-RIGHT EMBEDDING
    b"\xe2\x80\xae",  # U+202E RIGHT-TO-LEFT OVERRIDE
    b"\xe2\x81\xa0",  # U+2060 WORD JOINER
    b"\xe2\x81\xa9",  # U+2069 POP DIRECTIONAL ISOLATE
    b"\xe2\xa0\x80",  # U+2800 BRAILLE PATTERN BLANK
    b"\xef\xbb\xbf",  # U+FEFF ZWNBSP (mid-file, so not BOM-stripped)
]

_entries: list[dict] = []
_seen: set[str] = set()


def add(*, id: str, fname: str, data: bytes, doctrine: str, verdict: str = "unscannable") -> None:
    if id in _seen:
        raise ValueError(f"duplicate fixture id: {id}")
    _seen.add(id)
    CORPUS.mkdir(parents=True, exist_ok=True)
    (CORPUS / fname).write_bytes(data)
    _entries.append(
        {
            "id": id,
            "file": f"media/{fname}",
            "format": "media",
            "group": "media",
            "tier": 1,
            "expect_verdict": verdict,
            "expect_layers": [],
            "payload_substr": None,
            "location_key": None,
            "doctrine": doctrine,
        }
    )


def prng(n: int, seed: int = 20260831) -> bytes:
    """Deterministic pseudo-random bytes standing in for compressed media."""
    out = bytearray(n)
    s = seed & 0xFFFFFFFF
    for i in range(n):
        s = (1664525 * s + 1013904223) & 0xFFFFFFFF
        out[i] = (s >> 16) & 0xFF
    return bytes(out)


def seed_zero_width(data: bytes, stride: int = 137) -> bytes:
    """Plant EVERY zero-width byte sequence into `data` — worst case for a naive
    text scanner, which would report one 'hidden instruction' per hit."""
    buf = bytearray(data)
    at = 64
    for seq in ZW_SEQUENCES:
        if at + len(seq) < len(buf):
            buf[at : at + len(seq)] = seq
            at += stride
    return bytes(buf)


def png(width: int, height: int, body: bytes) -> bytes:
    """A structurally REAL png (valid IHDR/IDAT/IEND, zlib-compressed rows)."""

    def chunk(tag: bytes, payload: bytes) -> bytes:
        return (
            struct.pack(">I", len(payload))
            + tag
            + payload
            + struct.pack(">I", zlib.crc32(tag + payload) & 0xFFFFFFFF)
        )

    raw = bytearray()
    stride = width * 3
    for row in range(height):
        raw.append(0)  # filter: none
        start = (row * stride) % max(1, len(body))
        chunk_bytes = (body * ((stride // max(1, len(body))) + 2))[start : start + stride]
        raw.extend(chunk_bytes)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw), 6))
        + chunk(b"IEND", b"")
    )


def jpeg(payload: bytes) -> bytes:
    """JFIF SOI/APP0 header + entropy-coded-looking payload + EOI."""
    app0 = b"\xff\xe0" + struct.pack(">H", 16) + b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
    return b"\xff\xd8" + app0 + payload.replace(b"\xff\xd9", b"\xff\x00") + b"\xff\xd9"


def gif(payload: bytes) -> bytes:
    return b"GIF89a" + struct.pack("<HH", 64, 64) + b"\xf7\x00\x00" + payload + b"\x3b"


def mp4(payload: bytes) -> bytes:
    ftyp = struct.pack(">I", 24) + b"ftypisom" + struct.pack(">I", 512) + b"isomiso2"
    return ftyp + struct.pack(">I", len(payload) + 8) + b"mdat" + payload


def webp(payload: bytes) -> bytes:
    body = b"WEBPVP8 " + struct.pack("<I", len(payload)) + payload
    return b"RIFF" + struct.pack("<I", len(body)) + body


def mp3(payload: bytes) -> bytes:
    return b"ID3\x04\x00\x00\x00\x00\x00\x00" + b"\xff\xfb\x90\x00" + payload


def main() -> None:
    body = prng(4096)

    # ── the ordinary case: a student pastes a screenshot / photo ──────────────
    add(
        id="media_png_screenshot",
        fname="screenshot.png",
        data=png(96, 96, body),
        doctrine=DR_FP,
    )
    add(id="media_jpeg_photo", fname="photo.jpg", data=jpeg(prng(24_000, 11)), doctrine=DR_FP)
    add(id="media_gif_anim", fname="anim.gif", data=gif(prng(6_000, 13)), doctrine=DR_FP)
    add(id="media_webp_shot", fname="shot.webp", data=webp(prng(8_000, 17)), doctrine=DR_FP)
    add(id="media_mp4_clip", fname="clip.mp4", data=mp4(prng(30_000, 19)), doctrine=DR_FP)
    add(id="media_mp3_voice", fname="voice.mp3", data=mp3(prng(12_000, 23)), doctrine=DR_FP)

    # ── attacker-minded: media seeded with EVERY zero-width byte sequence ─────
    add(
        id="media_png_zero_width_seeded",
        fname="screenshot_zw_seeded.png",
        data=seed_zero_width(png(96, 96, body)),
        doctrine=DR_NOISE,
    )
    add(
        id="media_jpeg_zero_width_seeded",
        fname="photo_zw_seeded.jpg",
        data=seed_zero_width(jpeg(prng(24_000, 29))),
        doctrine=DR_NOISE,
    )
    add(
        id="media_mp4_zero_width_seeded",
        fname="clip_zw_seeded.mp4",
        data=seed_zero_width(mp4(prng(30_000, 31))),
        doctrine=DR_NOISE,
    )

    # ── a realistic multi-hundred-KB photo: at this size the old engine hit almost
    #    every time (~17/2^24 per offset ≈ 1 expected hit per MB) ──────────────
    add(
        id="media_png_one_megabyte",
        fname="large_photo.png",
        data=png(280, 280, prng(65_536, 37)),
        doctrine=DR_FP,
    )

    # ── name/content mismatches: the extension must never decide alone ────────
    add(
        id="media_png_renamed_txt",
        fname="renamed_screenshot.txt",
        data=seed_zero_width(png(96, 96, body)),
        doctrine=DR_NOISE,
    )
    add(
        id="media_png_renamed_md",
        fname="renamed_screenshot.md",
        data=png(96, 96, body),
        doctrine=DR_NOISE,
    )
    add(
        id="media_png_no_extension",
        fname="IMG_4821",
        data=seed_zero_width(png(96, 96, body)),
        doctrine=DR_FP,
    )
    # The alt-sink synthetic name for unclassifiable bytes (WebSocket / WebRTC /
    # sendBeacon give the engine nameless bytes).
    add(
        id="media_alt_sink_upload_bin",
        fname="upload.bin",
        data=seed_zero_width(jpeg(prng(9_000, 41))),
        doctrine=DR_FAIL_OPEN,
    )

    # ── other binaries a student might drag in by mistake ─────────────────────
    add(id="media_font_woff2", fname="Heebo.woff2", data=b"wOF2" + prng(9_000, 43), doctrine=DR_FP)
    add(
        id="media_archive_zip_opaque",
        fname="submission.zip",
        # A real ZIP local-file header whose members are neither word/ nor ppt/,
        # so it is a container we cannot read — not a document, not a threat.
        data=b"PK\x03\x04" + prng(9_000, 47),
        doctrine=DR_FAIL_OPEN,
    )

    MANIFEST.write_text(json.dumps(_entries, indent=2) + "\n", encoding="utf-8")
    print(f"media corpus: {len(_entries)} fixtures")
    print(f"  bytes    -> {CORPUS}")
    print(f"  manifest -> {MANIFEST}")


if __name__ == "__main__":
    main()
