"""View-only certificate previews.

The official certificate is the signed, dry-sealed paper released at the
parish office. Online, a parishioner sees only a reduced-resolution PNG with
"FOR VIEWING ONLY" stamped across it. Browser controls cannot stop
screenshots, so this preview is never evidence of issuance; the parish's
paper procedure is.
"""
from io import BytesIO
import os

from PIL import Image, ImageDraw, ImageFont

WATERMARK_TEXT = "FOR VIEWING ONLY - NOT AN OFFICIAL CERTIFICATE"
BANNER_TEXT = "FOR VIEWING ONLY - NOT AN OFFICIAL CERTIFICATE. Official copy: signed and dry-sealed at the parish office."
MAX_WIDTH = 1000          # reduced resolution: readable, poor for reprinting
MAX_PAGES = 3
IMAGE_TYPES = {".png", ".jpg", ".jpeg"}


class PreviewUnavailable(Exception):
    """The stored file type cannot be shown as a preview."""


def _font(size):
    try:
        return ImageFont.load_default(size=size)
    except TypeError:  # Pillow without sized default font
        return ImageFont.load_default()


def watermark_image(page):
    """Return a new RGB image: scaled down, tiled diagonal stamp, two banners."""
    page = page.convert("RGB")
    if page.width > MAX_WIDTH:
        page = page.resize((MAX_WIDTH, round(page.height * MAX_WIDTH / page.width)))

    width, height = page.size
    size = max(18, width // 26)
    font = _font(size)
    # Draw evenly spaced lines on one oversized layer, rotate it once, and
    # crop the centre: parallel stamps that never overlap one another.
    side = int((width ** 2 + height ** 2) ** 0.5) + size * 4
    sheet = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    pen = ImageDraw.Draw(sheet)
    text_w = pen.textbbox((0, 0), WATERMARK_TEXT, font=font)[2] + size * 3
    for row, y in enumerate(range(0, side, size * 5)):
        for x in range(-((row % 2) * text_w // 2), side, text_w):
            pen.text((x, y), WATERMARK_TEXT, font=font, fill=(180, 20, 20, 105))
    sheet = sheet.rotate(30, resample=Image.Resampling.BICUBIC)
    left, upper = (side - width) // 2, (side - height) // 2
    layer = sheet.crop((left, upper, left + width, upper + height))

    stamped = Image.alpha_composite(page.convert("RGBA"), layer)
    banner_font = _font(max(12, width // 60))
    banner_h = max(28, width // 30)
    draw = ImageDraw.Draw(stamped)
    for top in (0, height - banner_h):
        draw.rectangle((0, top, width, top + banner_h), fill=(150, 15, 15, 255))
        draw.text((12, top + banner_h // 4), BANNER_TEXT, font=banner_font, fill=(255, 255, 255, 255))
    return stamped.convert("RGB")


def _pdf_pages(path):
    import fitz  # PyMuPDF, in church_backend/requirements.txt

    pages = []
    with fitz.open(path, filetype="pdf") as pdf:
        for page in list(pdf)[:MAX_PAGES]:
            zoom = MAX_WIDTH / max(page.rect.width, 1)
            pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False)
            pages.append(Image.frombytes("RGB", (pix.width, pix.height), pix.samples))
    return pages


def render_preview_png(path, logical_name=None):
    """Watermarked PNG (pages stacked vertically) for a stored release file.

    `path` may be a private-storage cache file named only by its hash, with no
    extension, so the file type comes from the stored record name when given.
    """
    extension = os.path.splitext(logical_name or path)[1].lower()
    if extension == ".pdf":
        pages = _pdf_pages(path)
    elif extension in IMAGE_TYPES:
        with Image.open(path) as source:
            pages = [source.copy()]
    else:
        raise PreviewUnavailable(
            "A preview is available only when Staff attach the certificate as a PDF or image."
        )
    if not pages:
        raise PreviewUnavailable("The certificate file has no pages to preview.")

    stamped = [watermark_image(page) for page in pages]
    sheet = Image.new("RGB", (max(p.width for p in stamped),
                              sum(p.height for p in stamped) + 16 * (len(stamped) - 1)), "white")
    y = 0
    for page in stamped:
        sheet.paste(page, (0, y))
        y += page.height + 16
    out = BytesIO()
    sheet.save(out, format="PNG", optimize=True)
    return out.getvalue()
