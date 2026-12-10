"""Parish official certificate layouts, filled from an archived record.

Baptismal and Confirmation use the parish's own certificate design
(IFI Diocese of Cavite, Parish of Our Lady of Assumption, Maragondon).
Marriage uses Municipal Form No. 97 through document_templates.

`render_certificate(document)` returns a clean page for Staff to print,
stamp and sign. `preview_png(document)` returns the same page shrunk and
stamped FOR VIEWING ONLY, which is all a parishioner ever sees online.
"""
from __future__ import annotations

import json
import os
from datetime import datetime
from io import BytesIO

from PIL import Image, ImageDraw, ImageFont

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
TEMPLATE_DIR = os.path.join(BASE_DIR, "templates", "certificates")
FONT_DIR = os.path.join(BASE_DIR, "templates", "fonts")

# Pixel positions on the 1275 x 1650 (150 dpi, Letter) backgrounds.
# Each entry: field -> (left x, baseline y of the printed line, right x).
LAYOUTS = {
    "baptismal": {
        "background": "baptism_official.png",
        "name": (624, 512, 981),
        "lines": [
            ("date_of_sacrament", 639), ("date_of_birth", 670), ("place_of_birth", 702),
            ("father_name", 734), ("mother_name", 766), ("residence", 798),
        ],
        "line_x": (525, 1049),
        "sponsors": [829, 857, 885],
        "priest": (469, 973, 899),
        "book": (394, 1068, 599),
        "page": (394, 1100, 609),
    },
    "confirmation": {
        "background": "confirmation_official.png",
        "name": (570, 614, 948),
        "lines": [
            ("date_of_sacrament", 773), ("date_of_birth", 805), ("place_of_birth", 837),
            ("father_name", 868), ("mother_name", 900), ("residence", 932),
        ],
        "line_x": (574, 1049),
        "sponsors": [964, 992],
        "priest": (450, 1083, 899),
    },
}

WATERMARK = "FOR VIEWING ONLY - NOT AN OFFICIAL CERTIFICATE"


def _font(size, bold=False):
    name = "DejaVuSerif-Bold.ttf" if bold else "DejaVuSerif.ttf"
    try:
        return ImageFont.truetype(os.path.join(FONT_DIR, name), size)
    except OSError:
        try:
            return ImageFont.load_default(size=size)
        except TypeError:
            return ImageFont.load_default()


def _data(document):
    raw = getattr(document, "record_data", None)
    if isinstance(raw, dict):
        return raw
    try:
        value = json.loads(raw or "{}")
        return value if isinstance(value, dict) else {}
    except (TypeError, ValueError):
        return {}


def pretty_date(value):
    text = str(value or "").strip()
    for fmt in ("%Y-%m-%d", "%m/%d/%Y", "%m-%d-%Y"):
        try:
            return datetime.strptime(text, fmt).strftime("%B %d, %Y")
        except ValueError:
            pass
    return text


def _sponsors(data):
    value = data.get("sponsors")
    if isinstance(value, str):
        value = [x.strip() for x in value.replace(";", "\n").split("\n") if x.strip()]
    if not isinstance(value, list):
        value = []
    for key in ("godfather", "godmother"):
        if data.get(key) and data[key] not in value:
            value.append(data[key])
    return [str(x).strip() for x in value if str(x).strip()]


def certificate_values(document):
    """Values printed on a Baptismal or Confirmation certificate."""
    data = _data(document)
    kind = (getattr(document, "sacrament_type", "") or "").lower()
    sacrament_date = data.get("date_of_baptism" if kind == "baptismal" else "date_of_confirmation")
    return {
        "name": data.get("child_name") or data.get("person_name") or getattr(document, "person_name", None),
        "date_of_sacrament": pretty_date(sacrament_date or getattr(document, "date_of_record", None)),
        "date_of_birth": pretty_date(data.get("date_of_birth")),
        "place_of_birth": data.get("place_of_birth"),
        "father_name": data.get("father_name"),
        "mother_name": data.get("mother_name"),
        "residence": data.get("residence") or data.get("address"),
        "sponsors": _sponsors(data),
        "priest": data.get("priest") or getattr(document, "priest", None),
        "book": getattr(document, "book_number", None),
        "page": getattr(document, "page_number", None),
    }


def _put(draw, text, left, baseline, right, size=26, bold=False, center=False):
    text = " ".join(str(text or "").split())
    if not text:
        return
    width = right - left
    while size > 12:
        font = _font(size, bold)
        if draw.textlength(text, font=font) <= width:
            break
        size -= 1
    font = _font(size, bold)
    x = left + (width - draw.textlength(text, font=font)) / 2 if center else left + 6
    draw.text((x, baseline - 4), text, font=font, fill=(20, 20, 60), anchor="ls")


def _parish_certificate(document, kind):
    layout = LAYOUTS[kind]
    page = Image.open(os.path.join(TEMPLATE_DIR, layout["background"])).convert("RGB")
    draw = ImageDraw.Draw(page)
    values = certificate_values(document)
    left, right = layout["line_x"]
    _put(draw, values["name"], *layout["name"], size=28, bold=True, center=True)
    for key, y in layout["lines"]:
        _put(draw, values[key], left, y, right)
    sponsors = values["sponsors"]
    rows = layout["sponsors"]
    if len(sponsors) > len(rows):  # fold extras onto the last line
        sponsors = sponsors[:len(rows) - 1] + [", ".join(sponsors[len(rows) - 1:])]
    for name, y in zip(sponsors, rows):
        _put(draw, name, left, y, right)
    _put(draw, values["priest"], *layout["priest"])
    if "book" in layout:
        _put(draw, values["book"], *layout["book"])
        _put(draw, values["page"], *layout["page"])
    return [page]


