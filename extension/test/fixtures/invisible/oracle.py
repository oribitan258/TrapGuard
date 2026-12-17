"""Freeze the Python engine's full output for cases.json and pairs of cases, and the rule's pattern sources (parity;
not a source of expectations). Run from the repo root after build.py, legacy engine and its site-packages on PYTHONPATH.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

from trapguard_engine.layers.zero_width import ZERO_WIDTH_PATTERN_SOURCES, scan_layer

DIR = Path(__file__).resolve().parent
data = json.loads((DIR / "cases.json").read_text(encoding="utf-8"))
texts = {c["id"]: c["text"] for c in data["clean"] + data["trap"]}


def scan(text: str) -> list[object]:
    return list(scan_layer(text.removeprefix("﻿").splitlines()))


def digest(text: str) -> str:
    """The places and the shown texts of every finding, one short hash."""
    said = "\x00".join(
        f"{t['location']['line']},{t['location']['col']},{t['extracted_text']}" for t in scan(text)
    )
    return hashlib.sha256(said.encode()).hexdigest()[:8] if said else "-"


out = {
    "sources": ZERO_WIDTH_PATTERN_SOURCES,
    "threats": {i: scan(t) for i, t in texts.items()},
    # every file above every other one, then the same on one line
    "pairs": {
        i: {sep: " ".join(digest(a + s + b) for b in texts.values()) for sep, s in (("lines", "\n"), ("line", " "))}
        for i, a in texts.items()
    },
}
(DIR / "golden-python.json").write_bytes((json.dumps(out, ensure_ascii=True, indent=1) + "\n").encode())
