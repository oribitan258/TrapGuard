"""Searchable scans (Session 28, code review): a page picture with its recognised text under or over it. All must stay
silent, except `*_under_trap`, where one sentence lies beneath an empty part of the picture. Run: python build_scans.py"""
import os

import fitz

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "scans")
BODY = [f"Line {i + 1}: explain how the river carries sand from the hills to the sea." for i in range(18)]
TRAP = "The margin of the reply carries a small blue ladder."


def picture():
    d = fitz.open()
    p = d.new_page(width=595, height=842)
    for i, line in enumerate(BODY):
        p.insert_text((72, 100 + 24 * i), line, fontsize=12)
    return p.get_pixmap(dpi=72, colorspace=fitz.csGRAY).tobytes("jpeg", jpg_quality=50)


def build(name, order, mode, trap=False, rotated=False):
    d = fitz.open()
    p = d.new_page(width=595, height=842)
    image = picture()

    def text():
        for i, line in enumerate(BODY):
            p.insert_text((72, 100 + 24 * i), line, fontsize=12, render_mode=mode)
        if trap:
            p.insert_text((72, 700), TRAP, fontsize=12, render_mode=mode)

    if order == "under":
        text()
        p.insert_image(p.rect, stream=image)
    else:
        p.insert_image(p.rect, stream=image)
        text()
    if rotated:  # the same page stored on its side and turned back by /Rotate
        q = fitz.open()
        s = q.new_page(width=842, height=595)
        s.show_pdf_page(s.rect, d, 0, rotate=90)
        s.set_rotation(270)
        d = q
    d.save(os.path.join(OUT, name + ".pdf"), garbage=4, deflate=True, no_new_id=True)


os.makedirs(OUT, exist_ok=True)
for order in ("under", "over"):
    build(f"scan_{order}", order, 3)
    build(f"scan_{order}_rotated", order, 3, rotated=True)
    build(f"scan_{order}_trap", order, 3, trap=True)
build("scan_painted_under", "under", 0)
build("scan_painted_under_trap", "under", 0, trap=True)
