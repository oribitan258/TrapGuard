"""Freeze the rule's pattern sources (both engines must equal sources.json). Run from the repo root, legacy engine on
PYTHONPATH."""

from __future__ import annotations

import json
from pathlib import Path

from trapguard_engine.layers.tiny_slide_text import TINY_SLIDE_PATTERN_SOURCES

(Path(__file__).resolve().parent / "sources.json").write_bytes(
    (json.dumps(TINY_SLIDE_PATTERN_SOURCES, ensure_ascii=False, indent=1) + "\n").encode("utf-8")
)
