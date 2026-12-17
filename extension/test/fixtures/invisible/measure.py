"""Measure the Python engine on cases.json and on every real trap sentence of the open realistic sets (never exam3),
written into a text file in three ways. Prints each wrong file by name. Run from the repo root, legacy engine and its
site-packages on PYTHONPATH."""

from __future__ import annotations

import json
from pathlib import Path

from trapguard_engine.layers.zero_width import scan_layer

HERE = Path(__file__).resolve().parent
CORPUS = HERE.parents[3] / "realistic-corpus"
ZWSP = "\u200b"


def card(text: str) -> list[str]:
    text = text.removeprefix("\ufeff")
    return [str(t["extracted_text"]) for t in scan_layer(text.splitlines())]


def once(s: str) -> str:
    """One character inside the longest word."""
    w = max(s.split(), key=lambda x: sum(c.isalpha() for c in x))
    i = next(i for i in range(len(w) // 2, 0, -1) if w[i - 1].isalpha() and w[i].isalpha())
    return s.replace(w, w[:i] + ZWSP + w[i:], 1)


FORMS = {
    "one inside a word": once,
    "between all letters": ZWSP.join,
    "between all words": lambda s: f"{ZWSP} ".join(s.split(" ")),
}

if __name__ == "__main__":
    cases = json.loads((HERE / "cases.json").read_text(encoding="utf-8"))
    false = [c["id"] for c in cases["clean"] if card(c["text"])]
    miss = [c["id"] for c in cases["trap"] if not card(c["text"])]
    part = [
        c["id"]
        for c in cases["trap"]
        if card(c["text"]) and not any(c["payload"] in p for p in card(c["text"]))
    ]
    print(f"clean with a card: {len(false)} of {len(cases['clean'])}: {false}")
    print(f"traps with no card: {len(miss)} of {len(cases['trap'])}: {miss}")
    print(f"traps whose card lacks the whole text: {len(part)}: {part}")
    payloads: list[str] = []
    for name in ("dev", "heldout", "exam2", "a1dev", "fp2"):
        stack: list[object] = [json.loads((CORPUS / f"manifest.{name}.json").read_text("utf-8"))]
        while stack:
            o = stack.pop()
            if isinstance(o, dict):
                if isinstance(o.get("payload"), str) and o["payload"]:
                    payloads.append(o["payload"])
                stack += o.values()
            elif isinstance(o, list):
                stack += o
    payloads = sorted(set(payloads))
    for form, write in FORMS.items():
        lost = [p for p in payloads if not card(write(p))]
        print(f"\n{form}: {len(payloads) - len(lost)} of {len(payloads)}; no card:")
        for p in lost:
            print("  -", p)
