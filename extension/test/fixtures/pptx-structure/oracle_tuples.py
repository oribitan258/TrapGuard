"""Freeze the Python oracle's FULL tuple for every pptx-structure fixture.

verdict + layer + severity + location + extracted_text + details, as the OOXML
differential does. pptx-structure.test.ts asserts the TS engine gives the same.
Run from the repo root (engine venv site-packages on PYTHONPATH) after
build_fixtures.py.
"""

from __future__ import annotations

import json
from pathlib import Path

from trapguard_engine.workers import pptx_worker

DIR = Path(__file__).resolve().parent
out = []
for case in json.loads((DIR / "expected.json").read_text(encoding="utf-8")):
    r = pptx_worker.scan(DIR / case["file"])
    out.append({"file": case["file"], "verdict": r["verdict"], "threats": r["threats"]})
(DIR / "golden-python.json").write_text(
    json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
)