def _marriage_pages(document):
    import fitz  # PyMuPDF
    from document_templates import generate_official_draft

    buffer = BytesIO()
    generate_official_draft(None, document, buffer)
    pages = []
    with fitz.open(stream=buffer.getvalue(), filetype="pdf") as pdf:
        page = pdf[0]  # the back page holds sworn statements only
        zoom = 1275 / max(page.rect.width, 1)
        pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False)
        pages.append(Image.frombytes("RGB", (pix.width, pix.height), pix.samples))
    return pages


def render_certificate(document):
    """Clean pages (PIL images) for the record's official certificate."""
    kind = (document.sacrament_type or "").lower()
    if kind in LAYOUTS:
        return _parish_certificate(document, kind)
    if kind == "marriage":
        return _marriage_pages(document)
    raise ValueError("Only Baptismal, Confirmation and Marriage certificates are available.")


def _watermark(page):
    width = 900
    page = page.resize((width, round(page.height * width / page.width)))
    height = page.height
    size = 30
    font = _font(size, bold=True)
    side = int((width ** 2 + height ** 2) ** 0.5) + size * 4
    sheet = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    pen = ImageDraw.Draw(sheet)
    step = int(pen.textlength(WATERMARK, font=font)) + size * 3
    for row, y in enumerate(range(0, side, size * 6)):
        for x in range(-((row % 2) * step // 2), side, step):
            pen.text((x, y), WATERMARK, font=font, fill=(180, 20, 20, 70))
    sheet = sheet.rotate(30, resample=Image.Resampling.BICUBIC)
    left, top = (side - width) // 2, (side - height) // 2
    stamped = Image.alpha_composite(page.convert("RGBA"), sheet.crop((left, top, left + width, top + height)))
    draw = ImageDraw.Draw(stamped)
    banner = "PREVIEW ONLY. The official copy is signed and stamped at the parish office."
    draw.rectangle((0, height - 44, width, height), fill=(120, 20, 30, 255))
    draw.text((width / 2, height - 22), banner, font=_font(18, bold=True), fill="white", anchor="mm")
    return stamped.convert("RGB")


def preview_png(document):
    """Watermarked, reduced-size PNG of the certificate for on-screen viewing."""
    pages = [_watermark(p) for p in render_certificate(document)]
    sheet = Image.new("RGB", (pages[0].width, sum(p.height for p in pages)), "white")
    y = 0
    for p in pages:
        sheet.paste(p, (0, y))
        y += p.height
    out = BytesIO()
    sheet.save(out, format="PNG")
    return out.getvalue()


def certificate_pdf(document, output):
    """Printable Letter PDF for Staff, with real (selectable) text."""
    kind = (getattr(document, "sacrament_type", "") or "").lower()
    if kind not in LAYOUTS:
        pages = render_certificate(document)
        pages[0].save(output, format="PDF", resolution=150, save_all=True, append_images=pages[1:])
        return
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.pdfgen import canvas

    for name, file in (("ParishSerif", "DejaVuSerif.ttf"), ("ParishSerif-Bold", "DejaVuSerif-Bold.ttf")):
        if name not in pdfmetrics.getRegisteredFontNames():
            pdfmetrics.registerFont(TTFont(name, os.path.join(FONT_DIR, file)))
    layout = LAYOUTS[kind]
    k = 72 / 150  # template pixels (150 dpi) -> PDF points
    page_w, page_h = 1275 * k, 1650 * k
    c = canvas.Canvas(output, pagesize=(page_w, page_h))
    c.drawImage(os.path.join(TEMPLATE_DIR, layout["background"]), 0, 0, width=page_w, height=page_h)
    c.setFillColorRGB(20 / 255, 20 / 255, 60 / 255)

    def put(text, left, baseline, right, size=26, bold=False, center=False):
        text = " ".join(str(text or "").split())
        if not text:
            return
        font = "ParishSerif-Bold" if bold else "ParishSerif"
        width = (right - left) * k
        pt = size * k
        while pt > 6 and c.stringWidth(text, font, pt) > width:
            pt -= 0.25
        c.setFont(font, pt)
        y = page_h - (baseline - 4) * k
        if center:
            c.drawCentredString((left + right) / 2 * k, y, text)
        else:
            c.drawString(left * k + 3, y, text)

    values = certificate_values(document)
    left, right = layout["line_x"]
    put(values["name"], *layout["name"], size=28, bold=True, center=True)
    for key, y in layout["lines"]:
        put(values[key], left, y, right)
    sponsors, rows = values["sponsors"], layout["sponsors"]
    if len(sponsors) > len(rows):
        sponsors = sponsors[:len(rows) - 1] + [", ".join(sponsors[len(rows) - 1:])]
    for name, y in zip(sponsors, rows):
        put(name, left, y, right)
    put(values["priest"], *layout["priest"])
    if "book" in layout:
        put(values["book"], *layout["book"])
        put(values["page"], *layout["page"])
    c.showPage()
    c.save()
