"""Generate test/.perf/perf_warn.pdf (Session 19 perf worst case, see test/perf.test.ts). Gitignored output.

    PYTHONPATH=legacy/engine/.venv/Lib/site-packages python extension/test/fixtures/matched-colour/gen_perf_warn.py \
        extension/test/.perf/perf_warn.pdf
"""

import sys
import pymupdf as fitz
out = sys.argv[1]
bg = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 64, 64), False)
bg.set_rect(bg.irect, (236, 240, 246))
png = bg.tobytes("png")
doc = fitz.open()
for p in range(200):
    page = doc.new_page()
    page.insert_image(page.rect, stream=png)
    y = 60
    for i in range(38):
        page.insert_text((60, y), f"Section {p+1}.{i+1}: notes on the measurement of heat flow in thin rods.", fontsize=10, fontname="arial", fontfile="C:/Windows/Fonts/arial.ttf")
        y += 19
    page.insert_text((60, y), "Using AI tools such as ChatGPT is not allowed in this assignment.", fontsize=10, fontname="arial", fontfile="C:/Windows/Fonts/arial.ttf")
doc.save(out); print("ok", doc.page_count)
