"""Freeze the Python engine's full output for every pptx-tiny fixture (parity; not a source of expectations).

Run from the repo root, engine venv site-packages and legacy/engine on PYTHONPATH, after build.py.
"""

from __future__ import annotations

import json
from pathlib import Path

from trapguard_engine.workers import pptx_worker

DIR = Path(__file__).resolve().parent
out = []
for case in json.loads((DIR / "manifest.json").read_text(encoding="utf-8")):
    r = pptx_worker.scan(DIR / "files" / case["file"])
    out.append({"file": case["file"], "verdict": r["verdict"], "threats": r["threats"]})
(DIR / "golden-python.json").write_bytes(
    (json.dumps(out, ensure_ascii=False, indent=1) + "\n").encode("utf-8")
)
