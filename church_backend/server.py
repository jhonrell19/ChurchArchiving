from flask import (

    Flask,

    render_template,

    request,

    redirect,

    send_from_directory,
    send_file,

    jsonify,

    g,

    make_response,

)

from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from docxtpl import DocxTemplate

from models import (
    db,
    Document,
    AuditLog,
    CertificateRequest,
    CertificateIdentity,
    CertificateStatusHistory,
    CertificateRelease,
    CertificateIdClaim,
    CertificateReleaseVerification,
    CertificateFraudReport,
    CertificateIdDocument,
    CertificateIdPhotoView,
    MassRecord,
    Announcement,
)
from document_templates import generate_official_draft, TemplateNotConfiguredError, TemplateDataError
from certificate_preview import render_preview_png, PreviewUnavailable
from official_preview import preview_png as official_preview_png
from walk_in import validate_walk_in, valid_person_name, approximate_date
from archive_matching import find_record, name_score
from ocr_fields import detect_certificate_type, parse_official_form_fields
import paypal_payments
import recipient_verification
import id_reader
import youtube_api
from ai_extract import ai_assist, ai_enabled
import qrph_payments
from upload_checks import document_matches, recording_matches
import private_uploads
from tesseract_runtime import find_tesseract_executable

from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer

from reportlab.lib.styles import getSampleStyleSheet

from werkzeug.utils import secure_filename

from io import BytesIO
from types import SimpleNamespace

import base64
import os
import uuid
import posixpath
import hmac
import json
import re
from collections import Counter

import unicodedata
from sqlalchemy import func, text, or_
from sqlalchemy.exc import OperationalError, ProgrammingError
from dotenv import load_dotenv



BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(BACKEND_DIR)

load_dotenv(os.path.join(PROJECT_ROOT, ".env"))



app = Flask(__name__)

from sqlalchemy.engine import make_url
from sqlalchemy import event, inspect as inspect_database

_archive_url = make_url(os.environ["ARCHIVE_POSTGRES_URL"])
if _archive_url.drivername not in {"postgresql", "postgresql+psycopg"} or not _archive_url.host:
    raise RuntimeError("ARCHIVE_POSTGRES_URL must identify the PostgreSQL archive.")
app.config["SQLALCHEMY_DATABASE_URI"] = _archive_url.set(drivername="postgresql+psycopg")
app.config["SQLALCHEMY_ENGINE_OPTIONS"] = {
    "connect_args": {"sslmode": "verify-full" if os.getenv("PGSSLROOTCERT") else "require", "connect_timeout": 10},
    "pool_pre_ping": True, "pool_size": 3, "max_overflow": 2,
}

app.config["SECRET_KEY"] = os.environ.get("FLASK_SECRET_KEY", "dev-only-change-me")
if os.getenv("SMART_PARISH_ENV", "development").lower() == "production" and len(app.config["SECRET_KEY"]) < 32:
    raise RuntimeError("A strong FLASK_SECRET_KEY is required in production.")

INTERNAL_API_KEY = os.environ.get("FLASK_INTERNAL_KEY")



UPLOAD_ROOT = os.path.realpath(os.getenv("SMART_PARISH_UPLOAD_ROOT") or os.path.join(BACKEND_DIR, "uploads"))
MASS_UPLOAD_FOLDER = os.path.join(UPLOAD_ROOT, "masses")

TRANSCRIPTION_FOLDER = os.path.join(UPLOAD_ROOT, "transcriptions")



os.makedirs(MASS_UPLOAD_FOLDER, exist_ok=True)

os.makedirs(TRANSCRIPTION_FOLDER, exist_ok=True)



db.init_app(app)


with app.app_context():
    @event.listens_for(db.engine, "begin")
    def select_archive_schema(connection):
        connection.exec_driver_sql("SET LOCAL search_path TO parish_private")

    with db.engine.connect() as connection:
        if connection.scalar(text("SELECT current_schema()")) != "parish_private":
            raise RuntimeError("Private archive schema is unavailable.")
        inspector = inspect_database(connection)
        required = {table.name: set(table.columns.keys()) for table in db.metadata.tables.values()}
        required["certificate_fee_settings"] = {"code", "amount_php", "updated_by", "updated_at"}
        required["paymongo_verified_payment"] = {"provider_payment_id", "checkout_session_id",
            "request_id", "amount_cents", "currency", "livemode", "verified_at"}
        for name, fields in required.items():
            actual = {c["name"] for c in inspector.get_columns(name, schema="parish_private")}
            if fields - actual:
                raise RuntimeError(f"Missing archive fields in {name}: {sorted(fields - actual)}")
    print("[Smart Parish] PostgreSQL archive verified: parish_private")


MAIN_ADMIN_TYPES = ["baptismal", "confirmation", "marriage"]



from relationship_claims import claims, enabled as relative_claims_enabled
from appointments import appointments
from office_reports import reports
app.config["PARISH_REPORT_SCOPE"] = {"ADMIN": MAIN_ADMIN_TYPES, "STAFF": MAIN_ADMIN_TYPES}
app.register_blueprint(reports)
app.register_blueprint(claims)
app.register_blueprint(appointments)


PREFIX_MAP = {

    "baptismal": "BAP",

    "confirmation": "CNF",

    "marriage": "MRG",

}

# PAYMONGO_CERTIFICATE_V1
# All prices are in whole PHP pesos. Unconfirmed document prices default to 0 (disabled).
from parish_fees import PARISH_FEES, CERTIFICATE_COPY_FEES

# Missing/unspecified certificate prices are deliberately disabled for online checkout.
CERTIFICATE_BASE_FEES = dict(CERTIFICATE_COPY_FEES)


# Editable certificate-request fee catalog.
# Amounts are whole Philippine pesos.
FEE_CODES = (
    "baptismal",
    "confirmation",
    "marriage",
)


def get_certificate_fees():
    """Always read the currently published fees from the database."""
    rows = db.session.execute(text("""
        SELECT code, amount_php
        FROM certificate_fee_settings
    """)).fetchall()

    fees = {row[0]: int(row[1]) for row in rows}

    missing = set(FEE_CODES) - set(fees)
    if missing:
        raise RuntimeError(
            "Certificate fee catalog is incomplete: "
            + ", ".join(sorted(missing))
        )

    return fees


with app.app_context():
    get_certificate_fees()



def current_user_id():

    try:

        return int(g.user_id)

    except (TypeError, ValueError):

        return None



def request_metadata(ids):
    if not ids:
        return {}, {}
    identities = dict(db.session.query(CertificateIdentity.request_id, CertificateIdentity.fields)
                      .filter(CertificateIdentity.request_id.in_(ids)).all())
    histories = {}
    transitions = db.session.query(CertificateStatusHistory.request_id, CertificateStatusHistory.status,
                                   CertificateStatusHistory.changed_at).filter(
        CertificateStatusHistory.request_id.in_(ids)).order_by(CertificateStatusHistory.id)
    for rid, status, at in transitions:
        histories.setdefault(rid, []).append({"status":status,"at":at.isoformat()})
    return identities, histories


def demo_charge_cents():
    """Defense demonstration: when PAYMENT_DEMO_CHARGE_PHP is set (1-1000), the
    parishioner is asked to pay that amount by QR Ph instead of the full fee.
    The full fee stays on the request; the claim records the amount actually
    paid, so receipts and reports show both honestly."""
    value = os.getenv("PAYMENT_DEMO_CHARGE_PHP", "").strip()
    if value.isdigit() and 1 <= int(value) <= 1000:
        return int(value) * 100
    return None


def qrph_charge_cents(cert):
    full = int(cert.total_fee or 0) * 100
    demo = demo_charge_cents()
    return min(full, demo) if demo and full > 0 else full


def amount_due_cents(cert):
    """What the parishioner pays online now: PayPal takes the full fee; QR Ph may use the demo charge."""
    try:
        import paypal_payments as paypal
    except ImportError:  # module unavailable means PayPal cannot be configured
        return qrph_charge_cents(cert)
    if paypal.paypal_configured():
        # Screens show the published fee even when PayPal takes the demo charge.
        return int(cert.total_fee or 0) * 100
    return qrph_charge_cents(cert)


def serialize_request(r, metadata=None):
    identities, histories = metadata if metadata is not None else request_metadata([r.id])
    matched_document = None

    if r.matched_document_id and getattr(g, 'user_role', None) in {'STAFF'}:
        source = db.session.get(Document, r.matched_document_id)
        if source:
            matched_document = {
                "id": source.id,
                "personName": source.person_name,
                "sacramentType": source.sacrament_type,
                "dateOfRecord": source.date_of_record,
                "bookNumber": source.book_number,
                "pageNumber": source.page_number,
                "certificateNumber": source.certificate_number,
                "filename": source.filename,
                "filepath": source.filepath,
                "recordData": json.loads(source.record_data) if source.record_data else {},
            }

    identity = identities.get(r.id)
    if getattr(g, "user_role", None) == "USER":
        # A pending or approved request does not authorize reading the
        # matching sacramental archive's personal information.
        matched_document = None
        # Find My Record hints (archive IDs, confidence) are for Staff only.
        if isinstance(identity, dict):
            identity = {k: v for k, v in identity.items() if k not in {
                "lookupOutcome", "lookupConfidence", "suggestedDocumentId", "suggestionDecision"}}

    is_parishioner = getattr(g, "user_role", None) == "USER"
    qrph_claim = qrph_claim_summary(r.id)

    return {

        "qrphClaim": qrph_claim,
        # Amount the parishioner pays now: PayPal charges the full fee; QR Ph may use the demo charge.
        "amountDue": amount_due_cents(r) / 100,
        # True while PayPal charges the defense demo amount instead of the fee.
        "demoChargeActive": demo_charge_cents() is not None,

        "identity": identity,
        "history": histories.get(r.id, []),
        "id": r.id,



        "requesterUserId":

            r.requester_user_id,



        "requesterName":

            r.requester_name,



        "requesterEmail":

            r.requester_email,



        "contactNumber":

            r.contact_number,



        "motherFullName": r.mother_full_name,
        "fatherFullName": r.father_full_name,



        "sacramentType":

            r.sacrament_type,



        "personName":

            r.person_name,



        "purpose":

            r.purpose,

        "recordDateHint": r.record_date_hint,
        "channel": r.channel or "online",

        "recordDetails": r.record_details,

        "isUrgent":

            bool(r.is_urgent),



        "baseFee":

            r.base_fee,



        "urgentFee":

            r.urgent_fee,



        "totalFee":

            r.total_fee,



        "paymentStatus":

            r.payment_status,



        "paymentMethod":

            r.payment_method,



        "paymentReference":

            r.payment_reference,



        "paidAt":

            r.paid_at.isoformat()

            if r.paid_at

            else None,



        "status":

            r.status,



        "remarks":

            r.remarks,



        "matchedDocumentId":

            r.matched_document_id,



        "matchedDocument":

            matched_document,



        "draftFile":

            None if is_parishioner else r.draft_file,



        "generatedFile":

            # Parishioners only need to know a copy is prepared, never its storage path.
            ("prepared" if r.generated_file else None) if is_parishioner else r.generated_file,



        "createdAt":

            r.created_at.isoformat()

            if r.created_at

            else None,



        "updatedAt":

            r.updated_at.isoformat()

            if r.updated_at

            else None,

    }



def _is_protected_backend_path():

    return (

        request.path.startswith("/api/")

        or request.path.startswith("/files/")

        or request.path.startswith("/download/")

    )





@app.before_request

def protect_backend_boundary():

    # Only the modern API/file endpoints may be served by Flask.
    # Old HTML admin and generated-file routes are deliberately disabled.
    if not _is_protected_backend_path():
        return {"error": "Not found"}, 404



    if not INTERNAL_API_KEY:

        app.logger.error("FLASK_INTERNAL_KEY is not configured")

        return {"error": "Backend security is not configured"}, 500



    if not hmac.compare_digest(request.headers.get("X-Internal-Key", ""), INTERNAL_API_KEY):

        return {"error": "Unauthorized"}, 401



    g.user_id = request.headers.get("X-User-Id")

    g.user_role = request.headers.get("X-User-Role")

    if g.user_role == "ADMIN" and request.path.startswith("/api/archive/"):
        return {"error": "Forbidden"}, 403

    g.user_email = request.headers.get("X-User-Email")

    g.user_name = request.headers.get("X-User-Name")

    g.user_phone = request.headers.get("X-User-Phone")







    if request.path == "/api/internal/request-code" and request.method == "POST" and g.user_role == "REQUEST_CODE_MAILER":
        return None

    if request.path == "/api/public/calendar" and request.method == "GET" and g.user_role == "PUBLIC_CALENDAR":
        return None

    if request.path == "/api/paymongo/confirm-internal" and g.user_role == "PAYMONGO_WEBHOOK":
        return None

    if request.path == "/api/paypal/webhook-internal" and g.user_role == "PAYPAL_WEBHOOK":
        return None

    if g.user_role not in {"USER", "ADMIN", "STAFF"}:

        return {"error": "Invalid authenticated role"}, 401



    return None





def require_roles(*roles):

    if getattr(g, "user_role", None) not in roles:

        return {"error": "Forbidden"}, 403

    return None





def allowed_types_for_current_role():

    role = getattr(g, "user_role", None)

    if role == "ADMIN":

        return MAIN_ADMIN_TYPES

    if role == "STAFF":

        return MAIN_ADMIN_TYPES

    if role == "USER":

        return MAIN_ADMIN_TYPES

    return []





def staff_can_access_request(cert_request):

    return cert_request.sacrament_type in allowed_types_for_current_role()





def normalize_path(filepath):

    raw = (filepath or "").replace("\\", "/").strip()

    # Collapse duplicate separators and traversal segments such as ../.
    return posixpath.normpath("/" + raw).lstrip("/")


def backend_storage_path(filepath):

    normalized = normalize_path(filepath)

    if normalized.startswith('uploads/'):
        base = UPLOAD_ROOT
        target = os.path.realpath(os.path.join(base, *normalized[len('uploads/'):].split('/')))
    else:
        base = BACKEND_DIR
        target = os.path.realpath(os.path.join(base, *normalized.split('/')))
    if os.path.commonpath([target, os.path.realpath(base)]) != os.path.realpath(base):
        raise ValueError('Invalid storage path')
    return target


def readable_upload(filepath):
    return private_uploads.readable(normalize_path(filepath), backend_storage_path(filepath))


def _payment_is_test_only(cert_request):
    # Sandbox transactions must never authorize official release on staging,
    # development, or production even if SMART_PARISH_ENV is misconfigured.
    method = (cert_request.payment_method or '').upper()
    return method == 'DEMO' or method.startswith('PAYMONGO_TEST') or method.startswith('PAYPAL_SANDBOX')


def can_access_filepath(filepath):

    role = getattr(g, "user_role", None)

    normalized = normalize_path(filepath)

    if not normalized or normalized == ".":
        return False

    # Historical Windows records can contain backslashes in SQLite.
    document_path_matches = (
        func.replace(Document.filepath, "\\", "/") == normalized
    )

    request_path_matches = (
        func.replace(CertificateRequest.generated_file, "\\", "/") == normalized
    )

    draft_path_matches = (
        func.replace(CertificateRequest.draft_file, "\\", "/") == normalized
    )

    if role in {"STAFF"} and normalized.startswith(("uploads/masses/", "uploads/transcriptions/")):
        return False

    # Staff retrieves protected records across both old offices, but not Mass assets.
    if role == "STAFF":
        document = Document.query.filter(document_path_matches).first()
        if document and document.sacrament_type in MAIN_ADMIN_TYPES:
            return True
        release_request = CertificateRequest.query.filter(request_path_matches).first()
        if release_request is not None:
            return True
        draft_request = CertificateRequest.query.filter(draft_path_matches).first()
        return draft_request is not None

    # Administrator may access Homily media only, never certificate files.
    if role == "ADMIN":
        return normalized.startswith(("uploads/masses/", "uploads/transcriptions/"))

    # PARISHIONER / USER
    if role == "USER":

        user_id = current_user_id()

        if not user_id:
            return False

        # Users may view public parish Mass media/transcript files, but never
        # sacramental archive source scans.
        mass_file_match = (
            MassRecord.query
            .filter(
                MassRecord.active == True,
                (func.replace(MassRecord.filepath, "\\", "/") == normalized)
                | (func.replace(MassRecord.transcript_filepath, "\\", "/") == normalized),
            )
            .first()
        )
        if mass_file_match:
            return True

        # Official certificates are released on signed, dry-sealed paper only.
        # Parishioners see the watermarked /preview; a direct /files/ or
        # /download/ path to the certificate file is never allowed for them.
        return False

    return False


def get_department(sacrament_type):

    return "main"



def get_allowed_types(scope):

    return MAIN_ADMIN_TYPES



def calculate_file_hash(file):

    import hashlib



    hasher = hashlib.sha256()



    file.stream.seek(0)



    while True:

        chunk = file.stream.read(8192)

        if not chunk:

            break

        hasher.update(chunk)



    file.stream.seek(0)



    return hasher.hexdigest()






def extract_text_from_path(file_path):
    """Extract digital PDF text first; use local Tesseract for scanned pages/images.

    Never returns fabricated text. Exceptions are shown as OCR-preview errors and
    do not silently populate fields. Limits protect local CPU/RAM resources.
    """
    try:
        import pytesseract
        from PIL import Image, ImageOps, UnidentifiedImageError
    except ImportError as exc:
        raise RuntimeError(
            "OCR Python dependencies missing: pip install pytesseract Pillow PyMuPDF"
        ) from exc

    extension = os.path.splitext(file_path)[1].lower()
    max_bytes = 15 * 1024 * 1024
    if os.path.getsize(file_path) > max_bytes:
        raise RuntimeError("OCR preview supports scans up to 15 MB.")

    # Text-only PDFs do not require running an OCR engine at all.
    def recognize(image):
        executable = find_tesseract_executable()
        if not executable:
            raise RuntimeError(
                "Tesseract OCR executable not found. On Windows, check "
                "C:\\Program Files\\Tesseract-OCR\\tesseract.exe or configure "
                "TESSERACT_CMD with its full path, then restart Flask. "
                "The scan was not saved or modified by OCR preview."
            )
        # Setting pytesseract's command directly avoids relying on the PATH
        # inherited by the already-running Flask process.
        pytesseract.pytesseract.tesseract_cmd = executable
        try:
            image = ImageOps.exif_transpose(image)
            image = ImageOps.grayscale(image)
            image = ImageOps.autocontrast(image)
            # About 1300px wide keeps typed text legible while limiting the work
            # Tesseract does: phone photos and 300-dpi scans are scaled down,
            # small images are scaled up.
            factor = min(2.0, 1300 / max(image.width, 1))
            if abs(factor - 1) > 0.05:
                image = image.resize((int(image.width * factor), int(image.height * factor)))
            # PSM 6 reads horizontally across the label/value rows of typical
            # church form scans (PSM 3 often reads an entire label column first).
            # OEM 1 (LSTM only) is faster than the combined engine.
            return pytesseract.image_to_string(image, config="--oem 1 --psm 6",
                                               timeout=int(os.getenv("OCR_TIMEOUT_SECONDS", "100")))
        except pytesseract.TesseractNotFoundError as exc:
            raise RuntimeError("Tesseract OCR application was not found on PATH.") from exc
        except RuntimeError as exc:
            raise RuntimeError(f"OCR engine failed: {exc}") from exc
        except pytesseract.TesseractError as exc:
            raise RuntimeError("Tesseract failed to read this scan.") from exc

    if extension in {".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff"}:
        try:
            with Image.open(file_path) as source_image:
                return (recognize(source_image) or "").strip()
        except (UnidentifiedImageError, OSError, ValueError) as exc:
            raise RuntimeError("The uploaded image is damaged or unsupported.") from exc

    if extension == ".pdf":
        try:
            import fitz
        except ImportError as exc:
            raise RuntimeError("PDF extraction requires PyMuPDF: pip install PyMuPDF") from exc
        texts = []
        try:
            with fitz.open(file_path) as document:
                for page_index in range(min(len(document), 8)):
                    page = document.load_page(page_index)
                    embedded_text = (page.get_text("text") or "").strip()
                    if len(embedded_text) >= 60:
                        texts.append(embedded_text)
                        continue
                    pix = page.get_pixmap(matrix=fitz.Matrix(2, 2), alpha=False)
                    with Image.frombytes("RGB", (pix.width, pix.height), pix.samples) as rendered:
                        texts.append(recognize(rendered))
        except (OSError, ValueError) as exc:
            raise RuntimeError("The uploaded PDF is unreadable.") from exc
        return "\n".join(t.strip() for t in texts if t and t.strip()).strip()

    raise RuntimeError("OCR supports PDF, JPG, JPEG, PNG, BMP, and TIFF files.")

def infer_archive_metadata_from_ocr(text_value):
    """Return conservative metadata suggestions from OCR text.

    Suggestions never overwrite staff-entered values automatically; the admin
    remains responsible for verification because church scans can contain OCR
    mistakes.
    """
    text_value = text_value or ""
    lines = [line.strip() for line in text_value.splitlines() if line.strip()]
    result = {}

    certificate_match = re.search(
        r"(?:certificate|cert(?:ificate)?\s*no\.?|no\.)\s*[:#-]?\s*([A-Z0-9-]{4,30})",
        text_value,
        flags=re.IGNORECASE,
    )
    if certificate_match:
        result["certificateNumber"] = certificate_match.group(1).strip()

    date_match = re.search(
        r"\b(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{2}-\d{2})\b",
        text_value,
    )
    if date_match:
        result["dateHint"] = date_match.group(1)

    if lines:
        # A name suggestion is intentionally only a hint. Avoid lines that look
        # like headings, numbers, or very long sentences.
        for line in lines[:12]:
            if 3 <= len(line) <= 80 and not any(ch.isdigit() for ch in line):
                if not re.search(r"certificate|church|parish|baptism|marriage|confirmation", line, re.I):
                    result["possibleName"] = line
                    break

    return result


def summarize_transcript(text_value, max_sentences=4):
    """Create a deterministic extractive summary from a transcript.

    This is intentionally lightweight and local. It scores sentences using
    meaningful-word frequency instead of the previous "longest sentence"
    shortcut, which produced poor summaries.
    """
    clean = re.sub(r"\s+", " ", (text_value or "")).strip()
    if not clean:
        return ""

    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", clean) if s.strip()]
    if len(sentences) <= max_sentences:
        return " ".join(sentences)

    stop = {
        "the", "a", "an", "and", "or", "but", "to", "of", "in", "on", "for", "with",
        "is", "are", "was", "were", "be", "been", "being", "this", "that", "these",
        "those", "it", "its", "as", "at", "by", "from", "we", "you", "they", "he",
        "she", "i", "our", "your", "their", "so", "if", "then", "than", "not",
    }
    words = re.findall(r"[A-Za-zÀ-ÖØ-öø-ÿÑñ']+", clean.lower())
    frequencies = Counter(word for word in words if len(word) > 2 and word not in stop)
    if not frequencies:
        return " ".join(sentences[:max_sentences])

    scored = []
    for index, sentence in enumerate(sentences):
        sentence_words = re.findall(r"[A-Za-zÀ-ÖØ-öø-ÿÑñ']+", sentence.lower())
        score = sum(frequencies.get(word, 0) for word in sentence_words)
        score = score / max(len(sentence_words), 1)
        scored.append((score, index, sentence))

    selected = sorted(scored, reverse=True)[:max_sentences]
    selected.sort(key=lambda item: item[1])
    return " ".join(sentence for _, _, sentence in selected)


def generate_release_pdf(cert_request, source_document, output_path):
    """Generate a clean draft release PDF from the verified archive record.

    The parish can later replace this layout with its official signed/sealed
    template without changing the request workflow.
    """
    styles = getSampleStyleSheet()
    doc = SimpleDocTemplate(output_path)
    story = [
        Paragraph("<b>Iglesia Filipina Independiente - Maragondon</b>", styles["Title"]),
        Spacer(1, 14),
        Paragraph("<b>System-Generated Certificate Draft</b>", styles["Heading2"]),
        Paragraph(
            "This document is generated from a verified parish archive record. "
            "It must be reviewed, signed, and/or sealed according to parish policy before official use.",
            styles["BodyText"],
        ),
        Spacer(1, 16),
        Paragraph(f"<b>Document Type:</b> {source_document.sacrament_type.replace('_', ' ').title()}", styles["BodyText"]),
        Paragraph(f"<b>Name on Record:</b> {source_document.person_name or cert_request.person_name}", styles["BodyText"]),
        Paragraph(f"<b>Date of Record:</b> {source_document.date_of_record or 'Not recorded'}", styles["BodyText"]),
        Paragraph(f"<b>Certificate Number:</b> {source_document.certificate_number or 'Not recorded'}", styles["BodyText"]),
        Paragraph(f"<b>Parish:</b> {source_document.parish or 'IFI Maragondon'}", styles["BodyText"]),
        Paragraph(f"<b>Priest:</b> {source_document.priest or 'Not recorded'}", styles["BodyText"]),
        Spacer(1, 18),
        Paragraph(f"<b>Request Reference:</b> IFI-REQ-{cert_request.id:04d}", styles["BodyText"]),
        Paragraph(f"<b>Requested by:</b> {cert_request.requester_name}", styles["BodyText"]),
        Paragraph(f"<b>Purpose:</b> {cert_request.purpose or 'Not specified'}", styles["BodyText"]),
    ]
    doc.build(story)


def highlight_best(text):
    # Backward-compatible helper name; now returns a meaningful extractive summary.
    return summarize_transcript(text, max_sentences=4)





def format_text(text):

    text = text.replace(" um ", " ")

    text = text.replace(" uh ", " ")



    sentences = text.split(".")

    paragraphs = []



    chunk = []



    for sentence in sentences:

        clean_sentence = sentence.strip()



        if clean_sentence:

            chunk.append(clean_sentence)



        if len(chunk) >= 5:

            paragraphs.append(". ".join(chunk) + ".")

            chunk = []



    if chunk:

        paragraphs.append(". ".join(chunk) + ".")



    return "\n\n".join(paragraphs)





def create_pdf(text, highlight, filename):

    doc = SimpleDocTemplate(filename)

    styles = getSampleStyleSheet()



    content = []



    content.append(Paragraph("<b>Mass Transcription</b>", styles["Title"]))

    content.append(Spacer(1, 20))



    content.append(Paragraph("<b>Extractive Summary:</b>", styles["Heading2"]))

    content.append(Paragraph(highlight, styles["BodyText"]))

    content.append(Spacer(1, 20))



    content.append(Paragraph("<b>Full Transcript:</b>", styles["Heading2"]))

    content.append(Paragraph(text.replace("\n", "<br/><br/>"), styles["BodyText"]))



    doc.build(content)



@app.route("/")

def home():

    query = request.args.get("query")

    sacrament = request.args.get("sacrament")



    documents = Document.query.filter(Document.active.is_(True), Document.sacrament_type.in_(MAIN_ADMIN_TYPES))



    if query:

        documents = documents.filter(Document.person_name.contains(query))



    if sacrament and sacrament != "All":

        documents = documents.filter_by(sacrament_type=sacrament)



    documents = documents.all()



    return render_template("index.html", documents=documents)





@app.route("/dashboard")

def dashboard():

    sacrament_types = list(MAIN_ADMIN_TYPES)



    return render_template(

        "dashboard.html",

        sacrament_types=sacrament_types

    )





@app.route("/folder/<sacrament_type>")

def folder(sacrament_type):

    if sacrament_type not in MAIN_ADMIN_TYPES:
        return {"error": "Not found"}, 404
    documents = Document.query.filter_by(

        sacrament_type=sacrament_type,

        active=True

    ).order_by(Document.person_name.asc()).all()



    return render_template(

        "folder.html",

        documents=documents,

        sacrament_type=sacrament_type

    )





@app.route("/upload", methods=["GET", "POST"])

def upload():

    if request.method == "POST":



        person_name = request.form.get("person_name")

        sacrament_type = request.form.get("sacrament_type")

        parish = request.form.get("parish")

        priest = request.form.get("priest")

        date_of_record = request.form.get("date_of_record")



        file = request.files.get("file")



        if not file:

            return "No file uploaded"



        folder = f"uploads/{sacrament_type}"

        physical_folder = backend_storage_path(folder)

        os.makedirs(physical_folder, exist_ok=True)



        safe_filename = secure_filename(file.filename)

        if not safe_filename:

            return "Invalid filename", 400

        filepath = f"{folder}/{safe_filename}"

        file.save(backend_storage_path(filepath))



        new_document = Document(

            person_name=person_name,

            sacrament_type=sacrament_type,

            parish=parish,

            priest=priest,

            date_of_record=date_of_record,

            filename=safe_filename,

            filepath=filepath,

            uploaded_by=getattr(g, "user_email", None) or "Admin"

        )



        db.session.add(new_document)

        db.session.commit()

        log = AuditLog(

            user="Admin",

            action=f"Uploaded {file.filename}",

            document_id=new_document.id

        )



        db.session.add(log)

        db.session.commit()



        return redirect("/dashboard")



    return render_template("upload.html")





@app.route("/request-baptismal", methods=["GET", "POST"])

def request_baptismal():

    if request.method == "POST":



        data = {

            "Church_Name": request.form.get("Church_Name"),

            "Church_Address": request.form.get("Church_Address"),

            "Contact_Information": request.form.get("Contact_Information"),

            "Full_Name": request.form.get("Full_Name"),

            "Fathers_fullName": request.form.get("Fathers_fullName"),

            "Mothers_fullName": request.form.get("Mothers_fullName"),

            "Date_birt": request.form.get("Date_birt"),

            "Place_birth": request.form.get("Place_birth"),

            "Name_church": request.form.get("Name_church"),

            "Date_of_Baptism": request.form.get("Date_of_Baptism"),

            "Name_of_Priest": request.form.get("Name_of_Priest"),

            "Church_Location": request.form.get("Church_Location"),

            "Name_of_Godfather": request.form.get("Name_of_Godfather"),

            "Name_of_Godmother": request.form.get("Name_of_Godmother")

        }



        os.makedirs(os.path.join(BACKEND_DIR, "generated"), exist_ok=True)



        doc = DocxTemplate(

            os.path.join(BACKEND_DIR, "templates", "certificates", "baptismal_template.docx")

        )



        doc.render(data)



        safe_name = data["Full_Name"].replace(" ", "_")



        output_filename = f"{safe_name}_Baptismal.docx"

        output_docx = os.path.join(BACKEND_DIR, "generated", output_filename)



        doc.save(output_docx)



        new_document = Document(

            person_name=data["Full_Name"],

            sacrament_type="baptismal",

            parish=data["Church_Name"],

            priest=data["Name_of_Priest"],

            date_of_record=data["Date_of_Baptism"],

            filename=output_filename,

            filepath=output_docx,

            uploaded_by="User Request"

        )



        db.session.add(new_document)

        db.session.commit()



        log = AuditLog(

            user="User Request",

            action=f"Generated baptismal certificate for {data['Full_Name']}",

            document_id=new_document.id

        )



        db.session.add(log)

        db.session.commit()



        return (

            "Certificate Generated and Saved to Archive!<br><br>"

            f"<a href='/generated/{output_filename}'>Download Certificate</a><br><br>"

            "<a href='/'>Back to Main Page</a>"

        )



    return render_template("request_baptismal.html")





@app.route("/search")

def search():

    query = request.args.get("query")



    results = []



    if query:

        results = Document.query.filter(

            Document.person_name.contains(query),

            Document.active == True,

            Document.sacrament_type.in_(MAIN_ADMIN_TYPES)

        ).all()



    return render_template("search.html", results=results)





@app.route("/delete/<int:id>")

def delete(id):

    document = Document.query.get(id)



    if document:

        document.active = False

        db.session.commit()



        log = AuditLog(

            user="Admin",

            action=f"Deleted document {id}",

            document_id=id

        )



        db.session.add(log)

        db.session.commit()



    return redirect("/dashboard")





@app.route("/generated/<filename>")

def download_generated(filename):

    return send_from_directory(

        os.path.join(BACKEND_DIR, "generated"),

        filename,

        as_attachment=True

    )





@app.route("/files/<path:filepath>")

def view_file(filepath):

    if not can_access_filepath(filepath):

        return {"error": "Forbidden"}, 403

    physical = readable_upload(filepath)
    if not os.path.isfile(physical):
        return {'error': 'File missing'}, 404
    return send_from_directory(os.path.dirname(physical), os.path.basename(physical), as_attachment=False, download_name=posixpath.basename(filepath))




# A completed, watermarked IFI template is the primary archive PDF.
# The original scan is retained separately in the existing metadata JSON,
# avoiding any change to the current SQLite schema.
ARCHIVE_TEMPLATE_TYPES = {'baptismal', 'confirmation', 'marriage'}
ARCHIVE_SOURCE_KEY = '_archive_original_scan'


def _archive_metadata(document):
    try:
        value = json.loads(document.extracted_metadata or '{}')
    except (TypeError, ValueError):
        value = {}
    return value if isinstance(value, dict) else {}


def _archive_original_scan(document):
    """Return the source scan path + name for new and legacy archives."""
    original = _archive_metadata(document).get(ARCHIVE_SOURCE_KEY)
    if isinstance(original, dict):
        path = normalize_path(original.get('path') or '')
        name = original.get('filename') or posixpath.basename(path)
        if path:
            return path, str(name)
    # Prior versions used Document.filepath for the uploaded scan.
    path = normalize_path(document.filepath)
    if not path.lower().endswith('.pdf') or not path.startswith('uploads/archive_filled/'):
        return path, document.filename or posixpath.basename(path)
    return None, None


def _archive_filled_pdf_path(document):
    import hashlib
    stable = (document.file_hash or '').strip()
    if not stable:
        source_path, _ = _archive_original_scan(document)
        material = f"{document.id}|{source_path}|{document.person_name}|{document.date_of_record}"
        stable = hashlib.sha256(material.encode('utf-8')).hexdigest()
    category = secure_filename(document.sacrament_type or 'document')
    return f"uploads/archive_filled/{document.id}_{stable[:12]}_{category}_DRAFT.pdf"


def _archive_is_filled_primary(document):
    return normalize_path(document.filepath) == _archive_filled_pdf_path(document)


def _save_archive_filled_pdf(document):
    """Atomically write a watermarked filled template PDF, never modify scan."""
    import tempfile
    import fitz

    if document.sacrament_type not in ARCHIVE_TEMPLATE_TYPES:
        raise TemplateNotConfiguredError('A filled template is not available for this document type.')

    relative_path = _archive_filled_pdf_path(document)
    target = backend_storage_path(relative_path)
    os.makedirs(os.path.dirname(target), exist_ok=True)

    pdf_buffer = BytesIO()
    generate_official_draft(None, document, pdf_buffer)
    with fitz.open(stream=pdf_buffer.getvalue(), filetype='pdf') as pdf:
        for page in pdf:
            page.insert_text(
                (26, 29), 'ARCHIVAL DRAFT - NOT AN ISSUED CERTIFICATE',
                fontsize=9, color=(0.85, 0.10, 0.10), overlay=True,
            )
        pdf_bytes = pdf.tobytes(garbage=3, deflate=True)

    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(mode='wb', dir=os.path.dirname(target), suffix='.pdf', delete=False) as temp:
            tmp_path = temp.name
            temp.write(pdf_bytes)
        os.replace(tmp_path, target)
    finally:
        if tmp_path and os.path.isfile(tmp_path):
            os.unlink(tmp_path)
    return relative_path


def _promote_archive_primary(document):
    """Only switch the primary file after the template PDF exists on disk."""
    if document.sacrament_type not in ARCHIVE_TEMPLATE_TYPES:
        raise TemplateNotConfiguredError('No official form template for this category.')
    if _archive_is_filled_primary(document):
        return document.filepath

    try:
        reviewed_fields = json.loads(document.record_data or '{}')
    except (TypeError, ValueError):
        reviewed_fields = {}
    if not isinstance(reviewed_fields, dict) or not reviewed_fields:
        raise TemplateDataError('No reviewed Official Form Data exists for this archive. Add verified fields before converting it.')

    scan_path, scan_filename = _archive_original_scan(document)
    if not scan_path or not scan_path.startswith(f'uploads/{document.sacrament_type}/'):
        raise TemplateDataError('Original source scan could not be identified. No archive data was changed.')
    if not os.path.isfile(readable_upload(scan_path)):
        raise TemplateDataError('Original source scan is missing. No archive data was changed.')

    filled_path = _save_archive_filled_pdf(document)
    private_uploads.preserve(filled_path, backend_storage_path(filled_path))
    if not os.path.isfile(backend_storage_path(filled_path)):
        raise TemplateDataError('Generated PDF was not saved. No archive data was changed.')
    metadata = _archive_metadata(document)
    metadata[ARCHIVE_SOURCE_KEY] = {'path': scan_path, 'filename': scan_filename}
    document.extracted_metadata = json.dumps(metadata, ensure_ascii=False)
    document.filepath = filled_path
    document.filename = posixpath.basename(filled_path)
    return filled_path


def _archive_file_links(document):
    if document.sacrament_type not in ARCHIVE_TEMPLATE_TYPES:
        return {}
    scan_path, scan_name = _archive_original_scan(document)
    return {
        'isFilledPrimary': _archive_is_filled_primary(document),
        'filledTemplateUrl': f'/api/backend/api/archive/documents/{document.id}/filled-template',
        'originalScanUrl': (
            f'/api/backend/api/archive/documents/{document.id}/original-scan'
            if scan_path else None
        ),
        'originalScanFilename': scan_name,
    }


@app.route('/api/archive/documents/<int:document_id>/original-scan', methods=['GET'])
def api_archive_original_scan(document_id):
    denied = require_roles('ADMIN', 'STAFF')
    if denied:
        return denied
    document = db.session.get(Document, document_id)
    if document is None or not document.active or document.sacrament_type not in MAIN_ADMIN_TYPES:
        return {'error': 'Archive record not found.'}, 404
    scan_path, scan_name = _archive_original_scan(document)
    if not scan_path or not scan_path.startswith(f'uploads/{document.sacrament_type}/'):
        return {'error': 'Original scan is unavailable.'}, 404
    if request.args.get("signed") == "1":
        url = private_uploads.signed_download(scan_path)
        if not url:
            return {"error": "The original scan is not in durable private storage."}, 503
        result = jsonify({"signedUrl": url, "expiresInSeconds": 60})
        result.headers["Cache-Control"] = "private, no-store"
        return result
    if not os.path.isfile(readable_upload(scan_path)):
        return {'error': 'Original scan file is missing.'}, 404
    response = send_file(readable_upload(scan_path), as_attachment=False, download_name=scan_name)
    response.headers['Cache-Control'] = 'no-store, private'
    return response


@app.route('/api/archive/documents/<int:document_id>/promote-filled-template', methods=['POST'])
def api_archive_promote_filled_template(document_id):
    """One-time, explicit migration of a legacy scanned-primary archive."""
    denied = require_roles('STAFF')
    if denied:
        return denied
    document = db.session.get(Document, document_id)
    if document is None or not document.active or document.sacrament_type not in MAIN_ADMIN_TYPES:
        return {'error': 'Archive record not found.'}, 404
    try:
        was_primary = _archive_is_filled_primary(document)
        relative_path = _promote_archive_primary(document)
        if not was_primary:
            db.session.add(AuditLog(
                user=getattr(g, 'user_email', None) or 'Admin',
                action=f'Promoted archive #{document.id} filled template to primary PDF (original scan retained)',
                document_id=document.id,
            ))
            db.session.commit()
        return {'message': 'Filled template is now the primary archive document.',
                'filepath': relative_path, 'isFilledPrimary': True}, 200
    except (TemplateDataError, TemplateNotConfiguredError) as exc:
        db.session.rollback()
        return {'error': str(exc)}, 400
    except Exception:
        db.session.rollback()
        app.logger.exception('Failed to promote archive #%s', document_id)
        return {'error': 'Cannot update archive primary document. Nothing was committed.'}, 500


@app.route('/api/archive/documents/<int:document_id>/filled-template', methods=['GET'])
def api_archive_filled_template(document_id):
    denied = require_roles('ADMIN', 'STAFF')
    if denied:
        return denied
    document = db.session.get(Document, document_id)
    if document is None or not document.active or document.sacrament_type not in MAIN_ADMIN_TYPES:
        return {'error': 'Archive record not found.'}, 404

    try:
        relative_path = _archive_filled_pdf_path(document)
        target = readable_upload(relative_path)
        if not os.path.isfile(target):
            _save_archive_filled_pdf(document)
        response = send_file(
            target,
            mimetype='application/pdf',
            as_attachment=False,
            download_name=f"{secure_filename(document.certificate_number or str(document.id))}_FILLED_DRAFT.pdf",
        )
        response.headers['Cache-Control'] = 'no-store, private'
        return response
    except (TemplateDataError, TemplateNotConfiguredError) as exc:
        return {'error': str(exc)}, 400
    except Exception:
        app.logger.exception('Archive filled-template generation failed for document %s', document_id)
        return {'error': 'Cannot generate filled form. Check backend logs and template assets.'}, 500


@app.route("/api/archive/ocr-preview", methods=["POST"])
def api_archive_ocr_preview():
    denied = require_roles("STAFF")
    if denied:
        return denied

    file = request.files.get("file")
    if not file or not file.filename:
        return {"error": "Choose a scanned PDF or image first."}, 400

    filename = secure_filename(file.filename)
    extension = os.path.splitext(filename)[1].lower()
    if extension not in {".pdf", ".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff"}:
        return {"error": "OCR supports PDF and common image files."}, 400
    if request.content_length and request.content_length > 15 * 1024 * 1024:
        return {"error": "OCR preview supports files up to 15 MB."}, 413

    category = (request.form.get("sacrament_type") or "").lower().strip()
    if category not in allowed_types_for_current_role():
        return {"error": "You cannot process this document category."}, 403

    preview_folder = os.path.join(UPLOAD_ROOT, "ocr_preview")
    os.makedirs(preview_folder, exist_ok=True)
    temp_path = os.path.join(preview_folder, f"preview_{datetime.utcnow().strftime('%Y%m%d%H%M%S%f')}{extension}")

    try:
        file.save(temp_path)
        text_value = extract_text_from_path(temp_path)
        # The scan's own wording decides the certificate type, not the open tab.
        detected = detect_certificate_type(text_value)
        if detected and detected != category and detected in allowed_types_for_current_role():
            category = detected
        parsed = parse_official_form_fields(text_value, category)
        # AI fills fields the label-based reader missed; Staff still review everything.
        parsed = ai_assist(text_value, parsed, category, log=app.logger.warning)
        return {
            "text": text_value[:30000],
            "suggestions": infer_archive_metadata_from_ocr(text_value),
            "recordData": parsed["recordData"],
            "archiveFields": parsed["archiveFields"],
            "warnings": parsed["warnings"],
            "aiUsed": parsed.get("aiUsed", False),
            "aiFilled": parsed.get("aiFilled", []),
            "sacramentType": category,
            "detectedType": detected,
        }, 200
    except RuntimeError as error:
        return {"error": str(error)}, 503
    finally:
        try:
            if os.path.isfile(temp_path):
                os.remove(temp_path)
        except OSError:
            pass


@app.route("/api/archive/template-preview", methods=["POST"])
def api_archive_template_preview():
    """Render a temporary filled draft from the in-progress archive form.

    No database write or official release occurs. The existing blank PNG is
    used as the background for a new, disposable preview PDF.
    """
    denied = require_roles("STAFF")
    if denied:
        return denied

    if request.content_length and request.content_length > 100 * 1024:
        return {"error": "Preview form data is too large."}, 413

    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return {"error": "Expected JSON form data."}, 400

    category = (payload.get("sacrament_type") or "").strip().lower() if isinstance(payload.get("sacrament_type"), str) else ""
    if category not in {"baptismal", "confirmation", "marriage"}:
        return {"error": "Select Baptismal, Confirmation, or Marriage."}, 400

    record_data = payload.get("record_data") or {}
    if not isinstance(record_data, dict):
        return {"error": "Official form data must be an object."}, 400
    if not record_data and not str(payload.get("person_name") or "").strip():
        return {"error": "Extract or enter the record details before previewing."}, 400

    source_document = SimpleNamespace(
        sacrament_type=category,
        person_name=str(payload.get("person_name") or "").strip()[:200],
        date_of_record=str(payload.get("date_of_record") or "").strip()[:40],
        record_data=record_data,
    )

    try:
        buffer = BytesIO()
        generate_official_draft(None, source_document, buffer)
        pdf_bytes = buffer.getvalue()

        # An unmistakable label prevents the transient preview being
        # confused with a verified, approved or signed certificate.
        import fitz
        with fitz.open(stream=pdf_bytes, filetype="pdf") as draft:
            for page in draft:
                page.insert_text(
                    (28, 30), "DRAFT PREVIEW - NOT AN OFFICIAL CERTIFICATE",
                    fontsize=9, color=(0.85, 0.12, 0.12), overlay=True,
                )
            pdf_bytes = draft.tobytes(garbage=3, deflate=True)

        result = send_file(
            BytesIO(pdf_bytes),
            mimetype="application/pdf",
            as_attachment=False,
            download_name=f"{category}_filled_template_PREVIEW.pdf",
        )
        result.headers["Cache-Control"] = "no-store, private"
        return result
    except (TemplateNotConfiguredError, TemplateDataError) as error:
        return {"error": str(error)}, 400
    except Exception:
        app.logger.exception("Official template preview failed")
        return {"error": "Could not generate the template preview. Check backend logs."}, 500


@app.route("/api/health")
def api_health():
    try:
        db.session.execute(text("SELECT 1"))
        return {
            "status": "ok",
            "database": "ok",
            "whisperLoaded": False,
        }, 200
    except Exception:
        app.logger.exception("Archive database health check failed")
        return {"status": "error", "error": "The parish service encountered an internal error. Check backend logs."}, 500


@app.route("/api/archive/upload", methods=["POST"])
def api_upload_document():

    denied = require_roles("STAFF")

    if denied:

        return denied

    if os.getenv("RENDER_SERVICE_ID") and not private_uploads.enabled():
        return {"error": "Durable private storage is required on Render. Configure a private Supabase bucket before saving documents."}, 503

    try:

        file = request.files.get("file")



        if not file:

            return {"error": "No file uploaded"}, 400



        person_name = request.form.get("person_name")

        sacrament_type = request.form.get("sacrament_type")

        parish = request.form.get("parish")

        priest = request.form.get("priest")

        date_of_record = request.form.get("date_of_record")
        book_number = (request.form.get("book_number") or "").strip() or None
        page_number = (request.form.get("page_number") or "").strip() or None

        document_type = request.form.get("document_type")
        run_ocr = (request.form.get("runOcr") or "").lower() in {"1", "true", "yes", "on"}
        record_data_raw = (request.form.get("record_data") or "").strip()
        record_data = {}
        if record_data_raw:
            try:
                parsed_record_data = json.loads(record_data_raw)
            except json.JSONDecodeError:
                return {"error": "Template record data is not valid JSON."}, 400
            if not isinstance(parsed_record_data, dict):
                return {"error": "Template record data must be a JSON object."}, 400
            record_data = parsed_record_data



        if not person_name or not sacrament_type:
            return {"error": "Person name and document type are required"}, 400
        person_name = person_name.strip()
        if not (2 <= len(person_name) <= 150 and any(c.isalpha() for c in person_name)
                and all(c.isalpha() or unicodedata.category(c).startswith("M")
                        or c in " .-'’" for c in person_name)):
            return {"error": "Record holder name must contain letters only, with spaces, hyphens, apostrophes or periods."}, 400
        if date_of_record:
            from datetime import date
            try:
                record_date = date.fromisoformat(date_of_record)
                if (record_date.isoformat() != date_of_record or
                        record_date > datetime.now(ZoneInfo("Asia/Manila")).date()):
                    raise ValueError()
            except ValueError:
                return {"error": "Choose a valid past archive date using the calendar."}, 400



        allowed_types = allowed_types_for_current_role()



        if sacrament_type not in allowed_types:

            return {"error": "Invalid document category"}, 400




        # The uploaded scan is evidence, not an executable or an arbitrary
        # user-controlled file. Check both extension and file signature.
        original_name = secure_filename(file.filename or "")
        extension = os.path.splitext(original_name)[1].lower()
        supported = {".pdf", ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp"}
        if extension not in supported:
            return {"error": "Upload a PDF or supported image scan."}, 400
        file.stream.seek(0, os.SEEK_END)
        scan_bytes = file.stream.tell()
        file.stream.seek(0)
        batch = request.form.get("batch_id")
        if batch:
            from uuid import UUID
            try:
                batch = str(UUID(batch))
            except ValueError:
                return {"error":"Invalid batch identifier"}, 400
            limits = archive_batch_limits()
            if extension not in limits["extensions"] or not 0 < scan_bytes <= limits["bytes"]:
                return {"error":"File type or size exceeds the batch limits."}, 400
            for scope, bucket, maximum in [("day", datetime.now(ZoneInfo("Asia/Manila")).date().isoformat(), limits["daily"]),
                                           ("batch", batch, limits["files"])]:
                reservation = db.session.execute(text("""INSERT INTO archive_batch_usage(user_id,scope,bucket,used)
                    VALUES(:uid,:scope,:bucket,1) ON CONFLICT(user_id,scope,bucket)
                    DO UPDATE SET used=archive_batch_usage.used+1 WHERE archive_batch_usage.used<:maximum
                    RETURNING used"""), {"uid":current_user_id(),"scope":scope,"bucket":bucket,"maximum":maximum}).first()
                if not reservation:
                    db.session.rollback()
                    return {"error": "Upload limit reached for this " + scope}, 429
        if scan_bytes <= 0 or scan_bytes > 15 * 1024 * 1024:
            return {"error": "The scanned file must be between 1 byte and 15 MB."}, 413
        signature = file.stream.read(12)
        file.stream.seek(0)
        signatures = {".pdf": signature.startswith(b"%PDF-"),
                      ".png": signature.startswith(b"\x89PNG\r\n\x1a\n"),
                      ".jpg": signature.startswith(b"\xff\xd8\xff"),
                      ".jpeg": signature.startswith(b"\xff\xd8\xff"),
                      ".tif": signature.startswith((b"II*\x00", b"MM\x00*")),
                      ".tiff": signature.startswith((b"II*\x00", b"MM\x00*")),
                      ".bmp": signature.startswith(b"BM")}
        if not signatures[extension]:
            return {"error": "File content does not match the selected scan type."}, 400
        if sacrament_type in ARCHIVE_TEMPLATE_TYPES and request.form.get("review_confirmed") != "true":
            return {"error": "Confirm that you reviewed all Official Form Data against the original scan before saving."}, 400

        file_hash = calculate_file_hash(file)



        duplicate_file = Document.query.filter_by(

            file_hash=file_hash,

            active=True

        ).first()



        if duplicate_file:

            return {

                "error": f"Duplicate file detected. This file already exists as {duplicate_file.certificate_number or 'Archive ID ' + str(duplicate_file.id)}."

            }, 409



        possible_duplicate = Document.query.filter(

            Document.active == True,

            Document.sacrament_type == sacrament_type,

            Document.person_name.ilike(person_name),

            Document.date_of_record == date_of_record

        ).first()



        if possible_duplicate:

            return {

                "error": f"Possible duplicate record found: {possible_duplicate.person_name} ({possible_duplicate.certificate_number or 'Archive ID ' + str(possible_duplicate.id)}). Please review the existing record first."

            }, 409



        prefix = PREFIX_MAP.get(sacrament_type, "DOC")

        year = date_of_record[:4] if date_of_record and len(date_of_record) >= 4 else datetime.utcnow().strftime("%Y")



        # Include inactive/recycled records so certificate numbers are never
        # reused after soft deletion. Count() on active records was unsafe.
        existing_numbers = db.session.query(Document.certificate_number).filter(
            Document.sacrament_type == sacrament_type,
            Document.certificate_number.like(f"{prefix}-{year}-%"),
        ).all()
        sequence = [int(match.group(1)) for (number,) in existing_numbers
                    if number and (match := re.fullmatch(
                        rf"{re.escape(prefix)}-{re.escape(year)}-(\d+)", number))]
        next_number = max(sequence, default=0) + 1
        certificate_number = f"{prefix}-{year}-{next_number:03d}"

        department = get_department(sacrament_type)



        relative_folder = f"uploads/{sacrament_type}"

        upload_folder = backend_storage_path(relative_folder)

        os.makedirs(upload_folder, exist_ok=True)



        filename = secure_filename(file.filename)

        if not filename:

            return {"error": "Invalid filename"}, 400

        # Store with a unique name: repeated uploads must never overwrite a
        # previously archived scan with the same filename.
        from uuid import uuid4
        stored_filename = f"{uuid4().hex}_{filename}"
        filepath = f"{relative_folder}/{stored_filename}"

        physical_filepath = backend_storage_path(filepath)

        file.save(physical_filepath)

        ocr_text = None
        extracted_metadata = None
        if run_ocr:
            try:
                ocr_text = extract_text_from_path(physical_filepath)
                extracted_metadata = json.dumps(
                    infer_archive_metadata_from_ocr(ocr_text),
                    ensure_ascii=False,
                )
            except RuntimeError as ocr_error:
                # Never claim OCR succeeded or upload an unreviewed document
                # when staff specifically requested machine extraction.
                if os.path.isfile(physical_filepath):
                    os.remove(physical_filepath)
                db.session.rollback()
                app.logger.warning("OCR unavailable for %s: %s", filename, ocr_error)
                return {"error": f"OCR unavailable: {ocr_error}. Disable OCR and enter reviewed fields manually if necessary."}, 503

        # Keep the object and index durable before committing its archive row.
        private_uploads.preserve(filepath, physical_filepath)

        new_document = Document(

            person_name=person_name,

            sacrament_type=sacrament_type,

            parish=parish,

            priest=priest,

            date_of_record=date_of_record,
            book_number=book_number,
            page_number=page_number,

            certificate_number=certificate_number,

            document_type=document_type,

            filename=filename,

            filepath=filepath,

            file_hash=file_hash,

            department=department,
            ocr_text=ocr_text,
            extracted_metadata=extracted_metadata,
            record_data=json.dumps(record_data, ensure_ascii=False) if record_data else None,

            uploaded_by=getattr(g, "user_email", None) or "Admin"

        )



        db.session.add(new_document)
        db.session.flush()  # Gives the record its archive ID before the commit.

        # Save the reviewed filled IFI template as the PRIMARY archive document.
        # The original scan is retained privately for verification and audits.
        if sacrament_type in ARCHIVE_TEMPLATE_TYPES:
            try:
                if not record_data:
                    raise TemplateDataError('Official Form Data is empty. Review or enter the extracted fields before saving.')
                _promote_archive_primary(new_document)
            except (TemplateDataError, TemplateNotConfiguredError) as exc:
                db.session.rollback()
                if os.path.isfile(physical_filepath):
                    os.remove(physical_filepath)
                return {'error': f'Could not save filled template: {exc}'}, 400
            except Exception:
                db.session.rollback()
                if os.path.isfile(physical_filepath):
                    os.remove(physical_filepath)
                app.logger.exception('Filled template generation failed during upload')
                return {'error': 'Could not generate filled template. Archive was not saved.'}, 500



        log = AuditLog(

            user=getattr(g, "user_email", None) or "Admin",

            action=f"Uploaded {sacrament_type} archive record: {person_name} ({certificate_number})",

            document_id=new_document.id

        )



        db.session.add(log)

        db.session.commit()



        return {

            "message": "Document uploaded successfully",

            "document": {

                "id": new_document.id,

                "personName": new_document.person_name,

                "sacramentType": new_document.sacrament_type,

                "certificateNumber": new_document.certificate_number,

                "department": new_document.department,

                "filename": new_document.filename,

                "filepath": new_document.filepath,
                **_archive_file_links(new_document),
                "ocrAvailable": bool(new_document.ocr_text),
                "ocrSuggestions": json.loads(new_document.extracted_metadata) if new_document.extracted_metadata else {},
                "recordData": json.loads(new_document.record_data) if new_document.record_data else {}

            }

        }, 201



    except Exception:
        db.session.rollback()
        app.logger.exception('Archive upload failed')
        return {'error': 'Archive upload failed; check backend logs.'}, 500



def archive_batch_limits():
    extensions = {".pdf", ".jpg", ".jpeg", ".png"}
    configured = os.environ.get("ARCHIVE_BATCH_TYPES", "pdf,jpg,jpeg,png").lower().split(",")
    return {"files":max(1,int(os.getenv("ARCHIVE_BATCH_FILES", "20"))),
            "bytes":min(15, max(1,int(os.getenv("ARCHIVE_BATCH_FILE_MB", "10"))))*1024*1024,
            "daily":max(1,int(os.getenv("ARCHIVE_BATCH_DAILY", "100"))),
            "extensions":sorted(extensions.intersection("." + ext.strip().lstrip(".") for ext in configured))}


@app.get("/api/archive/batch-limits")
def batch_limits():
    denied = require_roles("STAFF")
    return denied or archive_batch_limits()


@app.get("/api/archive/storage-status")
def api_archive_storage_status():
    denied = require_roles("ADMIN", "STAFF")
    if denied:
        return denied
    enabled = private_uploads.enabled()
    if not enabled:
        return {"durable": False, "message": "Private storage is disabled. Local Render files can disappear after restart."}, 200
    try:
        private_uploads.check_connection()
        return {"durable": True, "message": "A private bucket and its server-side storage connection are accessible. Verify upload and retrieval after restart."}, 200
    except Exception:
        app.logger.exception("Private storage preflight failed")
        return {"durable": False, "message": "Private storage configuration or bucket access failed."}, 503


@app.get("/api/archive/ocr-health")
def api_archive_ocr_health():
    denied = require_roles("ADMIN", "STAFF")
    if denied:
        return denied
    available = bool(find_tesseract_executable())
    return {"available": available, "aiAssist": ai_enabled(),
            "message": "OCR engine is installed." if available else
            "Tesseract is missing. Install it on the backend host or configure TESSERACT_CMD."}, 200


@app.route("/api/archive/stats")

def api_archive_stats():

    denied = require_roles("ADMIN", "STAFF")

    if denied:

        return denied



    allowed_types = allowed_types_for_current_role()

    base = Document.query.filter(

        Document.active == True,

        Document.sacrament_type.in_(allowed_types)

    )



    def count_type(name):

        if name not in allowed_types:

            return 0

        return Document.query.filter_by(active=True, sacrament_type=name).count()



    return {

        "totalRecords": base.count(),

        "baptismal": count_type("baptismal"),

        "marriage": count_type("marriage"),

        "confirmation": count_type("confirmation"),

        "generatedCertificates": Document.query.filter(

            Document.active == True,

            Document.sacrament_type.in_(allowed_types),

            Document.uploaded_by == "User Request"

        ).count()

    }





@app.route("/api/archive/documents")

def api_archive_documents():

    denied = require_roles("ADMIN", "STAFF")

    if denied:

        return denied



    allowed_types = allowed_types_for_current_role()



    query = Document.query.filter(Document.active.is_(True), Document.sacrament_type.in_(allowed_types))
    meta = {}
    if "page" in request.args:
        try:
            page = int(request.args["page"])
            if not 1 <= page <= 100000:
                raise ValueError()
        except ValueError:
            return {"error": "Invalid page"}, 400
        category = request.args.get("category")
        if category not in allowed_types:
            return {"error": "Forbidden category"}, 403
        counts = dict(query.with_entities(Document.sacrament_type, func.count(Document.id)).group_by(Document.sacrament_type).all())
        query = query.filter_by(sacrament_type=category)
        term = request.args.get("q", "").strip()[:160]
        if term:
            query = query.filter(db.or_(*(field.icontains(term, autoescape=True) for field in
                                         (Document.person_name, Document.filename, Document.certificate_number))))
        total = query.count()
        page_size = 10   # rows per page; matches Pager's pageSize
        pages = max(1, -(-total // page_size))
        page = min(page, pages)
        documents = (query.order_by(Document.person_name, Document.id)
                     .offset((page-1)*page_size).limit(page_size).all())
        meta = {"counts": counts, "page": page, "pages": pages, "total": total}
    else:
        documents = query.order_by(Document.person_name, Document.id).all()
    return {
        **meta,
        "documents": [

            {

                "id": d.id,

                "personName": d.person_name,

                "sacramentType": d.sacrament_type,

                "parish": d.parish,

                "priest": d.priest,

                "dateOfRecord": d.date_of_record,

                "certificateNumber": d.certificate_number,

                "documentType": d.document_type,

                "department": d.department,

                "filename": d.filename,

                "filepath": d.filepath,
                **_archive_file_links(d),

                "uploadedBy": d.uploaded_by,
                "ocrText": d.ocr_text,
                "ocrSuggestions": json.loads(d.extracted_metadata) if d.extracted_metadata else {},
                "recordData": json.loads(d.record_data) if d.record_data else {},

            }

            for d in documents

        ]

    }





@app.route("/api/archive/documents/<sacrament_type>")

def api_archive_documents_by_type(sacrament_type):

    denied = require_roles("ADMIN", "STAFF")

    if denied:

        return denied



    if sacrament_type not in allowed_types_for_current_role():

        return {"error": "Forbidden category"}, 403



    query = Document.query.filter_by(

        active=True,

        sacrament_type=sacrament_type

    )

    search_term = (request.args.get("q") or "").strip()

    if search_term:
        query = query.filter(
            Document.person_name.ilike(f"%{search_term}%")
        )

    documents = (
        query
        .order_by(Document.person_name.asc())
        .limit(25)
        .all()
    )



    return {

        "documents": [

            {

                "id": d.id,

                "personName": d.person_name,

                "sacramentType": d.sacrament_type,

                "parish": d.parish,

                "priest": d.priest,

                "dateOfRecord": d.date_of_record,

                "bookNumber": d.book_number,

                "pageNumber": d.page_number,

                "certificateNumber": d.certificate_number,

                "documentType": d.document_type,

                "filename": d.filename,

                "filepath": d.filepath,
                **_archive_file_links(d),

                "uploadedBy": d.uploaded_by,
                "ocrText": d.ocr_text,
                "ocrSuggestions": json.loads(d.extracted_metadata) if d.extracted_metadata else {},
                "recordData": json.loads(d.record_data) if d.record_data else {},

            }

            for d in documents

        ]

    }





@app.route("/api/office/audit-logs", methods=["GET"])
@app.route("/api/archive/audit-logs")

def api_audit_logs():

    denied = require_roles("ADMIN")

    if denied:

        return denied

    logs = AuditLog.query.filter(AuditLog.document_id.is_(None)).order_by(AuditLog.id.desc()).limit(20).all()



    return {

        "logs": [

            {

                "id": log.id,

                "user": log.user,

                "action": log.action,

                "documentId": log.document_id

            }

            for log in logs

        ]

    }



@app.get("/api/requests/<int:request_id>/identity-proof")
def read_identity_proof(request_id):
    denied = require_roles("STAFF")
    if denied:
        return denied
    record = db.session.get(CertificateRequest, request_id)
    if not record or not staff_can_access_request(record):
        return {"error":"Not found"}, 404
    row = db.session.execute(text("SELECT proof,proof_type FROM certificate_identity WHERE request_id=:id"), {"id":request_id}).first()
    if not row or not row.proof:
        return {"error":"Not found"}, 404
    response = send_file(BytesIO(bytes(row.proof)), mimetype=row.proof_type, as_attachment=True, download_name="identity-proof")
    response.headers["Cache-Control"] = "private, no-store"
    return response


@app.post("/api/internal/request-code")
def issue_request_code():
    from request_codes import issue
    if g.user_role != "REQUEST_CODE_MAILER" or not current_user_id() or not g.user_email:
        return {"error": "Verified parishioner required."}, 403
    code = issue(current_user_id(), g.user_email)
    if not code:
        return {"error":"Wait one minute before requesting another code."}, 429
    return {"code":code}, 200, {"Cache-Control":"no-store"}


LOOKUP_HOURLY_LIMIT, LOOKUP_DAILY_LIMIT = 10, 30


@app.route("/api/requests/<int:request_id>/lookup-suggestion", methods=["POST"])
def api_reject_lookup_suggestion(request_id):
    """Staff reject the record Find My Record suggested; audited. Accepting uses select-record."""
    denied = require_roles("STAFF")
    if denied:
        return denied
    cert_request = db.session.get(CertificateRequest, request_id)
    if not cert_request:
        return {"error": "Request not found."}, 404
    if not staff_can_access_request(cert_request):
        return {"error": "Forbidden"}, 403
    if (request.get_json(silent=True) or {}).get("decision") != "reject":
        return {"error": "Only rejecting a suggestion is supported here."}, 400
    identity = db.session.get(CertificateIdentity, request_id)
    fields = dict(identity.fields or {}) if identity else {}
    suggested = fields.get("suggestedDocumentId")
    if not suggested:
        return {"error": "This request has no suggested archive record."}, 409
    fields["suggestionDecision"] = "rejected"
    identity.fields = fields  # reassign so the JSON change is saved
    db.session.add(AuditLog(user=getattr(g, "user_email", None) or "Staff",
                            action=f"Rejected suggested archive record #{suggested} for request #{request_id}"))
    db.session.commit()
    return {"message": "Suggestion rejected. Search the archive manually.",
            "request": serialize_request(cert_request)}, 200


def _lookup_entry(kind, person, father, mother, extra):
    """Normalise request details into the matcher's input (no archive data)."""
    if kind == "marriage":
        return {"spouse1": person or "", "spouse2": extra.get("bride") or "",
                "date": extra.get("marriageDate"),
                "spouse1Father": extra.get("groomFather"), "spouse1Mother": extra.get("groomMother"),
                "spouse2Father": extra.get("brideFather"), "spouse2Mother": extra.get("brideMother")}
    return {"person": person or "", "father": father or "", "mother": mother or "",
            "date": extra.get("baptism") or extra.get("confirmation")}


def _run_lookup(kind, entry):
    documents = Document.query.filter(Document.sacrament_type == kind, Document.active.is_(True)).all()
    return find_record(kind, entry, documents)


def _lookup_fields(kind, entry):
    """Internal Staff hints stored with the request identity. Never record contents."""
    try:
        outcome, document_id, confidence = _run_lookup(kind, entry)
    except Exception:
        app.logger.exception("Archive lookup failed during request submission")
        return {"lookupOutcome": "unavailable"}
    fields = {"lookupOutcome": outcome, "lookupConfidence": f"{confidence:.2f}"}
    if document_id:
        fields["suggestedDocumentId"] = str(document_id)
    return fields


@app.route("/api/requests/archive-lookup", methods=["POST"])
def api_archive_lookup():
    """Find My Record, before a parishioner submits a request.

    Answers only found / multiple / none. Never returns names, dates, record
    IDs or files, and is limited per account to slow guessing.
    """
    denied = require_roles("USER")
    if denied:
        return denied
    data = request.get_json(silent=True) or {}
    kind = str(data.get("sacramentType") or "").strip().lower()
    if kind not in {"baptismal", "confirmation", "marriage"}:
        return {"error": "Choose baptismal, confirmation, or marriage certificate."}, 400
    clean = lambda key: " ".join(str(data.get(key) or "").split())
    person = clean("personName")
    if kind == "marriage":
        names = [person, clean("spouse2Name")]
        message = "Enter the full names of both spouses."
    else:
        names = [person, clean("fatherFullName"), clean("motherFullName")]
        message = "Enter the full name on the record, the father's full name and the mother's maiden name."
    if not all(valid_person_name(name) for name in names):
        return {"error": message}, 400
    try:
        approximate = approximate_date(data.get("date"))
    except ValueError as exc:
        return {"error": str(exc)}, 400
    if not approximate:
        return {"error": "Enter the year, or the month and year, of the sacrament."}, 400
    optional = {}
    for key in ("groomFather", "groomMother", "brideFather", "brideMother"):
        value = clean(key)
        if value and not valid_person_name(value):
            return {"error": "Parents' names may use letters, spaces, apostrophes, periods or hyphens only."}, 400
        optional[key] = value or None

    actor = getattr(g, "user_email", None) or f"user:{getattr(g, 'user_id', '')}"
    now = datetime.utcnow()
    try:
        recent = (db.session.query(func.count(AuditLog.id))
                  .filter(AuditLog.user == actor, AuditLog.action.like("Archive lookup%"))
                  .filter(AuditLog.created_at >= now - timedelta(hours=1)).scalar() or 0)
        today = (db.session.query(func.count(AuditLog.id))
                 .filter(AuditLog.user == actor, AuditLog.action.like("Archive lookup%"))
                 .filter(AuditLog.created_at >= now - timedelta(days=1)).scalar() or 0)
        if recent >= LOOKUP_HOURLY_LIMIT or today >= LOOKUP_DAILY_LIMIT:
            return {"error": "Too many searches. Please try again later or ask the parish office."}, 429
        extra = {"bride": names[1] if kind == "marriage" else None, "marriageDate": approximate,
                 "baptism": approximate, "confirmation": approximate, **optional}
        entry = _lookup_entry(kind, person, names[1] if kind != "marriage" else None,
                              names[2] if kind != "marriage" else None, extra)
        outcome, document_id, _confidence = _run_lookup(kind, entry)
        # Audit the fact and outcome only, never the names searched.
        db.session.add(AuditLog(user=actor, action=f"Archive lookup ({kind}): {outcome}"))
        db.session.commit()
    except Exception:
        db.session.rollback()
        app.logger.exception("Archive lookup failed")
        return {"error": "The archive search is unavailable right now. You may still send your request for Staff to search."}, 503
    result = {"outcome": outcome}
    if outcome == "found" and document_id:
        # A single confident match: show the certificate for viewing only.
        # Reduced size and watermarked; the stamped original is picked up
        # at the parish office.
        try:
            document = db.session.get(Document, document_id)
            if document and document.active:
                png = official_preview_png(document)
                result["preview"] = "data:image/png;base64," + base64.b64encode(png).decode("ascii")
        except Exception:
            app.logger.exception("Certificate preview failed for a lookup")
    return result, 200


@app.route("/api/requests/walk-in", methods=["POST"])
def api_create_walk_in_request():
    """Staff record a request from someone at the office, with no online account.

    Same table, fee, archive matching, payment and release steps as online
    requests. Never creates or edits a historical archive record.
    """
    denied = require_roles("STAFF")
    if denied:
        return denied
    fields, error = validate_walk_in(request.get_json(silent=True), allowed_types_for_current_role())
    if error:
        return {"error": error}, 400
    staff = getattr(g, "user_email", None)
    if not staff:
        return {"error": "Authenticated staff email required."}, 403
    try:
        base_fee = int(get_certificate_fees()[fields["sacrament_type"]])
        walk_in = CertificateRequest(
            requester_user_id=None, channel="walk_in", created_by_staff=staff,
            base_fee=base_fee, urgent_fee=0, total_fee=base_fee, is_urgent=False,
            payment_status="Unpaid", status="Pending", **fields,
        )
        db.session.add(walk_in)
        db.session.flush()
        db.session.add(AuditLog(
            user=staff,
            action=f"Recorded walk-in {fields['sacrament_type']} request #{walk_in.id} at the parish office",
        ))
        db.session.commit()
        return {"message": "Walk-in request recorded.", "request": serialize_request(walk_in)}, 201
    except (ProgrammingError, OperationalError):
        db.session.rollback()
        app.logger.exception("Walk-in request failed at the database layer")
        return {"error": "The walk-in request could not be saved. Ask the administrator to apply the request channel migration."}, 503
    except Exception:
        db.session.rollback()
        app.logger.exception("Walk-in request failed")
        return {"error": "The walk-in request could not be saved. Nothing was recorded."}, 500


@app.route("/api/requests", methods=["POST"])

def api_create_request():



    denied = require_roles("USER")



    if denied:

        return denied



    try:

        data = request.get_json() or {}



        user_id = current_user_id()



        if not user_id:

            return {

                "error": "Invalid authenticated user."

            }, 401



        requester_name = (

            getattr(g, "user_name", None)

            or ""

        ).strip()



        requester_email = (

            getattr(g, "user_email", None)

            or ""

        ).strip()



        contact_number = (

            getattr(g, "user_phone", None)

            or ""

        ).strip()







        sacrament_type = (

            data.get("sacramentType")

            or ""

        ).strip()



        person_name = (

            data.get("personName")

            or ""

        ).strip()



        purpose = (

            data.get("purpose")

            or ""

        ).strip()

        raw_record_date_hint = data.get("recordDateHint") or ""
        if not isinstance(raw_record_date_hint, str):
            return {"error": "Choose a valid record date from the calendar."}, 400
        record_date_hint = raw_record_date_hint.strip() or None
        if record_date_hint:
            from datetime import date, datetime
            from zoneinfo import ZoneInfo
            try:
                parsed_hint = date.fromisoformat(record_date_hint)
                if (parsed_hint.isoformat() != record_date_hint or
                        parsed_hint > datetime.now(ZoneInfo("Asia/Manila")).date()):
                    raise ValueError()
            except ValueError:
                return {"error": "Choose a valid past date from the calendar (YYYY-MM-DD)."}, 400
        record_details = (data.get("recordDetails") or "").strip()[:500] or None

        if data.get("isUrgent") is True:
            return {"error": "Urgent processing has been discontinued. Submit a regular request."}, 400
        is_urgent = False



        if not requester_name:

            return {

                "error":

                    "Your account profile is missing a name."

            }, 400



        if not (2 <= len(person_name) <= 150 and any(c.isalpha() for c in person_name)
                and all(c.isalpha() or unicodedata.category(c).startswith("M")
                        or c in " .-'’" for c in person_name)):
            return {"error": "Enter a valid name on record using letters, spaces, apostrophes, periods or hyphens."}, 400



        if not purpose:

            return {

                "error":

                    "Request purpose is required."

            }, 400



        if sacrament_type not in (

            MAIN_ADMIN_TYPES

        ):

            return {

                "error":

                    "Invalid request category."

            }, 400



        # Parent names belong to the requested sacramental record, not the
        # account holder. Marriage records do not require parent names. Treat unused client fields as non-authoritative.
        parents = {"motherFullName": None, "fatherFullName": None}
        if sacrament_type in {"baptismal", "confirmation"}:
            for key in ("motherFullName", "fatherFullName"):
                raw = data.get(key)
                name = " ".join(raw.split()) if isinstance(raw, str) else ""
                if not (2 <= len(name) <= 150 and any(c.isalpha() for c in name)
                        and all(c.isalpha() or unicodedata.category(c).startswith("M")
                                or c in " .-'’" for c in name)):
                    label = "Mother’s" if key == "motherFullName" else "Father’s"
                    return {"error": f"{label} full name of the person on the record must contain 2–150 characters using letters, spaces, apostrophes, periods or hyphens."}, 400
                parents[key] = name

        if os.getenv("PARISH_PORTAL_SETTINGS") == "enabled":
            options = db.session.scalar(text("SELECT choices FROM purpose_catalog WHERE category=:category"), {"category":sacrament_type})
            if not options or purpose.split(" | Notes:", 1)[0].strip() not in options:
                return {"error":"Choose a currently available request purpose."}, 400

        # Get the current certificate prices set by Main Admin
        published_fees = get_certificate_fees()

        # Use the price configured by Main Admin
        base_fee = published_fees[sacrament_type]

        urgent_fee = 0  # column kept for old rows; urgent processing is abolished

        # Store the quoted price for this request
        total_fee = base_fee



        claim_id = None
        if relative_claims_enabled() and (
            person_name.casefold() != requester_name.casefold() or data.get("claimId")
        ):
            raw = data.get("claimId")
            if not isinstance(raw, int) or isinstance(raw, bool) or not 0 < raw < 2147483648:
                return {"error": "Submit a relationship claim first, then enter its approved claim number."}, 400
            claim_id = db.session.scalar(text("""SELECT c.id FROM relationship_claim c JOIN document d ON d.id=c.document_id
                WHERE c.id=:id AND c.applicant_id=:uid AND c.status='approved' AND c.category=:category
                AND lower(trim(c.owner_name))=lower(trim(:name)) AND d.active"""),
                {"id":raw, "uid":user_id, "category":sacrament_type, "name":person_name})
            if not claim_id:
                return {"error":"An approved claim matching this account, owner and certificate is required."}, 403

        # The government ID the requester will present at pickup. Staff must match
        # it at the counter; only the last 4 characters and an HMAC are kept.
        id_claim, id_claim_error = recipient_verification.validate_claim(
            data.get("pickupIdType"), data.get("pickupIdNumber"))
        if id_claim_error:
            return {"error": id_claim_error}, 400
        identity = None
        proof = None
        if sacrament_type in MAIN_ADMIN_TYPES:
            from certificate_identity import validate_identity
            try:
                identity, proof = validate_identity(sacrament_type, data, person_name)
            except ValueError as exc:
                return {"error": str(exc)}, 400
            # A signed-in, email-verified parishioner is already authenticated.
            # Staff independently verify the archive match before approval/release.
            # Do not require a second email OTP merely to submit a request.
            sacrament_date = (identity.get("baptism") or identity.get("confirmation")
                              or identity.get("marriageDate"))
            record_date_hint = record_date_hint or sacrament_date
            # Re-run Find My Record on the server; the browser's earlier answer is
            # never trusted. Stored only for Staff; never shown to the parishioner.
            identity.update(_lookup_fields(sacrament_type, _lookup_entry(
                sacrament_type, person_name, parents.get("fatherFullName"),
                parents.get("motherFullName"), identity)))

        new_request = CertificateRequest(

            requester_user_id=user_id,



            requester_name=requester_name,



            requester_email=requester_email,



            contact_number=contact_number,



            mother_full_name=parents["motherFullName"],
            father_full_name=parents["fatherFullName"],



            sacrament_type=sacrament_type,



            person_name=person_name,



            purpose=purpose,

            record_date_hint=record_date_hint,
            record_details=record_details,

            is_urgent=is_urgent,



            base_fee=base_fee,



            urgent_fee=urgent_fee,



            total_fee=total_fee,



            payment_status="Unpaid",



            status="Pending",

        )



        db.session.add(new_request)
        db.session.flush()
        db.session.add(CertificateIdClaim(request_id=new_request.id, **id_claim))
        if identity is not None:
            db.session.flush()
            db.session.add(CertificateIdentity(request_id=new_request.id, fields=identity,
                proof=proof, proof_type=identity.get("proofType"), verified_email=requester_email))
            db.session.add(AuditLog(user=requester_email, action=f"Certificate identity details submitted for staff review, request #{new_request.id}"))
        if claim_id:
            db.session.flush()
            db.session.execute(text("INSERT INTO request_claim(request_id,claim_id) VALUES(:r,:c)"),
                               {"r":new_request.id,"c":claim_id})

        db.session.commit()



        priority_text = "regular"



        log = AuditLog(

            user=requester_name,



            action=(

                f"Submitted {priority_text} "

                f"{sacrament_type} request "

                f"for {person_name}"

            ),



            document_id=None,

        )



        db.session.add(log)

        db.session.commit()



        return {

            "message":

                "Request submitted successfully.",



            "request":

                serialize_request(

                    new_request

                ),

        }, 201



    except Exception as e:

        db.session.rollback()



        return {

            "error": "The parish service encountered an internal error. Check backend logs."}, 500





def _active_request_archive_cutoff():
    """Hide older requests in active queues without modifying records.

    A human operator chooses the cutoff from a read-only database snapshot.
    Request IDs remain immutable; new requests get higher IDs and remain
    visible. Setting 0 or removing the setting restores the full lists.
    """
    raw = os.getenv("PARISH_REQUEST_ARCHIVE_THROUGH_ID", "").strip()
    if not raw:
        return 0
    if not (raw.isascii() and raw.isdigit() and len(raw) <= 10):
        app.logger.error("Invalid PARISH_REQUEST_ARCHIVE_THROUGH_ID; request cutoff disabled.")
        return 0
    value = int(raw)
    if value > 2147483647:
        app.logger.error("PARISH_REQUEST_ARCHIVE_THROUGH_ID exceeds supported ID range; cutoff disabled.")
        return 0
    return value


def pickup_queue_rows():
    """Requests ready at the parish office, first ready = first served."""
    return db.session.execute(text("""
        SELECT r.id, COALESCE(MAX(h.changed_at), r.updated_at) AS ready_at
          FROM parish_private.certificate_request r
          LEFT JOIN parish_private.certificate_status_history h
            ON h.request_id = r.id AND h.status = 'Ready'
         WHERE r.status = 'Ready' AND r.sacrament_type IN ('baptismal', 'confirmation', 'marriage')
         GROUP BY r.id, r.updated_at
         ORDER BY ready_at, r.id
    """)).all()


def pickup_queue_positions():
    return {row.id: index for index, row in enumerate(pickup_queue_rows(), start=1)}


@app.route("/api/requests/pickup-queue", methods=["GET"])
def pickup_queue():
    denied = require_roles("STAFF", "ADMIN")
    if denied:
        return denied
    rows = pickup_queue_rows()
    ids = [row.id for row in rows]
    records = {r.id: r for r in CertificateRequest.query.filter(CertificateRequest.id.in_(ids)).all()} if ids else {}
    metadata = request_metadata(ids) if ids else {}
    queue = []
    for number, row in enumerate(rows, start=1):
        record = records.get(row.id)
        if not record:
            continue
        item = serialize_request(record, metadata)
        item["pickupQueueNumber"] = number
        item["readyAt"] = row.ready_at.isoformat() if row.ready_at else None
        queue.append(item)
    return {"queue": queue}, 200


@app.route("/api/requests", methods=["GET"])

def api_get_requests():
    cleanup = globals().get("purge_expired_id_photos")
    if cleanup and getattr(g, "user_role", None) == "STAFF":
        cleanup()  # rate-limited to every 30 minutes; never raises

    try:

        role = getattr(

            g,

            "user_role",

            None

        )



        priority = request.args.get(

            "priority"

        )



        if role == "USER":



            user_id = current_user_id()



            if not user_id:

                return {

                    "error":

                        "Invalid authenticated user."

                }, 401



            query = (

                CertificateRequest.query

                .filter_by(

                    requester_user_id=user_id,
                    history_hidden=False,

                )
                .filter(CertificateRequest.sacrament_type.in_(("baptismal", "confirmation", "marriage")))

            )



        elif role in {

            "STAFF",

        }:



            query = (

                CertificateRequest.query

                .filter(

                    CertificateRequest

                    .sacrament_type

                    .in_(

                        allowed_types_for_current_role()

                    )

                )

            )






        else:



            return {

                "error": "Forbidden"

            }, 403



        # Limit only the active queues. No payment, audit, archive, or PDF
        # record is changed. Filtering occurs BEFORE search/count/pagination.
        archive_through_id = _active_request_archive_cutoff()
        if archive_through_id:
            query = query.filter(CertificateRequest.id > archive_through_id)

        term = request.args.get("q", "").strip()
        if term and role != "USER":
            if len(term) > 150:
                return {"error": "Use a search term of at most 150 characters."}, 400
            query = query.filter(or_(*(column.icontains(term, autoescape=True) for column in (
                CertificateRequest.requester_name, CertificateRequest.person_name,
                CertificateRequest.mother_full_name, CertificateRequest.father_full_name))))

        if request.args.get("summary") == "counts":
            counts = query.with_entities(
                CertificateRequest.status, func.count(CertificateRequest.id)
            ).group_by(CertificateRequest.status).all()
            return {"pending": sum(n for status, n in counts if status == "Pending")}

        meta = {}
        if "page" in request.args:
            try:
                page = int(request.args["page"])
                if not 1 <= page <= 100000:
                    raise ValueError()
            except ValueError:
                return {"error": "Invalid page number"}, 400
            counts = dict(query.with_entities(CertificateRequest.status, func.count(CertificateRequest.id))
                          .group_by(CertificateRequest.status).all())
            status = request.args.get("status", "All")
            # Staff tabs: work still open, and transactions that are finished.
            group = {"Active": ("Pending", "Approved", "Ready"),
                     "Finished": ("Released", "Rejected", "Cancelled")}.get(status)
            if group:
                total = sum(counts.get(name, 0) for name in group)
            else:
                total = sum(counts.values()) if status == "All" else counts.get(status, 0)
            page_size = 10   # rows per page; matches Pager's pageSize
            pages = max(1, -(-total // page_size))
            page = min(page, pages)
            if group:
                query = query.filter(CertificateRequest.status.in_(group))
            elif status != "All":
                query = query.filter_by(status=status)
            newest = [CertificateRequest.id.desc()]
            if status in ("Finished", "Released", "Rejected", "Cancelled"):
                newest.insert(0, CertificateRequest.updated_at.desc())  # latest finished first
            rows = (query.order_by(*newest)
                    .offset((page-1)*page_size).limit(page_size).all())
            meta = {"page": page, "pages": pages, "counts": counts, "total": total}
        else:
            rows = query.order_by(CertificateRequest.id.desc()).all()
        metadata = request_metadata([row.id for row in rows])
        items = [serialize_request(row, metadata) for row in rows]
        try:
            queue = pickup_queue_positions()
            for item in items:
                if item.get("status") == "Ready":
                    item["pickupQueueNumber"] = queue.get(item["id"])
        except Exception:
            app.logger.exception("Pickup queue numbers unavailable")
        return {"requests": items, **meta}

    except Exception as e:



        return {

            "error": "The parish service encountered an internal error. Check backend logs."}, 500





@app.route("/api/requests/<int:request_id>/cancel", methods=["POST"])
def api_cancel_own_request(request_id):
    """Withdraw only an unpaid pending request; preserve all accounting history."""
    denied = require_roles("USER")
    if denied:
        return denied
    record = db.session.get(CertificateRequest, request_id)
    if record is None or record.requester_user_id != current_user_id():
        return {"error": "Request not found."}, 404
    if record.status != "Pending" or record.payment_status == "Paid" or record.payment_reference:
        return {"error": "Only pending, unpaid requests without an active checkout can be cancelled. Contact the parish office for others."}, 409
    record.status = "Cancelled"
    db.session.add(AuditLog(user=getattr(g, "user_email", "User"),
                            action=f"Parishioner cancelled pending request #{record.id}",
                            document_id=record.matched_document_id))
    db.session.commit()
    return {"message": "Request cancelled. It remains in the audit history.",
            "request": serialize_request(record)}, 200


@app.route("/api/requests/<int:request_id>/hide", methods=["POST"])
def api_hide_own_request(request_id):
    """Hide a terminal request in the user's UI, never delete the official record."""
    denied = require_roles("USER")
    if denied:
        return denied
    record = db.session.get(CertificateRequest, request_id)
    if record is None or record.requester_user_id != current_user_id():
        return {"error": "Request not found."}, 404
    if record.status not in {"Cancelled", "Released", "Rejected"}:
        return {"error": "Only cancelled, rejected or released requests can be hidden."}, 409
    if record.status == "Released" and record.payment_status != "Paid":
        return {"error": "Payment reconciliation required before hiding this request."}, 409
    record.history_hidden = True
    db.session.add(AuditLog(user=getattr(g, "user_email", "User"),
                            action=f"Parishioner hid request #{record.id} from personal history (record retained)",
                            document_id=record.matched_document_id))
    db.session.commit()
    return {"message": "Request hidden from your history. Parish records are retained."}, 200


@app.route("/api/requests/<int:request_id>", methods=["GET"])
def api_get_single_request(request_id):
    cert_request = db.session.get(CertificateRequest, request_id)

    if not cert_request:
        return {"error": "Request not found"}, 404

    role = getattr(g, "user_role", None)

    if role == "USER":
        user_id = current_user_id()

        if not user_id:
            return {"error": "Invalid authenticated user."}, 401

        if cert_request.requester_user_id != user_id:
            return {"error": "Forbidden"}, 403

    elif role in {"STAFF"}:
        if not staff_can_access_request(cert_request):
            return {"error": "Forbidden"}, 403

    else:
        return {"error": "Forbidden"}, 403

    return {
        "request": serialize_request(cert_request)
    }


@app.route("/api/requests/<int:request_id>/demo-pay", methods=["POST"])
def api_demo_pay_request(request_id):
    # Intentionally retained as a revoked endpoint for older clients.
    return {"error": "Legacy demo payments are disabled. Use verified PayMongo Checkout."}, 410


@app.route("/api/requests/<int:request_id>/status", methods=["PATCH"])
def api_update_request_status(request_id):
    denied = require_roles("STAFF")

    if denied:
        return denied

    try:
        cert_request = db.session.get(CertificateRequest, request_id)

        if not cert_request:
            return {"error": "Request not found"}, 404

        if not staff_can_access_request(cert_request):
            return {"error": "Forbidden"}, 403

        if (request.content_type or "").startswith("multipart/form-data"):
            # Record pickup sends its fields with the proof-of-pickup file.
            data = {key: request.form.get(key) for key in
                    ("status", "remarks", "releasedToName", "releasedToRelationship", "releaseNotes")}
            data["idChecked"] = request.form.get("idChecked") == "true"
        else:
            data = request.get_json(silent=True) or {}
        status = data.get("status")
        remarks = data.get("remarks")

        allowed_statuses = {"Approved", "Rejected", "Ready", "Released"}

        if status not in allowed_statuses:
            return {"error": "Invalid status transition"}, 400

        current_status = cert_request.status or "Pending"

        allowed_transitions = {
            "Pending": {"Approved", "Rejected"},
            "Approved": {"Ready", "Rejected"},
            "Ready": {"Released"},
            "Rejected": set(),
            "Released": set(),
        }

        if status not in allowed_transitions.get(current_status, set()):
            return {
                "error": f"Cannot change request from {current_status} to {status}."
            }, 400

        if status == "Approved" and not cert_request.matched_document_id:
            return {
                "error": "Select and verify the matching archive record before approving this request."
            }, 400
        if status == "Approved" and _id_document_required(cert_request):
            current_id = _latest_id_document(cert_request.id)
            if not current_id or current_id.review_status != "Accepted":
                return {"error": "Review and accept the requester's uploaded ID before approving this request."}, 409

        if status == "Rejected" and cert_request.payment_status == "Paid":
            return {
                "error": "A paid request cannot be rejected without a verified refund process."
            }, 400

        if status == "Released":
            if _payment_is_test_only(cert_request):
                return {"error": "Test-mode payment cannot authorize a production certificate release."}, 409
            if cert_request.payment_status != "Paid" or cert_request.payment_method not in {"CASH", "PAYMONGO_LIVE", "QRPH_VERIFIED", "PAYPAL_LIVE"}:
                return {
                    "error": "Official release requires a verified real cash receipt or live payment."
                }, 409

            if _open_fraud_report(cert_request.id):
                return {"error": "This request has an open fraud report. The Main Administrator must resolve it first."}, 409
            verification = _recent_passed_verification(cert_request.id)
            if not verification:
                return {"error": "Verify the recipient's government ID first. Release needs a passed check from the last "
                                 f"{recipient_verification.VERIFICATION_VALID_MINUTES} minutes."}, 409
            # The recipient comes from the verified ID, not from free text.
            data["releasedToName"] = verification.name_on_id
            data["releasedToRelationship"] = verification.recipient_role
            data["idChecked"] = True
            release_record, release_error = _physical_release_record(cert_request, data)
            if release_error:
                return {"error": release_error}, 400
            release_record.notes = (f"Verified {verification.id_type} ending {verification.id_last4} "
                                    f"(check #{verification.id})")
            proof_error = _save_pickup_proof(cert_request, request.files.get("proof"))
            if proof_error:
                db.session.rollback()
                return {"error": proof_error}, 400

        if status == "Ready" and not cert_request.matched_document_id:
            return {"error": "Verify the archive record before marking it ready for pickup."}, 400

        cert_request.status = status

        if remarks is not None:
            cert_request.remarks = remarks
        elif status == "Ready":
            cert_request.remarks = ("Your stamped certificate is ready for pickup at the parish office. "
                                    "Bring a valid ID" + ("." if cert_request.payment_status == "Paid"
                                                          else " and pay the fee at the office."))

        action = f"Updated request #{cert_request.id} status to {status}"
        if status == "Released":
            db.session.add(release_record)
            action = (f"Released request #{cert_request.id} at the parish office to "
                      f"{release_record.released_to_relationship.lower()}; ID verified (check #{verification.id}); "
                      "proof of pickup uploaded")
        log = AuditLog(
            user=getattr(g, "user_email", None) or "Admin",
            action=action,
            document_id=cert_request.matched_document_id,
        )

        db.session.add(log)
        db.session.commit()

        return {
            "message": "Request status updated successfully.",
            "request": serialize_request(cert_request),
        }, 200

    except (ProgrammingError, OperationalError):
        # Almost always: deploy/migrations/20261130_certificate_release.sql not applied.
        db.session.rollback()
        app.logger.exception("Status update failed at the database layer")
        return {"error": "The release record could not be saved. Ask the administrator to apply the certificate release migration. Nothing was changed."}, 503
    except Exception as e:
        db.session.rollback()
        return {"error": "The parish service encountered an internal error. Check backend logs."}, 500


RELEASE_RELATIONSHIPS = ("Requester", "Authorized representative", "Parent or guardian")
PICKUP_PROOF_MAX_BYTES = 10 * 1024 * 1024
PICKUP_PROOF_TYPES = {".jpg": "image/jpeg", ".png": "image/png", ".pdf": "application/pdf"}


def _pickup_proof_relative(request_id, extension):
    return f"uploads/releases/request_{int(request_id)}/pickup_proof{extension}"


def _save_pickup_proof(cert_request, file):
    """Store the photo/scan of the signed claim slip or the recipient's ID that
    Staff attach when recording the pickup. Returns an error message or None."""
    if not file or not file.filename:
        return "Upload a photo or scan of the signed claim slip or the recipient's ID before recording the pickup."
    extension = os.path.splitext(secure_filename(file.filename))[1].lower()
    extension = ".jpg" if extension == ".jpeg" else extension
    if extension not in PICKUP_PROOF_TYPES:
        return "Proof of pickup must be a JPG, PNG or PDF file."
    data = file.read(PICKUP_PROOF_MAX_BYTES + 1)
    if not data:
        return "The proof of pickup file is empty."
    if len(data) > PICKUP_PROOF_MAX_BYTES:
        return "Proof of pickup must be 10 MB or smaller."
    if not document_matches(extension, data[:16]):
        return "The proof of pickup file is not a real JPG, PNG or PDF."
    relative = _pickup_proof_relative(cert_request.id, extension)
    physical = backend_storage_path(relative)
    os.makedirs(os.path.dirname(physical), exist_ok=True)
    with open(physical, "wb") as out:
        out.write(data)
    private_uploads.preserve(relative, physical)
    return None


def _pickup_proof_path(request_id):
    for extension in PICKUP_PROOF_TYPES:
        relative = _pickup_proof_relative(request_id, extension)
        if private_uploads.enabled():
            found = db.session.execute(text("SELECT 1 FROM parish_private.upload_object WHERE logical_path=:p"),
                                       {"p": relative}).first()
        else:
            found = os.path.isfile(backend_storage_path(relative))
        if found:
            return relative
    return None


def _valid_person_name(name):
    """Same rule as names on requests: letters, spaces, . - ' only."""
    return (2 <= len(name) <= 150 and any(c.isalpha() for c in name)
            and all(c.isalpha() or unicodedata.category(c).startswith("M")
                    or c in " .-'’" for c in name))


def _physical_release_record(cert_request, data):
    """Validate who physically received the signed, dry-sealed certificate.

    Returns (CertificateRelease, None) or (None, error message). Nothing is
    invented: every field comes from the Staff member at the counter.
    """
    name = " ".join(str(data.get("releasedToName") or "").split())
    relationship = str(data.get("releasedToRelationship") or "").strip()
    notes = str(data.get("releaseNotes") or "").strip()
    if not _valid_person_name(name):
        return None, "Enter the full name of the person who received the certificate."
    if relationship not in RELEASE_RELATIONSHIPS:
        return None, "Choose who received the certificate: requester, authorized representative, or parent or guardian."
    if data.get("idChecked") is not True:
        return None, "Check the recipient's ID before releasing the certificate."
    if len(notes) > 500:
        return None, "Release notes must be 500 characters or fewer."
    actor = getattr(g, "user_email", None) or f"user:{getattr(g, 'user_id', '')}"
    return CertificateRelease(
        request_id=cert_request.id,
        released_to_name=name,
        released_to_relationship=relationship,
        id_checked=True,
        notes=notes or None,
        released_by=actor,
    ), None


def _open_fraud_report(request_id):
    return db.session.query(CertificateFraudReport.id).filter_by(request_id=request_id, status="Open").first() is not None


def _recent_passed_verification(request_id):
    from datetime import datetime, timedelta, timezone
    since = datetime.now(timezone.utc) - timedelta(minutes=recipient_verification.VERIFICATION_VALID_MINUTES)
    # Only the LATEST check counts: a failed check after a pass locks release again.
    row = (db.session.query(CertificateReleaseVerification).filter_by(request_id=request_id)
           .order_by(CertificateReleaseVerification.id.desc()).first())
    if not row or not row.passed or not row.verified_at:
        return None
    verified_at = row.verified_at if row.verified_at.tzinfo else row.verified_at.replace(tzinfo=timezone.utc)
    return row if verified_at >= since else None


def _iso(value):
    return value.isoformat() if value else None


def _verification_json(row):
    return {"id": row.id, "passed": row.passed, "checks": row.checks, "recipientRole": row.recipient_role,
            "nameOnId": row.name_on_id, "idType": row.id_type, "idLast4": row.id_last4,
            "verifiedBy": row.verified_by, "verifiedAt": _iso(row.verified_at)}


def _fraud_json(row):
    return {"id": row.id, "requestId": row.request_id, "reason": row.reason, "details": row.details,
            "reportedBy": row.reported_by, "reportedAt": _iso(row.reported_at), "status": row.status,
            "resolution": row.resolution, "resolvedBy": row.resolved_by, "resolvedAt": _iso(row.resolved_at)}


def _staff_request_or_error(request_id):
    cert_request = db.session.get(CertificateRequest, request_id)
    if not cert_request:
        return None, ({"error": "Request not found."}, 404)
    if g.user_role == "STAFF" and not staff_can_access_request(cert_request):
        return None, ({"error": "Forbidden"}, 403)
    return cert_request, None


@app.route("/api/requests/<int:request_id>/verification", methods=["GET"])
def api_request_verification(request_id):
    """What Staff need at the counter: the registered ID (type and last 4 only),
    recent checks, fraud reports and whether release is unlocked."""
    denied = require_roles("STAFF")
    if denied:
        return denied
    cert_request, error = _staff_request_or_error(request_id)
    if error:
        return error
    claim = _registered_id(request_id)
    accepted = _latest_id_document(request_id)
    accepted = accepted if accepted and accepted.review_status == "Accepted" else None
    checks = (db.session.query(CertificateReleaseVerification).filter_by(request_id=request_id)
              .order_by(CertificateReleaseVerification.verified_at.desc()).limit(10).all())
    reports = (db.session.query(CertificateFraudReport).filter_by(request_id=request_id)
               .order_by(CertificateFraudReport.reported_at.desc()).all())
    unlocked = _recent_passed_verification(request_id)
    return {
        "requesterName": cert_request.requester_name,
        "registeredId": {"idType": claim["id_type"], "idLast4": claim["id_last4"]} if claim else None,
        "acceptedId": ({"documentId": accepted.id, "idType": accepted.id_type, "idLast4": accepted.id_last4,
                        "nameOnId": accepted.name_on_id, "idExpiry": accepted.id_expiry.isoformat() if accepted.id_expiry else None,
                        "hasPhoto": bool(accepted.photo_path)} if accepted else None),
        "acceptedIds": [{"name": k, "expires": bool(v.get("expires")), "philsys": bool(v.get("philsys"))}
                        for k, v in recipient_verification.ACCEPTED_IDS.items()],
        "philsysResults": list(recipient_verification.PHILSYS_RESULTS),
        "checks": [_verification_json(r) for r in checks],
        "fraudReports": [_fraud_json(r) for r in reports],
        "releaseUnlockedBy": unlocked.id if unlocked else None,
    }, 200


@app.route("/api/requests/<int:request_id>/verify-recipient", methods=["POST"])
def api_verify_recipient(request_id):
    """Check the presented government ID against the request. Every attempt is
    stored (append-only) with who checked it; only a passed check unlocks release."""
    denied = require_roles("STAFF")
    if denied:
        return denied
    from datetime import date as _date
    cert_request, error = _staff_request_or_error(request_id)
    if error:
        return error
    if cert_request.status != "Ready":
        return {"error": "Only requests that are Ready for pickup can be verified."}, 409
    if _open_fraud_report(request_id):
        return {"error": "This request has an open fraud report. The Main Administrator must resolve it first."}, 409
    data = request.get_json(silent=True) or {}
    role = str(data.get("recipientRole") or "")
    name_on_id = " ".join(str(data.get("nameOnId") or "").split())
    id_type = str(data.get("idType") or "")
    if not _valid_person_name(name_on_id):
        return {"error": "Enter the full name exactly as printed on the ID."}, 400
    if id_type not in recipient_verification.ACCEPTED_IDS:
        return {"error": "Choose an accepted government ID."}, 400
    if role not in recipient_verification.RECIPIENT_ROLES:
        return {"error": "Choose who is collecting the certificate."}, 400
    expiry = None
    if data.get("idExpiry"):
        try:
            expiry = _date.fromisoformat(str(data["idExpiry"]))
        except ValueError:
            return {"error": "Enter the ID's expiry date from the calendar."}, 400
    philsys = data.get("philsysResult")
    if philsys is not None and philsys not in recipient_verification.PHILSYS_RESULTS:
        return {"error": "Choose the result PhilSys Check showed."}, 400
    claim = _registered_id(request_id)
    from zoneinfo import ZoneInfo
    from datetime import datetime as _datetime
    passed, checks = recipient_verification.evaluate(
        role=role, name_on_id=name_on_id, id_type=id_type, id_number=data.get("idNumber"),
        id_expiry=expiry, philsys_result=philsys, requester_name=cert_request.requester_name, claim=claim,
        requester_id_number=data.get("requesterIdNumber"),
        authorization_letter=data.get("authorizationLetter") is True,
        today=_datetime.now(ZoneInfo("Asia/Manila")).date())
    normalized = recipient_verification.normalize_id_number(data.get("idNumber"))
    actor = getattr(g, "user_email", None) or f"user:{getattr(g, 'user_id', '')}"
    row = CertificateReleaseVerification(
        request_id=request_id, recipient_role=role, name_on_id=name_on_id, id_type=id_type,
        id_last4=(normalized[-4:] if normalized else "0000"), id_expiry=expiry, philsys_result=philsys,
        passed=passed, checks=checks, verified_by=actor)
    db.session.add(row)
    failed = [c["check"] for c in checks if not c["ok"]]
    db.session.add(AuditLog(user=actor, action=(
        f"Recipient ID check for request #{request_id}: " + ("PASSED" if passed else "FAILED (" + ", ".join(failed) + ")")
        + f"; {id_type} ending {row.id_last4}; collected by {role.lower()}")))
    db.session.commit()
    return {"ok": True, **_verification_json(row)}, 200


FRAUD_REASONS = ("ID does not match the request", "Suspected fake or altered ID", "Person does not match the ID photo",
                 "Representative without valid authorization", "Other suspicious behavior")


@app.route("/api/requests/<int:request_id>/fraud-report", methods=["POST"])
def api_report_fraud(request_id):
    """Staff report suspected fraud at pickup. The request cannot be released
    until the Main Administrator resolves the report."""
    denied = require_roles("STAFF")
    if denied:
        return denied
    cert_request, error = _staff_request_or_error(request_id)
    if error:
        return error
    data = request.get_json(silent=True) or {}
    reason = str(data.get("reason") or "")
    details = " ".join(str(data.get("details") or "").split())
    if reason not in FRAUD_REASONS:
        return {"error": "Choose what happened."}, 400
    if not 10 <= len(details) <= 1000:
        return {"error": "Describe what happened in 10 to 1,000 characters (what was presented, what did not match)."}, 400
    if _open_fraud_report(request_id):
        return {"error": "This request already has an open fraud report."}, 409
    actor = getattr(g, "user_email", None) or f"user:{getattr(g, 'user_id', '')}"
    row = CertificateFraudReport(request_id=request_id, reason=reason, details=details, reported_by=actor)
    db.session.add(row)
    db.session.add(AuditLog(user=actor, action=f"Suspected fraud reported for request #{request_id}: {reason}"))
    db.session.commit()
    app.logger.warning("Suspected fraud reported for request %s by %s: %s", request_id, actor, reason)
    return {"ok": True, "report": _fraud_json(row)}, 201


def _is_main_admin():
    """Main Administrator: decided by the website proxy (x-user-main-admin, sent only
    with the internal key) or, if this API service also has it, PARISH_SUPER_ADMIN_ID."""
    if g.user_role != "ADMIN":
        return False
    if request.headers.get("X-User-Main-Admin") == "1":
        return True
    configured = os.environ.get("PARISH_SUPER_ADMIN_ID", "")
    return bool(configured) and str(g.user_id) == configured


@app.route("/api/fraud-reports", methods=["GET"])
def api_fraud_reports():
    denied = require_roles("ADMIN")
    if denied:
        return denied
    if not _is_main_admin():
        return {"error": "Only the Main Administrator reviews fraud reports."}, 403
    rows = (db.session.query(CertificateFraudReport)
            .order_by((CertificateFraudReport.status == "Open").desc(), CertificateFraudReport.reported_at.desc())
            .limit(200).all())
    return {"reports": [_fraud_json(r) for r in rows]}, 200


@app.route("/api/fraud-reports/<int:report_id>", methods=["PATCH"])
def api_resolve_fraud_report(report_id):
    denied = require_roles("ADMIN")
    if denied:
        return denied
    if not _is_main_admin():
        return {"error": "Only the Main Administrator resolves fraud reports."}, 403
    from datetime import datetime, timezone
    row = db.session.get(CertificateFraudReport, report_id)
    if not row:
        return {"error": "Report not found."}, 404
    if row.status != "Open":
        return {"error": "This report is already resolved."}, 409
    resolution = " ".join(str((request.get_json(silent=True) or {}).get("resolution") or "").split())
    if not 10 <= len(resolution) <= 1000:
        return {"error": "Write the outcome in 10 to 1,000 characters (e.g. reported to barangay/police, false alarm)."}, 400
    actor = getattr(g, "user_email", None) or f"user:{getattr(g, 'user_id', '')}"
    row.status, row.resolution, row.resolved_by = "Resolved", resolution, actor
    row.resolved_at = datetime.now(timezone.utc)
    db.session.add(AuditLog(user=actor, action=f"Resolved fraud report #{row.id} for request #{row.request_id}"))
    db.session.commit()
    return {"ok": True, "report": _fraud_json(row)}, 200

# ---------------------------------------------------------------------------
# Uploaded government ID (combined check, 25 Dec 2026): the parishioner uploads
# an ID photo, the system reads it, Staff review it (blurred; each reveal logged)
# before approval, the counter check matches it, and the photo is deleted 7 days
# after the request is released or rejected.
# ---------------------------------------------------------------------------
ID_UPLOAD_SINCE = datetime(2026, 12, 25, tzinfo=timezone.utc)
ID_PHOTO_MAX_BYTES = 8 * 1024 * 1024
ID_PHOTO_RETENTION_DAYS = 7
ID_REJECT_REASONS = ("Photo is blurry or cut off", "ID is expired", "Name does not match the request",
                     "Not an accepted government ID", "ID looks altered or suspicious", "Other")
_last_id_purge = {"at": None}


def _id_document_required(cert_request):
    """New online requests need an accepted uploaded ID; walk-ins and older requests do not."""
    if (cert_request.channel or "online") != "online":
        return False
    created = cert_request.created_at
    if created is None:
        return False
    created = created if created.tzinfo else created.replace(tzinfo=timezone.utc)
    return created >= ID_UPLOAD_SINCE


def _latest_id_document(request_id):
    return (db.session.query(CertificateIdDocument).filter_by(request_id=request_id)
            .order_by(CertificateIdDocument.uploaded_at.desc(), CertificateIdDocument.id.desc()).first())


def _registered_id(request_id):
    """The ID the counter check matches: the accepted uploaded ID, else the ID
    typed when requesting (requests from 23-24 Dec), else None."""
    doc = _latest_id_document(request_id)
    if doc and doc.review_status == "Accepted":
        return {"id_type": doc.id_type, "id_last4": doc.id_last4, "id_hash": doc.id_hash}
    claim = db.session.get(CertificateIdClaim, request_id)
    if claim:
        return {"id_type": claim.id_type, "id_last4": claim.id_last4, "id_hash": claim.id_hash}
    return None


def _id_photo_relative(request_id):
    return f"uploads/releases/request_{int(request_id)}/id_{uuid.uuid4().hex}.jpg"


def _store_id_photo(request_id, file):
    """Validate, re-encode (max 1600 px JPEG, no EXIF/location) and store privately.
    Returns (relative_path, error)."""
    from io import BytesIO
    from PIL import Image, ImageOps
    if not file or not file.filename:
        return None, "Upload a clear photo of the front of your ID."
    extension = os.path.splitext(secure_filename(file.filename))[1].lower()
    extension = ".jpg" if extension == ".jpeg" else extension
    if extension not in (".jpg", ".png"):
        return None, "The ID photo must be a JPG or PNG image."
    data = file.read(ID_PHOTO_MAX_BYTES + 1)
    if not data or len(data) > ID_PHOTO_MAX_BYTES:
        return None, "The ID photo must be 8 MB or smaller."
    if not document_matches(extension, data[:16]):
        return None, "The file is not a real JPG or PNG image."
    try:
        image = Image.open(BytesIO(data))
        image = ImageOps.exif_transpose(image).convert("RGB")
        image.thumbnail((1600, 1600))
    except Exception:
        return None, "The ID photo could not be opened. Take a new photo and try again."
    relative = _id_photo_relative(request_id)
    physical = backend_storage_path(relative)
    os.makedirs(os.path.dirname(physical), exist_ok=True)
    image.save(physical, "JPEG", quality=85)  # saving without exif= drops EXIF, including GPS
    private_uploads.preserve(relative, physical)
    return relative, None


def _id_document_json(doc, staff=False, requester_name=None):
    data = {"id": doc.id, "idType": doc.id_type, "idLast4": doc.id_last4,
            "reviewStatus": doc.review_status, "reviewReason": doc.review_reason,
            "uploadedAt": _iso(doc.uploaded_at), "photoDeleted": doc.photo_deleted_at is not None}
    if staff:
        from zoneinfo import ZoneInfo
        today = datetime.now(ZoneInfo("Asia/Manila")).date()
        score = name_score(doc.name_on_id, requester_name or "")
        data.update({
            "nameOnId": doc.name_on_id, "idExpiry": doc.id_expiry.isoformat() if doc.id_expiry else None,
            "expired": bool(doc.id_expiry and doc.id_expiry < today),
            "nameMatchesRequester": score >= recipient_verification.NAME_MATCH_THRESHOLD,
            "uploadedBy": doc.uploaded_by, "reviewedBy": doc.reviewed_by, "reviewedAt": _iso(doc.reviewed_at),
            "hasPhoto": bool(doc.photo_path),
            "viewedBy": [{"by": v.viewed_by, "at": _iso(v.viewed_at), "purpose": v.purpose} for v in
                         db.session.query(CertificateIdPhotoView).filter_by(document_id=doc.id)
                         .order_by(CertificateIdPhotoView.viewed_at.desc()).limit(10)],
        })
    return data


def purge_expired_id_photos(force=False):
    """Delete ID photos 7 days after the request was released or rejected, or the
    ID itself was rejected. Runs at most every 30 minutes, from Staff list loads."""
    now = datetime.now(timezone.utc)
    last = _last_id_purge["at"]
    if not force and last and now - last < timedelta(minutes=30):
        return 0
    _last_id_purge["at"] = now
    cutoff = now - timedelta(days=ID_PHOTO_RETENTION_DAYS)
    try:
        rows = (db.session.query(CertificateIdDocument, CertificateRequest)
                .join(CertificateRequest, CertificateRequest.id == CertificateIdDocument.request_id)
                .filter(CertificateIdDocument.photo_path.isnot(None)).all())
    except Exception as ex:  # never block the page that triggered the cleanup
        db.session.rollback()
        app.logger.warning("ID photo cleanup skipped: %s", type(ex).__name__)
        return 0
    removed = 0
    for doc, cert in rows:
        reviewed = doc.reviewed_at if not doc.reviewed_at or doc.reviewed_at.tzinfo else doc.reviewed_at.replace(tzinfo=timezone.utc)
        changed = cert.updated_at if not cert.updated_at or cert.updated_at.tzinfo else cert.updated_at.replace(tzinfo=timezone.utc)
        finished = cert.status in ("Released", "Rejected") and changed and changed < cutoff
        superseded = doc.review_status == "Rejected" and reviewed and reviewed < cutoff
        if not (finished or superseded):
            continue
        try:
            private_uploads.discard(doc.photo_path, backend_storage_path(doc.photo_path))
            doc.photo_path, doc.photo_deleted_at = None, now
            db.session.add(AuditLog(user="system", action=(
                f"Deleted ID photo #{doc.id} for request #{cert.id} after the {ID_PHOTO_RETENTION_DAYS}-day retention period")))
            db.session.commit()
            removed += 1
        except Exception as ex:
            db.session.rollback()
            app.logger.warning("ID photo %s could not be deleted yet: %s", doc.id, ex)
    return removed


@app.route("/api/id-read", methods=["POST"])
def api_id_read():
    """Read an ID photo to pre-fill the form. Nothing is stored; the parishioner
    confirms every value. Numbers are read locally; Gemini sees masked text only."""
    denied = require_roles("USER")
    if denied:
        return denied
    file = request.files.get("file")
    if not file or not file.filename:
        return {"error": "Choose a photo of your ID."}, 400
    extension = os.path.splitext(secure_filename(file.filename))[1].lower()
    extension = ".jpg" if extension == ".jpeg" else extension
    data = file.read(ID_PHOTO_MAX_BYTES + 1)
    if extension not in (".jpg", ".png") or not data or len(data) > ID_PHOTO_MAX_BYTES \
            or not document_matches(extension, data[:16]):
        return {"error": "Use a JPG or PNG photo of your ID, 8 MB or smaller."}, 400
    import tempfile
    from io import BytesIO
    from PIL import Image, ImageOps
    handle, temp_path = tempfile.mkstemp(suffix=".png")
    os.close(handle)
    try:
        image = ImageOps.exif_transpose(Image.open(BytesIO(data))).convert("RGB")
        image.save(temp_path, "PNG")
        text_value = extract_text_from_path(temp_path) or ""
    except Exception as ex:
        app.logger.warning("ID read failed: %s", type(ex).__name__)
        return {"error": "The photo could not be read. Fill in the details yourself."}, 422
    finally:
        try:
            os.remove(temp_path)
        except OSError:
            pass
    import ai_extract
    result = id_reader.read_id_text(text_value, list(recipient_verification.ACCEPTED_IDS),
                                    ai_call=ai_extract.call_gemini if ai_extract.ai_enabled() else None)
    return {"ok": True, **result}, 200


@app.route("/api/requests/<int:request_id>/id-document", methods=["GET", "POST"])
def api_request_id_document(request_id):
    """Parishioner: upload the ID photo with confirmed details, or see its review.
    Staff: the uploaded IDs with read details (photo via the logged endpoint)."""
    denied = require_roles("USER", "STAFF")
    if denied:
        return denied
    cert_request = db.session.get(CertificateRequest, request_id)
    if not cert_request:
        return {"error": "Request not found."}, 404
    if g.user_role == "USER" and cert_request.requester_user_id != current_user_id():
        return {"error": "Forbidden"}, 403
    if g.user_role == "STAFF" and not staff_can_access_request(cert_request):
        return {"error": "Forbidden"}, 403
    if request.method == "GET":
        if g.user_role == "STAFF":
            purge_expired_id_photos()
        docs = (db.session.query(CertificateIdDocument).filter_by(request_id=request_id)
                .order_by(CertificateIdDocument.uploaded_at.desc(), CertificateIdDocument.id.desc()).all())
        staff = g.user_role == "STAFF"
        return {"required": _id_document_required(cert_request),
                "rejectReasons": list(ID_REJECT_REASONS) if staff else None,
                "requesterName": cert_request.requester_name if staff else None,
                "documents": [_id_document_json(d, staff, cert_request.requester_name) for d in docs]}, 200
    if g.user_role != "USER":
        return {"error": "Only the requester uploads their ID."}, 403
    if cert_request.status in ("Released", "Rejected"):
        return {"error": "This request is closed."}, 409
    latest = _latest_id_document(request_id)
    if latest and latest.review_status in ("Pending", "Accepted"):
        return {"error": "Your ID is already " + ("waiting for review." if latest.review_status == "Pending" else "accepted.")}, 409
    if request.form.get("consent") != "true":
        return {"error": "Agree to the ID privacy notice to continue."}, 400
    claim, claim_error = recipient_verification.validate_claim(request.form.get("idType"), request.form.get("idNumber"))
    if claim_error:
        return {"error": claim_error}, 400
    name_on_id = " ".join(str(request.form.get("nameOnId") or "").split())
    if not _valid_person_name(name_on_id):
        return {"error": "Enter your full name exactly as printed on the ID."}, 400
    expiry = None
    if request.form.get("idExpiry"):
        try:
            expiry = date.fromisoformat(request.form["idExpiry"])
        except ValueError:
            return {"error": "Enter the expiry date from the calendar."}, 400
    rules = recipient_verification.ACCEPTED_IDS[claim["id_type"]]
    from zoneinfo import ZoneInfo
    today = datetime.now(ZoneInfo("Asia/Manila")).date()
    if rules.get("expires") and not expiry:
        return {"error": "Enter the expiry date printed on this ID."}, 400
    if expiry and expiry < today:
        return {"error": "This ID is expired. Upload a valid government ID."}, 400
    relative, photo_error = _store_id_photo(request_id, request.files.get("file"))
    if photo_error:
        db.session.rollback()
        return {"error": photo_error}, 400
    actor = getattr(g, "user_email", None) or f"user:{current_user_id()}"
    doc = CertificateIdDocument(request_id=request_id, name_on_id=name_on_id, id_expiry=expiry,
                                photo_path=relative, uploaded_by=actor, **claim)
    db.session.add(doc)
    db.session.add(AuditLog(user=actor, action=(
        f"Uploaded {claim['id_type']} ending {claim['id_last4']} for request #{request_id} (waiting for staff review)")))
    db.session.commit()
    return {"ok": True, "document": _id_document_json(doc)}, 201


@app.route("/api/id-documents/<int:document_id>/photo", methods=["GET"])
def api_id_document_photo(document_id):
    """Staff only. ?view=blur returns a small blurred preview (not logged);
    the full photo is logged with who opened it and why (review or pickup)."""
    denied = require_roles("STAFF")
    if denied:
        return denied
    from io import BytesIO
    from PIL import Image, ImageFilter
    doc = db.session.get(CertificateIdDocument, document_id)
    if not doc:
        return {"error": "ID not found."}, 404
    cert_request = db.session.get(CertificateRequest, doc.request_id)
    if not cert_request or not staff_can_access_request(cert_request):
        return {"error": "Forbidden"}, 403
    if not doc.photo_path:
        return {"error": "This ID photo was deleted after the retention period."}, 410
    physical = readable_upload(doc.photo_path)
    if not physical or not os.path.isfile(physical):
        return {"error": "The ID photo is not available."}, 404
    if request.args.get("view") == "blur":
        image = Image.open(physical)
        image.thumbnail((480, 480))
        image = image.filter(ImageFilter.GaussianBlur(14))
        out = BytesIO()
        image.convert("RGB").save(out, "JPEG", quality=60)
        out.seek(0)
        response = send_file(out, mimetype="image/jpeg")
    else:
        purpose = request.args.get("purpose") if request.args.get("purpose") in ("review", "pickup") else "review"
        actor = getattr(g, "user_email", None) or f"user:{getattr(g, 'user_id', '')}"
        db.session.add(CertificateIdPhotoView(document_id=doc.id, viewed_by=actor, purpose=purpose))
        db.session.add(AuditLog(user=actor, action=f"Viewed ID photo #{doc.id} for request #{doc.request_id} ({purpose})"))
        db.session.commit()
        response = send_file(physical, mimetype="image/jpeg")
    response.headers["Cache-Control"] = "private, no-store"
    return response


@app.route("/api/id-documents/<int:document_id>/review", methods=["POST"])
def api_review_id_document(document_id):
    """Staff accept or reject an uploaded ID. Staff must have opened the full photo first."""
    denied = require_roles("STAFF")
    if denied:
        return denied
    doc = db.session.get(CertificateIdDocument, document_id)
    if not doc:
        return {"error": "ID not found."}, 404
    cert_request = db.session.get(CertificateRequest, doc.request_id)
    if not cert_request or not staff_can_access_request(cert_request):
        return {"error": "Forbidden"}, 403
    if doc.review_status != "Pending":
        return {"error": "This ID was already reviewed."}, 409
    actor = getattr(g, "user_email", None) or f"user:{getattr(g, 'user_id', '')}"
    if not db.session.query(CertificateIdPhotoView.id).filter_by(document_id=doc.id).first():
        return {"error": "Open the full ID photo (Reveal ID) before deciding."}, 409
    data = request.get_json(silent=True) or {}
    decision = data.get("decision")
    if decision not in ("Accepted", "Rejected"):
        return {"error": "Choose Accept or Reject."}, 400
    reason = None
    if decision == "Rejected":
        reason = str(data.get("reason") or "")
        note = " ".join(str(data.get("note") or "").split())[:300]
        if reason not in ID_REJECT_REASONS:
            return {"error": "Choose why the ID is rejected."}, 400
        reason = f"{reason}. {note}" if note else reason
    doc.review_status, doc.review_reason = decision, reason
    doc.reviewed_by, doc.reviewed_at = actor, datetime.now(timezone.utc)
    db.session.add(AuditLog(user=actor, action=(
        f"{decision} uploaded ID #{doc.id} ({doc.id_type} ending {doc.id_last4}) for request #{doc.request_id}"
        + (f": {reason}" if reason else ""))))
    db.session.commit()
    return {"ok": True, "document": _id_document_json(doc, True, cert_request.requester_name)}, 200


@app.route("/api/requests/<int:request_id>/select-record", methods=["PATCH"])
@app.route("/api/requests/<int:request_id>/attach-document", methods=["PATCH"])
def api_select_source_record(request_id):
    denied = require_roles("STAFF")

    if denied:
        return denied

    try:
        cert_request = db.session.get(CertificateRequest, request_id)

        if not cert_request:
            return {"error": "Request not found"}, 404

        if not staff_can_access_request(cert_request):
            return {"error": "Forbidden"}, 403

        if cert_request.status in {"Released", "Rejected"}:
            return {
                "error": f"A {cert_request.status.lower()} request cannot change its source record."
            }, 400

        data = request.get_json(silent=True) or {}
        document_id = data.get("documentId")

        if not document_id:
            return {"error": "Document ID is required"}, 400

        document = db.session.get(Document, document_id)

        if not document or not document.active:
            return {"error": "Archive document not found"}, 404

        if document.sacrament_type not in allowed_types_for_current_role():
            return {"error": "Forbidden document"}, 403

        permitted_source_types = (
            {cert_request.sacrament_type}
        )
        if document.sacrament_type not in permitted_source_types:
            return {
                "error": "Archive record category does not match the request."
            }, 400

        if relative_claims_enabled():
            linked = db.session.scalar(text("""SELECT c.document_id FROM request_claim r JOIN relationship_claim c
                ON c.id=r.claim_id WHERE r.request_id=:id"""), {"id":request_id})
            if linked is not None and linked != document.id:
                return {"error":"The selected document must match the approved relationship claim."}, 409

        changed_source = cert_request.matched_document_id != document.id
        cert_request.matched_document_id = document.id

        # If staff changes the source after preparing a release document, the
        # old release file must not remain associated with the new source.
        if changed_source and cert_request.generated_file:
            old_release = normalize_path(cert_request.generated_file)
            if old_release.startswith("uploads/releases/"):
                old_physical = backend_storage_path(old_release)
                if os.path.isfile(old_physical):
                    try:
                        os.remove(old_physical)
                    except OSError:
                        pass
            cert_request.generated_file = None

        if cert_request.status == "Ready":
            cert_request.status = "Approved"

        cert_request.remarks = (
            "Archive source record verified. Staff may now approve and prepare the final release document."
            if cert_request.status == "Pending"
            else "Archive source record verified. Prepare the final release document for this request."
        )

        log = AuditLog(
            user=getattr(g, "user_email", None) or "Admin",
            action=(
                f"Selected archive source document #{document.id} "
                f"for request #{cert_request.id}"
            ),
            document_id=document.id,
        )

        db.session.add(log)
        db.session.commit()

        return {
            "message": "Archive source record selected successfully.",
            "request": serialize_request(cert_request),
        }, 200

    except Exception as e:
        db.session.rollback()
        return {"error": "The parish service encountered an internal error. Check backend logs."}, 500


@app.route("/api/requests/<int:request_id>/release-document", methods=["POST"])
def api_upload_release_document(request_id):
    denied = require_roles("STAFF")

    if denied:
        return denied

    if os.getenv("RENDER_SERVICE_ID") and not private_uploads.enabled():
        return {"error": "Durable private storage is required on Render. Configure a private Supabase bucket before saving documents."}, 503

    try:
        cert_request = db.session.get(CertificateRequest, request_id)

        if not cert_request:
            return {"error": "Request not found"}, 404

        if not staff_can_access_request(cert_request):
            return {"error": "Forbidden"}, 403

        if cert_request.status not in {"Approved", "Ready"}:
            return {
                "error": "Approve the request before uploading the final release document."
            }, 400

        if not cert_request.matched_document_id:
            return {
                "error": "Select and verify the archive source record first."
            }, 400

        copy = db.session.execute(text("""SELECT fields, proof IS NOT NULL AS has_proof
            FROM certificate_identity WHERE request_id=:id"""), {"id":request_id}).first()
        if copy:
            kind = "unredacted" if copy.fields.get("unredacted") else "redacted"
            if request.form.get("reviewed_copy") != kind or (kind == "unredacted" and not copy.has_proof):
                return {"error":"Review the requested copy and its authorization before preparing release."}, 400

        file = request.files.get("file")

        if not file or not file.filename:
            return {"error": "Choose the final document file first."}, 400

        filename = secure_filename(file.filename)
        extension = os.path.splitext(filename)[1].lower()
        allowed_extensions = {".pdf", ".docx", ".jpg", ".jpeg", ".png"}

        if extension not in allowed_extensions:
            return {
                "error": "Final document must be PDF, DOCX, JPG, JPEG, or PNG."
            }, 400

        relative_folder = f"uploads/releases/request_{cert_request.id}"
        physical_folder = backend_storage_path(relative_folder)
        os.makedirs(physical_folder, exist_ok=True)

        timestamp = datetime.utcnow().strftime("%Y%m%d%H%M%S")
        stem = secure_filename(os.path.splitext(filename)[0]) or "release_document"
        stored_filename = f"{stem}_{timestamp}{extension}"
        relative_path = f"{relative_folder}/{stored_filename}"
        physical_path = backend_storage_path(relative_path)

        file.save(physical_path)
        private_uploads.preserve(relative_path, physical_path)

        cert_request.generated_file = relative_path
        cert_request.status = "Ready"
        cert_request.remarks = (
            "Final document prepared. Payment confirmed; waiting for staff release."
            if cert_request.payment_status == "Paid"
            else "Final document prepared. Payment is required before release."
        )

        log = AuditLog(
            user=getattr(g, "user_email", None) or "Admin",
            action=f"Uploaded final release document for request #{cert_request.id}",
            document_id=cert_request.matched_document_id,
        )

        db.session.add(log)
        db.session.commit()

        return {
            "message": "Final release document uploaded successfully.",
            "request": serialize_request(cert_request),
        }, 200

    except Exception as e:
        db.session.rollback()
        return {"error": "The parish service encountered an internal error. Check backend logs."}, 500


@app.route("/api/requests/<int:request_id>/generate-document", methods=["POST"])
def api_generate_release_document(request_id):
    denied = require_roles("STAFF")
    if denied:
        return denied

    if os.getenv("RENDER_SERVICE_ID") and not private_uploads.enabled():
        return {"error": "Durable private storage is required on Render. Configure a private Supabase bucket before saving documents."}, 503

    try:
        cert_request = db.session.get(CertificateRequest, request_id)
        if not cert_request:
            return {"error": "Request not found."}, 404
        if not staff_can_access_request(cert_request):
            return {"error": "Forbidden"}, 403
        if cert_request.status not in {"Approved", "Ready"}:
            return {"error": "Approve the request before generating the final document."}, 400
        if not cert_request.matched_document_id:
            return {"error": "Select and verify the archive source record first."}, 400

        source = db.session.get(Document, cert_request.matched_document_id)
        if not source or not source.active:
            return {"error": "Verified archive source record is no longer available."}, 404

        relative_folder = f"uploads/drafts/request_{cert_request.id}"
        physical_folder = backend_storage_path(relative_folder)
        os.makedirs(physical_folder, exist_ok=True)

        filename = f"IFI_request_{cert_request.id:04d}_{source.sacrament_type}_DRAFT.pdf"
        relative_path = f"{relative_folder}/{filename}"
        physical_path = backend_storage_path(relative_path)

        old_draft = normalize_path(cert_request.draft_file or "")
        if old_draft.startswith("uploads/drafts/") and old_draft != relative_path:
            old_physical = backend_storage_path(old_draft)
            if os.path.isfile(old_physical):
                try:
                    os.remove(old_physical)
                except OSError:
                    pass

        generate_official_draft(cert_request, source, physical_path)
        private_uploads.preserve(relative_path, physical_path)
        cert_request.draft_file = relative_path
        cert_request.remarks = (
            "Official-form draft prepared from the verified archive record. "
            "Review all details, complete required signatures/legal fields, then upload the final document."
        )
        db.session.add(AuditLog(
            user=getattr(g, "user_email", None) or "Admin",
            action=f"Generated official-form draft for request #{cert_request.id}",
            document_id=cert_request.matched_document_id,
        ))
        db.session.commit()

        return {
            "message": "Official-form draft generated successfully. Review it before uploading the final document.",
            "request": serialize_request(cert_request),
        }, 200
    except (TemplateNotConfiguredError, TemplateDataError) as error:
        db.session.rollback()
        return {"error": str(error)}, 400
    except Exception as error:
        db.session.rollback()
        return {"error": "The parish service encountered an internal error. Check backend logs."}, 500


@app.route("/api/requests/<int:request_id>/download", methods=["GET"])
def api_download_request_document(request_id):
    cert_request = db.session.get(CertificateRequest, request_id)
    if not cert_request:
        return {"error": "Request not found."}, 404

    role = getattr(g, "user_role", None)
    user_id = current_user_id()

    if role == "USER":
        # Official certificates are signed, dry-sealed paper released at the
        # parish office. Parishioners see a watermarked preview instead.
        if not user_id or cert_request.requester_user_id != user_id:
            return {"error": "Forbidden"}, 403
        return {"error": "The official certificate is released on paper at the parish office. Use View preview to see a copy marked FOR VIEWING ONLY."}, 403
    elif role in {"STAFF"}:
        if not staff_can_access_request(cert_request):
            return {"error": "Forbidden"}, 403
    else:
        return {"error": "Forbidden"}, 403

    if not cert_request.generated_file:
        return {"error": "No release document is attached to this request."}, 404

    normalized = normalize_path(cert_request.generated_file)
    if request.args.get("signed") == "1":
        # The owner/payment/office check above must happen BEFORE presigning.
        url = private_uploads.signed_download(normalized)
        if not url:
            return {"error": "A durable private file is not available for signed download."}, 503
        result = jsonify({"signedUrl": url, "expiresInSeconds": 60})
        result.headers["Cache-Control"] = "private, no-store"
        return result
    physical_path = readable_upload(normalized)
    if not os.path.isfile(physical_path):
        return {"error": "Release document file is missing."}, 404

    return send_from_directory(
        os.path.dirname(physical_path),
        os.path.basename(physical_path),
        as_attachment=True,
        download_name=posixpath.basename(normalized),
    )


PREVIEW_STATUSES = {"Ready", "Released"}


@app.route("/api/requests/<int:request_id>/preview", methods=["GET"])
def api_request_preview(request_id):
    """Watermarked, reduced-resolution PNG: FOR VIEWING ONLY, never official.

    Available after Staff mark the certificate Ready (Staff authorisation)
    and a verified real payment exists. Same access checks as before.
    """
    cert_request = db.session.get(CertificateRequest, request_id)
    if not cert_request:
        return {"error": "Request not found."}, 404
    role = getattr(g, "user_role", None)
    if role == "USER":
        if not current_user_id() or cert_request.requester_user_id != current_user_id():
            return {"error": "Forbidden"}, 403
        if (cert_request.status not in PREVIEW_STATUSES or cert_request.payment_status != "Paid"
                or _payment_is_test_only(cert_request)):
            return {"error": "A preview is available after payment is verified and Staff mark the certificate ready."}, 403
    elif role in {"STAFF"}:
        if not staff_can_access_request(cert_request):
            return {"error": "Forbidden"}, 403
    else:
        return {"error": "Forbidden"}, 403
    if not cert_request.generated_file:
        return {"error": "No certificate file is attached yet."}, 404
    physical_path = readable_upload(normalize_path(cert_request.generated_file))
    if not os.path.isfile(physical_path):
        return {"error": "Certificate file is missing."}, 404
    try:
        png = render_preview_png(physical_path, cert_request.generated_file)
    except PreviewUnavailable as exc:
        return {"error": str(exc)}, 415
    except Exception:
        app.logger.exception("Preview rendering failed for request %s", request_id)
        return {"error": "The preview could not be prepared. Ask the parish office."}, 500
    response = make_response(png)
    response.headers["Content-Type"] = "image/png"
    response.headers["Content-Disposition"] = f'inline; filename="IFI-REQ-{request_id:04d}-preview.png"'
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


@app.route("/api/requests/<int:request_id>/release-record", methods=["GET"])
def api_request_release_record(request_id):
    """Staff view of who physically received the certificate."""
    denied = require_roles("STAFF")
    if denied:
        return denied
    cert_request = db.session.get(CertificateRequest, request_id)
    if not cert_request:
        return {"error": "Request not found."}, 404
    if not staff_can_access_request(cert_request):
        return {"error": "Forbidden"}, 403
    try:
        record = db.session.get(CertificateRelease, request_id)
    except (ProgrammingError, OperationalError):
        db.session.rollback()
        return {"error": "Release records are not available until the release migration is applied."}, 503
    if not record:
        # Releases made before this feature have no recipient on file; say so, invent nothing.
        return {"recorded": False}, 200
    return {
        "recorded": True,
        "hasProof": _pickup_proof_path(request_id) is not None,
        "releasedToName": record.released_to_name,
        "releasedToRelationship": record.released_to_relationship,
        "idChecked": record.id_checked,
        "notes": record.notes,
        "releasedBy": record.released_by,
        "releasedAt": record.released_at.isoformat() if record.released_at else None,
    }, 200


@app.route("/api/requests/<int:request_id>/release-proof", methods=["GET"])
def api_request_release_proof(request_id):
    """Staff view of the proof of pickup attached when the certificate was released."""
    denied = require_roles("STAFF")
    if denied:
        return denied
    cert_request = db.session.get(CertificateRequest, request_id)
    if not cert_request:
        return {"error": "Request not found."}, 404
    if not staff_can_access_request(cert_request):
        return {"error": "Forbidden"}, 403
    relative = _pickup_proof_path(request_id)
    physical = readable_upload(relative) if relative else None
    if not physical or not os.path.isfile(physical):
        return {"error": "No proof of pickup was uploaded for this request."}, 404
    extension = os.path.splitext(relative)[1]
    response = send_file(physical, mimetype=PICKUP_PROOF_TYPES[extension], as_attachment=False,
                         download_name=f"IFI-REQ-{request_id:04d}-proof-of-pickup{extension}")
    response.headers["Cache-Control"] = "private, no-store"
    return response


@app.route("/download/<path:filepath>")

def download_file(filepath):

    if not can_access_filepath(filepath):

        return {"error": "Forbidden"}, 403

    physical = readable_upload(filepath)
    if not os.path.isfile(physical):
        return {'error': 'File missing'}, 404
    return send_from_directory(os.path.dirname(physical), os.path.basename(physical), as_attachment=True, download_name=posixpath.basename(filepath))



@app.route("/api/masses", methods=["GET"])

def api_get_masses():

    denied = require_roles("USER", "ADMIN")

    if denied:

        return denied

    try:

        masses = MassRecord.query.filter_by(active=True).order_by(

            MassRecord.id.desc()

        ).all()



        return {

            "masses": [

                {

                    "id": m.id,

                    "title": m.title,

                    "priest": m.priest,

                    "category": m.category,

                    "date": m.mass_date,

                    "duration": m.duration,

                    "status": m.status,

                    "filename": m.filename,

                    "filepath": m.filepath,

                    "transcriptText": m.transcript_text,

                    "summaryText": m.summary_text,

                    "transcriptFilename": m.transcript_filename,

                    "transcriptFilepath": m.transcript_filepath,

                    "createdAt": m.created_at.isoformat() if m.created_at else None,

                    "updatedAt": m.updated_at.isoformat() if m.updated_at else None,

                    "hasTranscript": bool(m.transcript_text or m.summary_text or m.transcript_filepath)

                }

                for m in masses

            ]

        }



    except Exception as e:

        return {"error": "The parish service encountered an internal error. Check backend logs."}, 500





@app.route("/api/masses", methods=["POST"])

def api_create_mass():

    denied = require_roles("ADMIN")

    if denied:

        return denied

    try:

        title = request.form.get("title")

        priest = request.form.get("priest")

        category = request.form.get("category")

        mass_date = request.form.get("date")

        duration = request.form.get("duration")

        status = request.form.get("status") or "Pending"
        # A newly created Mass does not have a reviewed transcript yet.
        if status not in {"Pending", "In Progress"}:
            return {"error": "Add and review a full transcript before marking this Mass transcribed."}, 409

        file = request.files.get("file")
        raw_video_url = (request.form.get("videoUrl") or "").strip()
        video_url = None
        if raw_video_url:
            from urllib.parse import urlsplit, parse_qs
            if len(raw_video_url) > 400:
                return {"error": "Video link is too long."}, 400
            parsed = urlsplit(raw_video_url)
            host = (parsed.hostname or "").lower()
            if parsed.scheme != "https" or parsed.username or parsed.password or parsed.port:
                return {"error": "Use a valid HTTPS YouTube link."}, 400
            if host in {"youtube.com", "www.youtube.com", "m.youtube.com"}:
                if parsed.path == "/watch":
                    video_id = parse_qs(parsed.query).get("v", [""])[0]
                else:
                    route = re.fullmatch(r"/(?:live|shorts|embed)/([a-zA-Z0-9_-]{11})/?", parsed.path)
                    video_id = route.group(1) if route else ""
            elif host == "youtu.be":
                video_id = parsed.path.strip("/")
            else:
                return {"error": "Only YouTube video links are supported."}, 400
            if not re.fullmatch(r"[a-zA-Z0-9_-]{11}", video_id or ""):
                return {"error": "YouTube video ID is invalid."}, 400
            video_url = "https://www.youtube.com/watch?v=" + video_id
            if youtube_api.lookup_enabled():
                # Ask YouTube itself: only public or unlisted, embeddable videos can be watched here.
                try:
                    details = youtube_api.lookup(video_id)
                except youtube_api.YouTubeError as ex:
                    return {"error": str(ex)}, 502
                if details is None:
                    return {"error": "YouTube has no video with this link. Check the link."}, 400
                if not details["playable"]:
                    return {"error": f"This YouTube video is {details['privacyStatus']} or cannot be embedded. Set it to Public or Unlisted on YouTube first."}, 400
                title = title or details["title"]
                duration = duration or details["duration"]
        upload_to_youtube = request.form.get("uploadToYouTube") == "1"
        youtube_upload = None
        if upload_to_youtube and not file:
            return {"error": "Choose a video file to upload to YouTube."}, 400
        if file and video_url:
            return {"error": "Choose either a YouTube link or an uploaded file, not both."}, 400



        if not title:

            return {"error": "Mass title is required"}, 400



        filename = None

        filepath = None



        if video_url:
            filepath = video_url
        elif file:
            if os.path.splitext(secure_filename(file.filename or ""))[1].lower() not in {".mp4", ".mov", ".mp3", ".m4a", ".wav"}:
                return {"error": "Unsupported recording type; use MP4, MOV, MP3, M4A or WAV."}, 415
            if upload_to_youtube:
                if not youtube_api.upload_enabled():
                    return {"error": "YouTube upload is not set up. Paste a YouTube link instead."}, 503
                if os.path.splitext(secure_filename(file.filename or ""))[1].lower() not in {".mp4", ".mov"}:
                    return {"error": "YouTube needs a video file (MP4 or MOV)."}, 415
            if os.environ.get("RENDER_SERVICE_ID") and not private_uploads.enabled() and not upload_to_youtube:
                return {"error": "Video uploads require private storage on Render. Paste a YouTube link instead."}, 503
            if (file.mimetype or "").lower() not in {"video/mp4", "video/quicktime", "audio/mpeg", "audio/mp4", "audio/wav", "application/octet-stream"}:
                return {"error": "Use an MP4, MOV, MP3, M4A or WAV recording."}, 415
            head = file.stream.read(16)
            file.stream.seek(0)
            if not recording_matches(os.path.splitext(secure_filename(file.filename or ""))[1], head):
                return {"error": "The file content is not a real MP4, MOV, MP3, M4A or WAV recording."}, 415
            file.stream.seek(0, os.SEEK_END)
            media_bytes = file.stream.tell()
            file.stream.seek(0)
            max_mb = int(os.getenv("MASS_UPLOAD_MAX_MB", "120"))
            if media_bytes <= 0 or media_bytes > max_mb * 1024 * 1024:
                return {"error": f"Maximum media upload size is {max_mb} MB. Use a YouTube link for longer recordings."}, 413

            if upload_to_youtube:
                # The video goes to the parish YouTube channel, not our storage.
                try:
                    youtube_upload = youtube_api.upload(
                        file.stream, media_bytes, (file.mimetype or "video/mp4"), title,
                        description=f"{title}\n{priest or ''}\n{mass_date or ''}\nIglesia Filipina Independiente - Maragondon, Cavite".strip())
                except youtube_api.YouTubeError as ex:
                    return {"error": str(ex) + " Nothing was saved."}, 502
                filepath = youtube_upload["url"]
            else:
                relative_folder = "uploads/masses"
                folder = backend_storage_path(relative_folder)
                os.makedirs(folder, exist_ok=True)
                filename = secure_filename(file.filename)
                if not filename:
                    return {"error": "Invalid filename"}, 400
                from uuid import uuid4
                filepath = f"{relative_folder}/{uuid4().hex}_{filename}"
                file.save(backend_storage_path(filepath))
                private_uploads.preserve(filepath, backend_storage_path(filepath))



        new_mass = MassRecord(

            title=title,

            priest=priest,

            category=category,

            mass_date=mass_date,

            duration=duration,

            status=status,

            filename=filename,

            filepath=filepath

        )



        db.session.add(new_mass)

        db.session.commit()



        log = AuditLog(

            user="Admin",

            action=f"Created mass record: {title}",

            document_id=None

        )



        db.session.add(log)

        db.session.commit()



        return {

            "message": "Mass record created successfully",

            "mass": {

                "id": new_mass.id,

                "title": new_mass.title,

                "priest": new_mass.priest,

                "category": new_mass.category,

                "date": new_mass.mass_date,

                "duration": new_mass.duration,

                "status": new_mass.status,

                "filename": new_mass.filename,

                "filepath": new_mass.filepath

            },
            # Set when the recording was sent to the parish YouTube channel.
            "youtube": youtube_upload,

        }, 201



    except Exception as e:

        return {"error": "The parish service encountered an internal error. Check backend logs."}, 500





@app.route("/api/youtube/config", methods=["GET"])
def api_youtube_config():
    denied = require_roles("ADMIN")
    if denied:
        return denied
    return {"lookupEnabled": youtube_api.lookup_enabled(), "uploadEnabled": youtube_api.upload_enabled()}, 200


@app.route("/api/youtube/lookup", methods=["GET"])
def api_youtube_lookup():
    """Read a pasted link's details from the YouTube Data API (title, length, privacy)."""
    denied = require_roles("ADMIN")
    if denied:
        return denied
    video_id = youtube_api.video_id_from_url(request.args.get("url", ""))
    if not video_id:
        return {"error": "Paste a valid YouTube video link."}, 400
    if not youtube_api.lookup_enabled():
        return {"error": "YouTube API key is not set."}, 503
    try:
        details = youtube_api.lookup(video_id)
    except youtube_api.YouTubeError as ex:
        return {"error": str(ex)}, 502
    if details is None:
        return {"error": "YouTube has no video with this link."}, 404
    return {"video": details}, 200


@app.route("/api/masses/<int:mass_id>/status", methods=["PATCH"])

def api_update_mass_status(mass_id):

    denied = require_roles("ADMIN")

    if denied:

        return denied

    try:

        mass = MassRecord.query.get(mass_id)



        if not mass or not mass.active:

            return {"error": "Mass record not found"}, 404



        data = request.get_json()

        status = data.get("status")



        allowed_statuses = ["Pending", "In Progress", "Transcribed"]



        if status not in allowed_statuses:

            return {"error": "Invalid status"}, 400
        if status == "Transcribed" and not (getattr(mass, "transcript_text", None) or "").strip():
            return {"error": "Save and review a full speech transcript before marking this Mass transcribed."}, 409

        mass.status = status

        db.session.commit()



        return {

            "message": "Mass status updated successfully",

            "mass": {

                "id": mass.id,

                "status": mass.status

            }

        }



    except Exception as e:

        return {"error": "The parish service encountered an internal error. Check backend logs."}, 500





@app.route("/api/masses/<int:mass_id>/transcription", methods=["PATCH"])

def api_update_mass_transcription(mass_id):

    denied = require_roles("ADMIN")

    if denied:

        return denied

    try:

        mass = MassRecord.query.get(mass_id)



        if not mass or not mass.active:

            return {"error": "Mass record not found"}, 404



        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            return {"error":"Transcript and summary must be text."}, 400



        transcript_text = data.get("transcriptText")

        summary_text = data.get("summaryText")



        if not isinstance(transcript_text, str) or not transcript_text.strip() or len(transcript_text) > 500000:
            return {"error": "Enter a transcript of up to 500,000 characters."}, 400
        if not isinstance(summary_text, str) or len(summary_text) > 50000:
            return {"error":"Enter a summary of up to 50,000 characters."}, 400
        mass.transcript_text = transcript_text

        mass.summary_text = summary_text

        # An automatic AI draft stays private ("In Progress") until a Administrator
        # reviews it and saves without draft, which publishes it ("Transcribed").
        is_draft = data.get("draft") is True
        mass.status = "In Progress" if is_draft else "Transcribed"

        log = AuditLog(

            user=g.user_email or "Admin",

            action=(f"Saved automatic AI transcript draft for mass #{mass.id}" if is_draft
                    else f"Added transcription and summary for mass #{mass.id}"),

            document_id=None

        )



        db.session.add(log)

        db.session.commit()



        return {

            "message": "Transcription saved successfully",

            "mass": {

                "id": mass.id,

                "title": mass.title,

                "status": mass.status,

                "transcriptText": mass.transcript_text,

                "summaryText": mass.summary_text

            }

        }



    except Exception:
        db.session.rollback()
        app.logger.exception("Mass transcript save failed")

        return {"error": "The parish service encountered an internal error. Check backend logs."}, 500





@app.route("/api/masses/<int:mass_id>", methods=["DELETE"])

def api_delete_mass(mass_id):

    denied = require_roles("ADMIN")

    if denied:

        return denied

    try:

        mass = MassRecord.query.get(mass_id)



        if not mass or not mass.active:

            return {"error": "Mass record not found"}, 404



        mass.active = False

        db.session.commit()



        return {

            "message": "Mass record deleted successfully"

        }



    except Exception as e:

        return {"error": "The parish service encountered an internal error. Check backend logs."}, 500





@app.route("/api/transcriptions", methods=["GET"])

def api_get_transcriptions():

    denied = require_roles("USER", "ADMIN")

    if denied:

        return denied

    try:

        masses = MassRecord.query.filter(

            MassRecord.active == True,

            MassRecord.status == "Transcribed"

        ).order_by(MassRecord.id.desc()).all()



        return {

            "transcriptions": [

                {

                    "id": m.id,

                    "massTitle": m.title,

                    "priest": m.priest,

                    "date": m.mass_date,

                    "duration": m.duration,

                    "category": m.category,

                    "transcriptText": m.transcript_text,

                    "summaryText": m.summary_text,

                    "transcriptFilename": m.transcript_filename,

                    "transcriptFilepath": m.transcript_filepath,

                    "words": len(m.transcript_text.split()) if m.transcript_text else 0

                }

                for m in masses

            ]

        }



    except Exception as e:

        return {"error": "The parish service encountered an internal error. Check backend logs."}, 500





def published_announcements():
    query = Announcement.query.filter_by(active=True)
    if os.getenv("PARISH_ANNOUNCEMENT_SLIDES") != "enabled":
        return query.order_by(Announcement.id.desc())
    from sqlalchemy import table, column
    slide = table("announcement_slide", column("announcement_id"), column("priority"), column("starts_at"), column("ends_at"))
    today = text("(now() AT TIME ZONE 'Asia/Manila')::date")
    query = query.outerjoin(slide, Announcement.id == slide.c.announcement_id)
    if g.user_role != "ADMIN":
        query = query.filter(db.or_(slide.c.starts_at.is_(None),slide.c.starts_at<=today),
                             db.or_(slide.c.ends_at.is_(None),slide.c.ends_at>=today))
    return query.order_by(func.coalesce(slide.c.priority,0).desc(),Announcement.id.desc())


@app.get("/api/public/calendar")
def public_calendar():
    if os.getenv("PARISH_ANNOUNCEMENT_SLIDES") != "enabled":
        return {"notices": []}
    rows = db.session.execute(text("""
        SELECT a.id, a.title, a.body, a.announcement_date AS date,
               s.starts_at AS starts, s.ends_at AS ends
        FROM announcement a JOIN announcement_slide s ON s.announcement_id = a.id
        WHERE a.active AND a.category = 'Public calendar notice'
          AND (now() AT TIME ZONE 'Asia/Manila')::date BETWEEN s.starts_at AND s.ends_at
        ORDER BY s.priority DESC, s.ends_at, a.id DESC LIMIT 100
    """)).mappings()
    return {"notices": [{**row, "starts": row["starts"].isoformat(),
                         "ends": row["ends"].isoformat()} for row in rows]}


@app.route("/api/announcements", methods=["GET"])

def api_get_announcements():

    denied = require_roles("USER", "ADMIN")

    if denied:

        return denied

    try:

        announcements = published_announcements().all()



        slides = {}
        if os.getenv("PARISH_ANNOUNCEMENT_SLIDES") == "enabled" and announcements:
            slides = {row.announcement_id: row for row in db.session.execute(text("SELECT announcement_id,image_path,starts_at,ends_at,priority FROM announcement_slide WHERE announcement_id=ANY(:ids)"),
                                             {"ids":[a.id for a in announcements]}).all()}

        return {

            "announcements": [

                {

                    "id": a.id,

                    "title": a.title,

                    "priority": slides[a.id].priority if a.id in slides else 0,
                    "imagePath": slides[a.id].image_path if a.id in slides else None,
                    "starts": str(slides[a.id].starts_at) if a.id in slides and slides[a.id].starts_at else None,
                    "ends": str(slides[a.id].ends_at) if a.id in slides and slides[a.id].ends_at else None,
                    "category": a.category,

                    "date": a.announcement_date,

                    "body": a.body,

                    "createdAt": a.created_at.isoformat() if a.created_at else None

                }

                for a in announcements

            ]

        }



    except Exception as e:

        return {"error": "The parish service encountered an internal error. Check backend logs."}, 500





@app.post("/api/announcements")
@app.put("/api/announcements/<int:announcement_id>")
def api_create_announcement(announcement_id=None):
    denied = require_roles("ADMIN")
    if denied:
        return denied
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return {"error": "An announcement is required."}, 400
    title, body = data.get("title"), data.get("body")
    if not all(isinstance(v, str) and v.strip() for v in (title, body)) or len(title)>300:
        return {"error": "Enter a title (up to 300 characters) and announcement text."}, 400
    category = data.get("category") or "Event"
    slides_enabled = os.getenv("PARISH_ANNOUNCEMENT_SLIDES") == "enabled"
    if category == "Public calendar notice" and (
        not slides_enabled or not data.get("starts") or not data.get("ends")
    ):
        return {"error": "Public notices need a publication start and end date."}, 400
    if slides_enabled:
        from datetime import date
        try:
            rank = int(data.get("priority") or 0)
            start = date.fromisoformat(data["starts"]) if data.get("starts") else None
            end = date.fromisoformat(data["ends"]) if data.get("ends") else None
            image = data.get("image") or None
            if not -1000 <= rank <= 1000 or (start and end and start > end) or image not in (
                None,"/slides/slide1.jpg","/slides/slide2.jpg","/slides/slide3.png","/slides/slide4.jpg"):
                raise ValueError()
        except (TypeError, ValueError):
            return {"error":"Check slide dates, priority and image."}, 400
    try:
        if announcement_id is None:
            notice = Announcement()
            db.session.add(notice)
        else:
            notice = Announcement.query.filter_by(id=announcement_id, active=True).with_for_update().first()
            if notice is None:
                return {"error": "Announcement unavailable."}, 404
        notice.title, notice.body = title.strip(), body.strip()
        notice.category, notice.announcement_date = category, data.get("date")
        db.session.flush()
        if slides_enabled:
            db.session.execute(text("""INSERT INTO announcement_slide(announcement_id,image_path,priority,starts_at,ends_at)
                VALUES(:id,:image,:rank,:start,:end) ON CONFLICT(announcement_id) DO UPDATE SET
                image_path=excluded.image_path,priority=excluded.priority,starts_at=excluded.starts_at,ends_at=excluded.ends_at"""),
                {"id":notice.id,"image":image,"rank":rank,"start":start,"end":end})
        action = "Published" if announcement_id is None else "Updated"
        db.session.add(AuditLog(user=g.user_email or "Admin",action=f"{action} announcement: {notice.title}"))
        result = {"id":notice.id,"title":notice.title,"body":notice.body,"date":notice.announcement_date,"category":notice.category}
        db.session.commit()
        return {"message":f"Announcement {action.lower()} successfully","announcement":result}, 201 if announcement_id is None else 200
    except Exception:
        db.session.rollback()
        app.logger.exception("Announcement save failed")
        return {"error":"The announcement could not be saved."}, 500


@app.route("/api/announcements/<int:announcement_id>", methods=["DELETE"])

def api_delete_announcement(announcement_id):

    denied = require_roles("ADMIN")

    if denied:

        return denied

    try:

        announcement = Announcement.query.get(announcement_id)



        if not announcement or not announcement.active:

            return {"error": "Announcement not found"}, 404



        announcement.active = False

        db.session.commit()



        return {

            "message": "Announcement deleted successfully"

        }



    except Exception as e:

        return {"error": "The parish service encountered an internal error. Check backend logs."}, 500





@app.route("/api/user/dashboard-summary")

def api_user_dashboard_summary():

    denied = require_roles("USER")

    if denied:

        return denied

    try:

        total_masses = MassRecord.query.filter_by(active=True).count()



        ai_transcriptions = MassRecord.query.filter(

            MassRecord.active == True,

            MassRecord.status == "Transcribed"

        ).count()



        sermon_summaries = MassRecord.query.filter(

            MassRecord.active == True,

            MassRecord.summary_text != None,

            MassRecord.summary_text != ""

        ).count()



        month_start = datetime.utcnow().replace(
            day=1, hour=0, minute=0, second=0, microsecond=0
        )
        this_month_uploads = MassRecord.query.filter(
            MassRecord.active == True,
            MassRecord.created_at >= month_start,
        ).count()



        recent_masses = MassRecord.query.filter_by(active=True).order_by(

            MassRecord.id.desc()

        ).limit(4).all()



        announcements = published_announcements().limit(3).all()



        latest_transcription = MassRecord.query.filter(

            MassRecord.active == True,

            MassRecord.status == "Transcribed"

        ).order_by(MassRecord.id.desc()).first()



        return {

            "stats": {

                "totalArchivedMasses": total_masses,

                "aiTranscriptions": ai_transcriptions,

                "sermonSummaries": sermon_summaries,

                "thisMonthUploads": this_month_uploads

            },

            "recentMasses": [

                {

                    "id": m.id,

                    "title": m.title,

                    "priest": m.priest,

                    "category": m.category,

                    "date": m.mass_date,

                    "duration": m.duration,

                    "status": m.status,

                    "filepath": m.filepath,

                    "hasTranscript": bool(m.transcript_text or m.summary_text)

                }

                for m in recent_masses

            ],

            "announcements": [

                {

                    "id": a.id,

                    "title": a.title,

                    "category": a.category,

                    "date": a.announcement_date,

                    "body": a.body

                }

                for a in announcements

            ],

            "latestTranscription": {

                "id": latest_transcription.id,

                "massTitle": latest_transcription.title,

                "summaryText": latest_transcription.summary_text

            } if latest_transcription else None

        }



    except Exception as e:

        return {"error": "The parish service encountered an internal error. Check backend logs."}, 500



@app.route("/api/masses/<int:mass_id>/transcribe-ai", methods=["POST"])
def api_transcribe_mass_ai(mass_id):
    denied = require_roles("ADMIN")
    if denied:
        return denied
    return {
        "error": "Cloud AI transcription is temporarily paused to protect parish services. Use the Full Transcript and Summary editor to save locally generated text."
    }, 503


@app.route("/api/archive/deleted-documents")

def api_deleted_documents():

    denied = require_roles("ADMIN")

    if denied:

        return denied

    try:

        allowed_types = allowed_types_for_current_role()



        documents = Document.query.filter(

            Document.active == False,

            Document.sacrament_type.in_(allowed_types)

        ).order_by(

            Document.id.desc()

        ).all()



        return {

            "documents": [

                {

                    "id": d.id,

                    "personName": d.person_name,

                    "sacramentType": d.sacrament_type,

                    "parish": d.parish,

                    "priest": d.priest,

                    "dateOfRecord": d.date_of_record,

                    "certificateNumber": d.certificate_number,

                    "documentType": d.document_type,

                    "department": d.department,

                    "filename": d.filename,

                    "filepath": d.filepath,

                    "uploadedBy": d.uploaded_by,
                    "recordData": json.loads(d.record_data) if d.record_data else {},

                }

                for d in documents

            ]

        }



    except Exception as e:

        return {"error": "The parish service encountered an internal error. Check backend logs."}, 500





@app.route("/api/archive/documents/<int:document_id>/delete", methods=["PATCH"])

def api_soft_delete_document(document_id):

    denied = require_roles("ADMIN")

    if denied:

        return denied

    try:

        document = Document.query.get(document_id)



        if not document:

            return {"error": "Document not found"}, 404



        if document.sacrament_type not in allowed_types_for_current_role():

            return {"error": "Forbidden"}, 403



        document.active = False

        db.session.commit()



        log = AuditLog(

            user="Admin",

            action=f"Moved archive document #{document.id} to recycle bin",

            document_id=document.id

        )



        db.session.add(log)

        db.session.commit()



        return {

            "message": "Document moved to recycle bin successfully",

            "document": {

                "id": document.id,

                "active": document.active

            }

        }



    except Exception as e:

        return {"error": "The parish service encountered an internal error. Check backend logs."}, 500





@app.route("/api/archive/documents/<int:document_id>/restore", methods=["PATCH"])

def api_restore_document(document_id):

    denied = require_roles("ADMIN")

    if denied:

        return denied

    try:

        document = Document.query.get(document_id)



        if not document:

            return {"error": "Document not found"}, 404



        if document.sacrament_type not in allowed_types_for_current_role():

            return {"error": "Forbidden"}, 403



        document.active = True

        db.session.commit()



        log = AuditLog(

            user="Admin",

            action=f"Restored archive document #{document.id} from recycle bin",

            document_id=document.id

        )



        db.session.add(log)

        db.session.commit()



        return {

            "message": "Document restored successfully",

            "document": {

                "id": document.id,

                "active": document.active

            }

        }



    except Exception as e:

        return {"error": "The parish service encountered an internal error. Check backend logs."}, 500





@app.route("/api/requests/pricing", methods=["GET", "PATCH"])
def certificate_pricing():
    if request.method == "PATCH":
        denied = require_roles("ADMIN")
        if denied:
            return denied

        if os.getenv("PARISH_SUPER_ADMIN_ID") and str(g.user_id) != os.environ["PARISH_SUPER_ADMIN_ID"]:
            return {"error":"Administrator access is required to edit fees."},403

        payload = request.get_json(silent=True)
        if not isinstance(payload, dict):
            return {"error": "Expected JSON data."}, 400

        submitted = payload.get("fees")
        if not isinstance(submitted, dict):
            return {"error": "Fee schedule is required."}, 400

        if set(submitted) != set(FEE_CODES):
            return {
                "error": "Submit all certificate fees."
            }, 400

        validated = {}
        for code in FEE_CODES:
            amount = submitted[code]

            if type(amount) is not int or not (0 <= amount <= 1000000):
                return {
                    "error": f"Invalid fee for {code}. Enter whole pesos from 0 to 1,000,000."
                }, 400

            validated[code] = amount

        try:
            previous = get_certificate_fees()
            changed = []

            for code, new_amount in validated.items():
                old_amount = previous[code]

                if old_amount == new_amount:
                    continue

                db.session.execute(
                    text("""
                        UPDATE certificate_fee_settings
                        SET amount_php = :amount,
                            updated_by = :admin,
                            updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
                        WHERE code = :code
                    """),
                    {
                        "amount": new_amount,
                        "admin": getattr(g, "user_email", None) or "ADMIN",
                        "code": code,
                    },
                )

                changed.append(f"{code}: PHP {old_amount} -> PHP {new_amount}")

            if changed:
                db.session.add(
                    AuditLog(
                        user=getattr(g, "user_email", None) or "ADMIN",
                        action="Updated certificate fee schedule: " + "; ".join(changed),
                        document_id=None,
                    )
                )

            db.session.commit()

            return {
                "message": "Certificate request prices saved.",
                "fees": get_certificate_fees(),
            }, 200

        except Exception:
            db.session.rollback()
            app.logger.exception("Failed to update certificate prices")
            return {
                "error": "Unable to save certificate prices."
            }, 500

    denied = require_roles("USER", "ADMIN")
    if denied:
        return denied

    fees = get_certificate_fees()

    # Read-only readiness check: never reveal API credentials to the browser.
    # A valid-looking test key is necessary, but does not prove PayMongo accepts it.
    try:
        configured_mode, configured_key = _paymongo_mode()
        online_checkout_configured = (
            len(configured_key) > len("sk_test_")
            and os.getenv("APP_BASE_URL", "").startswith("https://")
            and [item.strip() for item in os.getenv("PAYMONGO_METHODS", "qrph").split(",") if item.strip()] == ["qrph"]
        )
    except ValueError:
        configured_mode, online_checkout_configured = "unavailable", False

    return {
        "fees": {
            code: fees[code]
            for code in FEE_CODES
        },
        "currency": "PHP",
        "onlinePaymentMode": configured_mode,
        "onlineCheckoutConfigured": online_checkout_configured,
        # Real-money QR Ph paid to the parish's own code, confirmed by Staff.
        # PayPal replaces QR Ph as the online payment when its keys are set.
        "paypalAvailable": paypal_payments.paypal_configured(),
        "paypalMode": (paypal_payments.paypal_mode() if paypal_payments.paypal_configured() else None),
        "manualQrphAvailable": qrph_code_configured() and not paypal_payments.paypal_configured(),
        "demoChargePhp": (demo_charge_cents() or 0) // 100,
        "serviceFees": PARISH_FEES["sacramentalServices"],
        "note": PARISH_FEES["notes"],
        "onlineCheckoutAvailableFor": [
            "baptismal",
            "confirmation",
        ],
    }, 200



# PAYMONGO_CERTIFICATE_V1 — server-authoritative checkout and reconciliation
import base64
import urllib.request
import urllib.error


def _paymongo_mode():
    mode = os.getenv('PAYMONGO_MODE', 'test').lower().strip()
    if mode not in ('test', 'live'):
        raise ValueError('PAYMONGO_MODE must be test or live.')
    key = os.getenv('PAYMONGO_SECRET_KEY', '')
    expected_prefix = 'sk_live_' if mode == 'live' else 'sk_test_'
    if not key.startswith(expected_prefix):
        raise ValueError('PayMongo key and configured environment do not match.')
    if mode == 'live':
        if os.getenv('SMART_PARISH_ENV') != 'production' or os.getenv('PAYMONGO_LIVE_ENABLED') != 'YES':
            raise ValueError('Production environment and PAYMONGO_LIVE_ENABLED=YES required.')
        if os.getenv('CERT_FEES_APPROVED') != 'YES':
            raise ValueError('Approved parish fees are required before live payments.')
        if os.getenv('FLASK_DEBUG') == '1':
            raise ValueError('Debug mode is forbidden for live payments.')
        if not os.getenv('APP_BASE_URL', '').startswith('https://'):
            raise ValueError('Permanent HTTPS APP_BASE_URL required.')
        if 'ngrok' in os.getenv('APP_BASE_URL', '').lower():
            raise ValueError('Temporary tunnel URLs are not approved for live payments.')
        # The approval must match the fees actually charged: the ones published
        # in the fee editor (database), not the starter catalog in config/.
        published = get_certificate_fees()
        for category in ('BAPTISMAL', 'CONFIRMATION', 'MARRIAGE'):
            value = os.getenv('CERT_FEE_' + category)
            if value is None or not value.isdigit():
                raise ValueError('All live certificate fees must be explicitly configured, including unpriced categories as 0.')
            if int(value) != int(published.get(category.lower(), 0)):
                raise ValueError('Live certificate fee differs from the published fees; review and re-approve before payments.')
    return mode, key


def _paymongo_api(method, path, payload=None):
    mode, key = _paymongo_mode()
    if not path.startswith('/v1/checkout_sessions/') and path != '/v1/checkout_sessions':
        raise ValueError('Unsupported PayMongo API resource')
    headers = {'Authorization': 'Basic ' + base64.b64encode((key + ':').encode()).decode(),
               'Content-Type': 'application/json', 'Accept': 'application/json'}
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request('https://api.paymongo.com' + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=18) as res:
            return json.loads(res.read().decode())
    except urllib.error.HTTPError as ex:
        app.logger.warning('PayMongo API returned HTTP %s', ex.code)
        raise RuntimeError('PayMongo rejected the request; check configuration and transaction status.') from ex


@app.route("/api/requests/<int:request_id>/paymongo-checkout", methods=["POST"])
def certificate_checkout(request_id):
    denied = require_roles("USER")
    if denied: return denied
    cert = db.session.query(CertificateRequest).filter_by(id=request_id).with_for_update().one_or_none()
    if not cert: return {"error": "Request not found"}, 404
    if cert.requester_user_id != current_user_id(): return {"error": "Forbidden"}, 403
    if cert.status not in {"Approved", "Ready"}: return {"error": "Approval required"}, 400
    if cert.payment_status == "Paid": return {"error": "Already paid"}, 409
    try:
        pay_mode, _ = _paymongo_mode()
    except ValueError:
        return {"error": "Online payments are not configured for this environment."}, 503
    payload = request.get_json(silent=True) or {}
    requested_mode = payload.get("expectedMode")
    # Never allow a user to start a live-money checkout from a sandbox button
    # if Render settings change between pricing lookup and the POST request.
    if requested_mode not in ("test", "live") or requested_mode != pay_mode:
        return {"error": "Payment mode changed or missing. Refresh the page before attempting checkout."}, 409
    # Do not reopen a previously reconciled sandbox payment, even through a
    # direct API call that bypasses the Parishioner button.
    if cert.payment_method == "PAYMONGO_TEST_RECONCILED":
        return {"error": "This test payment was reconciled. Coordinate actual payment with the parish office."}, 409

    expired_checkout_reference = None
    if (cert.payment_reference or "").startswith("cs_"):
        # Keep the existing session ID until PayMongo confirms its state.
        # QR-code expiry does not imply session expiry: active checkouts resume.
        try:
            prior = _paymongo_api("GET", "/v1/checkout_sessions/" + cert.payment_reference)["data"]["attributes"]
            prior_status = str(prior.get("status") or "").lower()
            prior_payments = prior.get("payments") or []
            prior_method = "PAYMONGO_" + pay_mode.upper() + "_PENDING"
            if (cert.payment_method != prior_method or
                    prior.get("livemode") is not (pay_mode == "live") or
                    prior.get("reference_number") != "PARISH-CERT-" + str(cert.id)):
                return {"error": "Previous checkout cannot be verified for this request and payment mode. Contact staff."}, 409
            has_paid = any(
                isinstance(p, dict) and
                str(p.get("attributes", p).get("status") or "").lower() == "paid"
                for p in prior_payments
            )
            if has_paid:
                return {"error": "Prior checkout may be paid. Await payment confirmation; do not retry."}, 409
            processing = any(
                isinstance(p, dict) and
                str(p.get("attributes", p).get("status") or "").lower() in {"pending", "processing"}
                for p in prior_payments
            )
            if processing:
                return {"error": "A previous payment attempt is still processing. Wait for PayMongo confirmation."}, 409
            if prior_status == "active":
                checkout_url = prior.get("checkout_url")
                if isinstance(checkout_url, str) and checkout_url.startswith("https://checkout.paymongo.com/"):
                    return {"checkoutUrl": checkout_url}
                return {"error": "PayMongo did not provide a safe URL for this checkout. Contact staff."}, 409
            if prior_status != "expired":
                return {"error": "The previous checkout state is unverified. No new session was created."}, 409
            if payload.get("replaceExpired") is not True:
                return {"error": "PayMongo confirms the previous session expired. Confirm before starting a replacement checkout.", "expired": True}, 409
            expired_checkout_reference = cert.payment_reference
        except Exception:
            app.logger.exception("Cannot safely verify previous PayMongo checkout")
            return {"error": "Unable to verify prior checkout. Do not retry until its state is known."}, 502
    price = int(cert.base_fee or 0)
    urgent = int(cert.urgent_fee or 0)
    total = int(cert.total_fee or 0)

    if price <= 0:
        return {
            "error": "This request has no approved payable certificate fee."
        }, 409

    if urgent < 0 or total != price + urgent:
        return {
            "error": "Stored request fee is inconsistent; contact staff."
        }, 409
    public_url = os.getenv("APP_BASE_URL", "").rstrip("/")
    if not public_url.startswith("https://"):
        return {"error": "APP_BASE_URL must be a public HTTPS address for PayMongo checkout."}, 503
    
    methods = [s.strip() for s in os.getenv("PAYMONGO_METHODS", "qrph").split(",") if s.strip()]

    if methods != ["qrph"]:
        return {
            "error": "Only QR Ph payments are supported."
        }, 503

    if not methods: return {"error": "No PayMongo methods configured"}, 500
    if pay_mode == 'live' and cert.total_fee <= 0:
        return {"error": "This request has no approved payable fee."}, 409
    body = {"data": {"attributes": {
        "billing": {"email": cert.requester_email, "name": cert.requester_name},
        "cancel_url": f"{public_url}/dashboard?checkout=cancelled&requestId={cert.id}",
        "success_url": f"{public_url}/dashboard?checkout=returned&requestId={cert.id}",
        "description": "Smart Parish certificate request #" + str(cert.id),
        "reference_number": "PARISH-CERT-" + str(cert.id),
        "line_items": [{"name": "Certificate request #"+str(cert.id), "quantity": 1, "currency": "PHP", "amount": total*100}],
        "payment_method_types": methods,
        "send_email_receipt": False,
        "show_description": True,
        "show_line_items": True
    }}}
    try:
        result = _paymongo_api("POST", "/v1/checkout_sessions", body)
        session = result["data"]
        sid = session["id"]
        if session.get('attributes', {}).get('livemode') is not (pay_mode == 'live'):
            raise ValueError('PayMongo checkout environment mismatch')
        url = session["attributes"]["checkout_url"]
        if not isinstance(url, str) or not url.startswith("https://checkout.paymongo.com/"):
            raise ValueError("Unexpected checkout URL")
        cert.payment_reference = sid
        cert.payment_method = "PAYMONGO_" + pay_mode.upper() + "_PENDING"
        if expired_checkout_reference:
            db.session.add(AuditLog(
                user="PAYMONGO_CHECKOUT",
                action=(f"Replaced provider-confirmed expired {pay_mode.upper()} checkout for request #{cert.id}: "
                        f"previous={expired_checkout_reference[:128]}, new={str(sid)[:128]}")[:500],
                document_id=cert.matched_document_id,
            ))
        db.session.commit()
        return {"checkoutUrl": url}
    except Exception:
        db.session.rollback()
        app.logger.exception("PayMongo checkout creation failed")
        return {"error": "Unable to start PayMongo checkout; contact staff."}, 502


@app.route("/api/requests/<int:request_id>/reconcile-test-payment", methods=["POST"])
def api_reconcile_test_payment(request_id):
    """Audited correction of a *sandbox-only* payment, never real money.

    Only authorized Church Staff may remove a test-paid status from an
    approved, unreleased request. Historical PayMongo test ledger rows remain
    untouched; the previous checkout reference is retained in AuditLog.
    """
    denied = require_roles("STAFF")
    if denied:
        return denied
    payload = request.get_json(silent=True) or {}
    acknowledgement = payload.get("acknowledgement")
    reason = str(payload.get("reason") or "").strip()
    if acknowledgement != "NO_REAL_FUNDS_RECEIVED" or not 10 <= len(reason) <= 500:
        return {"error": "Confirm no real funds were collected and record a reason of 10–500 characters."}, 400

    try:
        actor = current_user_id()
        if not actor or int(actor) <= 0:
            return {"error": "Authenticated Church Staff ID required."}, 403
        cert = (CertificateRequest.query.filter_by(id=request_id)
                .with_for_update().one_or_none())
        if not cert:
            return {"error": "Request not found."}, 404
        if not staff_can_access_request(cert):
            return {"error": "Forbidden."}, 403
        if cert.status not in {"Approved", "Ready"}:
            return {"error": "Only approved, unreleased requests may reconcile a test payment."}, 409
        if cert.payment_status != "Paid" or (cert.payment_method or "").upper() not in {"PAYMONGO_TEST", "DEMO"}:
            return {"error": "Only a recorded sandbox-only payment may be reconciled here."}, 409

        previous_reference = str(cert.payment_reference or "")[:128]
        previous_method = cert.payment_method
        previous_remarks = str(cert.remarks or "")[:300]
        cert.payment_status = "Unpaid"
        cert.payment_method = "PAYMONGO_TEST_RECONCILED"
        # Clearing the active checkout reference prevents a delayed test
        # webhook from marking the same request Paid again.
        cert.payment_reference = None
        cert.paid_at = None
        cert.remarks = ("Previous sandbox-only payment reconciled; no real money received. "
                        "An authorized actual cash receipt or live payment is required before release.")
        db.session.add(AuditLog(
            user=getattr(g, "user_email", None) or str(actor),
            action=(f"Reconciled TEST-ONLY payment request #{request_id}; "
                    f"previous method={previous_method}; checkout={previous_reference}; "
                    f"reason={reason[:200]}; earlier remarks={previous_remarks[:60]}")[:490],
            document_id=cert.matched_document_id))
        db.session.commit()
        return {
            "ok": True, "requestId": request_id, "requesterUserId": getattr(cert, "requester_user_id", None),
            "sacramentType": getattr(cert, "sacrament_type", None),
            "paymentStatus": cert.payment_status, "paymentMethod": cert.payment_method,
            "paymentReference": cert.payment_reference, "message": "Sandbox payment reconciled. Real payment is still required."
        }, 200
    except Exception:
        db.session.rollback()
        app.logger.exception("Sandbox payment reconciliation failed")
        return {"error": "Unable to reconcile this test payment. No payment status change committed."}, 500


@app.route("/api/requests/cash-capability", methods=["GET"])
def api_cash_receipt_capability():
    """Read-only Staff capability check. No receipt or database state is changed."""
    denied = require_roles("STAFF")
    if denied:
        return denied
    if os.getenv("PARISH_CASH_RECEIPTS") != "enabled":
        return {"enabled": False}, 200
    # Do not enable the Staff button if the SQL table or role migration is absent.
    try:
        actor_check = db.session.execute(text("""
            SELECT pg_get_constraintdef(oid)
            FROM pg_constraint
            WHERE conrelid = to_regclass('parish_private.cash_receipt_ledger')
              AND conname = 'cash_receipt_ledger_actor_role_check'
        """)).scalar()
        return {"enabled": bool(actor_check and "'STAFF'" in actor_check)}, 200
    except Exception:
        db.session.rollback()
        app.logger.exception("Cash ledger capability check failed")
        return {"enabled": False}, 200


@app.route("/api/requests/<int:request_id>/cash-receipt", methods=["POST"])
def api_record_cash_receipt(request_id):
    """Opt-in, office-scoped, append-only full cash receipts and reversals.

    Requires deploy/migrations/20261122_cash_receipts.sql. Receipt entry never
    updates or deletes a previous ledger row; a reversal is a NEW negative row.
    """
    denied = require_roles("STAFF")
    if denied:
        return denied
    if os.getenv("PARISH_CASH_RECEIPTS") != "enabled":
        return {"error": "Cash ledger is not enabled; do not mark cash paid manually."}, 503
    from sqlalchemy.exc import IntegrityError
    payload = request.get_json(silent=True) or {}
    action = payload.get("action")
    reference = str(payload.get("receiptNumber") or "").strip().upper()
    reason = str(payload.get("reason") or "").strip()
    if action not in {"record", "reverse"} or not re.fullmatch(r"[A-Z0-9][A-Z0-9-]{5,63}", reference):
        return {"error": "Enter a valid official receipt number and action."}, 400
    if not 5 <= len(reason) <= 500:
        return {"error": "Record a reason of 5–500 characters."}, 400
    try:
        actor = int(getattr(g, "user_id", "") or 0)
        if actor <= 0:
            return {"error": "Authenticated staff ID required."}, 403
        cert = (CertificateRequest.query.filter_by(id=request_id)
                .with_for_update().one_or_none())
        if not cert:
            return {"error": "Request not found."}, 404
        if not staff_can_access_request(cert):
            return {"error": "Forbidden."}, 403
        if cert.status not in {"Approved", "Ready"}:
            return {"error": "Only approved, unreleased requests may record or reverse cash."}, 409
        amount = int(cert.total_fee or 0) * 100
        if amount <= 0:
            return {"error": "A verified, positive certificate fee is required."}, 409

        if action == "record":
            if cert.payment_status == "Paid":
                return {"error": "This request is already paid."}, 409
            db.session.execute(text("""
                INSERT INTO parish_private.cash_receipt_ledger
                (request_id,entry_kind,receipt_number,amount_cents,
                 actor_user_id,actor_role,reason)
                VALUES (:rid,'receipt',:ref,:amount,:actor,:role,:reason)
            """), {"rid": request_id, "ref": reference, "amount": amount,
                    "actor": actor, "role": g.user_role, "reason": reason})
            cert.payment_status = "Paid"
            cert.payment_method = "CASH"
            cert.payment_reference = reference
            cert.paid_at = datetime.utcnow()
        else:
            if cert.payment_status != "Paid" or cert.payment_method != "CASH":
                return {"error": "No active cash receipt to reverse."}, 409
            original = db.session.execute(text("""
                SELECT id,amount_cents FROM parish_private.cash_receipt_ledger
                WHERE request_id=:rid AND receipt_number=:reference
                  AND entry_kind='receipt' FOR UPDATE
            """), {"rid": request_id, "reference": cert.payment_reference}).first()
            if not original or original.amount_cents != amount:
                return {"error": "Original receipt does not match this request."}, 409
            db.session.execute(text("""
                INSERT INTO parish_private.cash_receipt_ledger
                (request_id,entry_kind,receipt_number,amount_cents,
                 original_entry_id,actor_user_id,actor_role,reason)
                VALUES (:rid,'reversal',:ref,:amount,:original,:actor,:role,:reason)
            """), {"rid": request_id, "ref": reference, "amount": -amount,
                    "original": original.id, "actor": actor,
                    "role": g.user_role, "reason": reason})
            cert.payment_status = "Unpaid"
            cert.payment_method = "CASH_REVERSED"
            cert.paid_at = None
        db.session.add(AuditLog(user=g.user_email or str(actor),
                                action=f"Cash receipt {action} for request #{request_id}: {reference}; reason: {reason[:250]}",
                                document_id=cert.matched_document_id))
        db.session.commit()
        return {"ok": True, "requestId": request_id, "action": action,
                "requesterUserId": getattr(cert, "requester_user_id", None),
                "sacramentType": getattr(cert, "sacrament_type", None),
                "paymentStatus": cert.payment_status,
                "paymentMethod": cert.payment_method,
                "paymentReference": cert.payment_reference}, 200
    except IntegrityError:
        db.session.rollback()
        return {"error": "Receipt reference already used or reversal already recorded."}, 409
    except Exception:
        db.session.rollback()
        app.logger.exception("Cash receipt ledger operation failed")
        return {"error": "Cash receipt could not be recorded. No status change committed."}, 500


# ---------------------------------------------------------------------------
# Staff-verified QR Ph payments (deploy/migrations/20261203_qrph_staff_verified.sql)
# Real money paid to the parish's own QR Ph code. A parishioner's report never
# marks a request paid; a Staff member confirms it against the PayMongo dashboard.
# ---------------------------------------------------------------------------
_QRPH_TABLES_READY = False


def qrph_tables_ready():
    """True once both tables exist. to_regclass never raises, so no transaction is aborted."""
    global _QRPH_TABLES_READY
    if _QRPH_TABLES_READY:
        return True
    try:
        row = db.session.execute(text(
            "SELECT to_regclass('parish_private.qrph_payment_claim') IS NOT NULL "
            "AND to_regclass('parish_private.payment_qr_code') IS NOT NULL")).scalar()
    except Exception:
        db.session.rollback()
        return False
    _QRPH_TABLES_READY = bool(row)
    return _QRPH_TABLES_READY


def qrph_code_configured():
    if not qrph_tables_ready():
        return False
    return bool(db.session.execute(text(
        "SELECT 1 FROM parish_private.payment_qr_code WHERE id = 1")).scalar())




def qrph_claim_summary(request_id):
    """Latest payment report for a request, or None. Safe before the migration."""
    if not qrph_tables_ready():
        return None
    row = db.session.execute(text("""
        SELECT id, reference_number, amount_cents, status, submitted_at, reviewed_at,
               review_note, reversed_at, reversal_note
        FROM parish_private.qrph_payment_claim
        WHERE request_id = :rid ORDER BY submitted_at DESC, id DESC LIMIT 1
    """), {"rid": request_id}).mappings().first()
    if not row:
        return None
    note = row["reversal_note"] if row["status"] == "reversed" else row["review_note"]
    return {
        "id": row["id"], "referenceNumber": row["reference_number"],
        "amount": row["amount_cents"] / 100, "status": row["status"],
        "submittedAt": row["submitted_at"].isoformat() if row["submitted_at"] else None,
        "reviewedAt": (row["reversed_at"] or row["reviewed_at"]).isoformat()
        if (row["reversed_at"] or row["reviewed_at"]) else None,
        "reviewNote": note if row["status"] in {"rejected", "reversed"} else None,
    }


@app.route("/api/payment-qr", methods=["GET"])
def api_get_payment_qr():
    denied = require_roles("USER", "STAFF", "ADMIN")
    if denied:
        return denied
    if not qrph_tables_ready():
        return {"error": "QR Ph payments are not set up."}, 404
    row = db.session.execute(text(
        "SELECT mime, image, sha256 FROM parish_private.payment_qr_code WHERE id = 1")).first()
    if not row:
        return {"error": "The parish QR Ph code has not been uploaded."}, 404
    response = make_response(bytes(row.image))
    response.headers["Content-Type"] = row.mime
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Content-Disposition"] = "inline; filename=parish-qrph"
    return response


@app.route("/api/payment-qr", methods=["POST"])
def api_upload_payment_qr():
    denied = require_roles("ADMIN")
    if denied:
        return denied
    if not qrph_tables_ready():
        return {"error": "Apply the QR Ph migration first."}, 503
    upload = request.files.get("qr")
    if not upload:
        return {"error": "Choose the QR Ph image to upload."}, 400
    data = upload.read(qrph_payments.MAX_QR_BYTES + 1)
    if len(data) > qrph_payments.MAX_QR_BYTES:
        return {"error": "The image must be 2 MB or smaller."}, 400
    mime = qrph_payments.detect_image_mime(data)
    if not mime or len(data) < 100:
        return {"error": "Upload a PNG, JPEG or WebP image of the QR Ph code."}, 400
    import hashlib
    digest = hashlib.sha256(data).hexdigest()
    actor = current_user_id()
    db.session.execute(text("""
        INSERT INTO parish_private.payment_qr_code (id, mime, image, sha256, updated_by, updated_at)
        VALUES (1, :mime, :image, :sha, :actor, now())
        ON CONFLICT (id) DO UPDATE SET mime = EXCLUDED.mime, image = EXCLUDED.image,
            sha256 = EXCLUDED.sha256, updated_by = EXCLUDED.updated_by, updated_at = now()
    """), {"mime": mime, "image": data, "sha": digest, "actor": actor})
    db.session.add(AuditLog(user=g.user_email or str(actor),
                            action=f"Parish QR Ph code uploaded (sha256 {digest[:12]})"))
    db.session.commit()
    return {"ok": True, "sha256": digest}, 200


@app.route("/api/requests/<int:request_id>/qrph-claim", methods=["POST"])
def api_submit_qrph_claim(request_id):
    denied = require_roles("USER")
    if denied:
        return denied
    if not qrph_code_configured():
        return {"error": "QR Ph payment is not available yet. Please pay at the parish office."}, 503
    payload = request.get_json(silent=True) or {}
    reference = qrph_payments.normalize_reference(payload.get("referenceNumber"))
    if not reference:
        return {"error": "Enter the reference number from your GCash, Maya or bank receipt (6–40 letters and numbers)."}, 400
    from sqlalchemy.exc import IntegrityError
    try:
        cert = (CertificateRequest.query.filter_by(id=request_id).with_for_update().one_or_none())
        if not cert:
            return {"error": "Request not found."}, 404
        if cert.requester_user_id != current_user_id():
            return {"error": "Forbidden."}, 403
        if cert.status not in {"Approved", "Ready"}:
            return {"error": "You can pay once the parish approves your request."}, 409
        if cert.payment_status == "Paid":
            return {"error": "This request is already paid."}, 409
        amount = qrph_charge_cents(cert)
        if amount <= 0:
            return {"error": "This request has no fee to pay online."}, 409
        recent = db.session.execute(text("""
            SELECT count(*) FROM parish_private.qrph_payment_claim
            WHERE request_id = :rid AND submitted_at > now() - interval '1 day'
        """), {"rid": request_id}).scalar()
        if recent >= qrph_payments.CLAIMS_PER_REQUEST_PER_DAY:
            return {"error": "Too many payment reports today. Please contact the parish office."}, 429
        used = db.session.execute(text("""
            SELECT 1 FROM parish_private.qrph_payment_claim
            WHERE reference_number = :ref AND status IN ('confirmed', 'reversed')
        """), {"ref": reference}).scalar()
        if used:
            return {"error": "That reference number was already used for another payment."}, 409
        db.session.execute(text("""
            INSERT INTO parish_private.qrph_payment_claim
                (request_id, reference_number, amount_cents, submitted_by)
            VALUES (:rid, :ref, :amount, :uid)
        """), {"rid": request_id, "ref": reference, "amount": amount, "uid": current_user_id()})
        db.session.add(AuditLog(user=g.user_email or str(current_user_id()),
                                action=f"QR Ph payment reported for request #{request_id}: ref {reference}, PHP {amount // 100} paid (fee PHP {int(cert.total_fee or 0)})"))
        db.session.commit()
        return {"ok": True, "claim": qrph_claim_summary(request_id)}, 201
    except IntegrityError:
        db.session.rollback()
        return {"error": "A payment report for this request is already waiting for Staff review."}, 409
    except Exception:
        db.session.rollback()
        app.logger.exception("QR Ph claim failed")
        return {"error": "Your payment report could not be saved. Please try again."}, 500


@app.route("/api/requests/<int:request_id>/qrph-review", methods=["POST"])
def api_review_qrph_claim(request_id):
    denied = require_roles("STAFF")
    if denied:
        return denied
    if not qrph_tables_ready():
        return {"error": "QR Ph payments are not set up."}, 503
    payload = request.get_json(silent=True) or {}
    action = payload.get("action")
    note = qrph_payments.clean_note(payload.get("note"))
    if action not in qrph_payments.REVIEW_ACTIONS:
        return {"error": "Choose confirm, reject or reverse."}, 400
    if not note:
        return {"error": "Write a note of 5–500 characters (what you checked in PayMongo)."}, 400
    from sqlalchemy.exc import IntegrityError
    try:
        actor = int(getattr(g, "user_id", "") or 0)
        if actor <= 0:
            return {"error": "Authenticated staff ID required."}, 403
        cert = (CertificateRequest.query.filter_by(id=request_id).with_for_update().one_or_none())
        if not cert:
            return {"error": "Request not found."}, 404
        if not staff_can_access_request(cert):
            return {"error": "Forbidden."}, 403
        wanted = "confirmed" if action == "reverse" else "submitted"
        claim = db.session.execute(text("""
            SELECT id, reference_number, amount_cents, status FROM parish_private.qrph_payment_claim
            WHERE request_id = :rid AND status = :status
            ORDER BY submitted_at DESC, id DESC LIMIT 1 FOR UPDATE
        """), {"rid": request_id, "status": wanted}).mappings().first()
        if not claim:
            return {"error": "No payment report to review." if action != "reverse"
                    else "No confirmed QR Ph payment to reverse."}, 409
        new_status, error = qrph_payments.review_transition(
            action, claim["status"], cert.payment_status, cert.payment_method)
        if error:
            return {"error": error}, 409
        if action == "confirm":
            if cert.status not in {"Approved", "Ready"}:
                return {"error": "Only approved, unreleased requests can be confirmed as paid."}, 409
            if int(claim["amount_cents"]) not in {int(cert.total_fee or 0) * 100, qrph_charge_cents(cert)}:
                return {"error": "The fee changed after this report. Reject it and ask the parishioner to pay the current amount."}, 409
        if action == "reverse":
            db.session.execute(text("""
                UPDATE parish_private.qrph_payment_claim
                SET status = 'reversed', reversed_by = :actor, reversed_at = now(), reversal_note = :note
                WHERE id = :id
            """), {"actor": actor, "note": note, "id": claim["id"]})
            cert.payment_status = "Unpaid"
            cert.payment_method = "QRPH_REVERSED"
            cert.paid_at = None
        else:
            db.session.execute(text("""
                UPDATE parish_private.qrph_payment_claim
                SET status = :status, reviewed_by = :actor, reviewed_role = :role,
                    reviewed_at = now(), review_note = :note
                WHERE id = :id
            """), {"status": new_status, "actor": actor, "role": g.user_role,
                    "note": note, "id": claim["id"]})
            if action == "confirm":
                cert.payment_status = "Paid"
                cert.payment_method = "QRPH_VERIFIED"
                cert.payment_reference = ("QRPH-" + claim["reference_number"])[:100]
                cert.paid_at = datetime.utcnow()
        db.session.add(AuditLog(user=g.user_email or str(actor),
                                action=f"QR Ph payment {new_status} for request #{request_id}: "
                                       f"ref {claim['reference_number']}; note: {note[:250]}",
                                document_id=cert.matched_document_id))
        db.session.commit()
        return {"ok": True, "requestId": request_id, "action": action,
                "requesterUserId": getattr(cert, "requester_user_id", None),
                "sacramentType": getattr(cert, "sacrament_type", None),
                "paymentStatus": cert.payment_status,
                "paymentMethod": cert.payment_method,
                "paymentReference": cert.payment_reference,
                "claim": qrph_claim_summary(request_id)}, 200
    except IntegrityError:
        db.session.rollback()
        return {"error": "That reference number was already confirmed for another request."}, 409
    except Exception:
        db.session.rollback()
        app.logger.exception("QR Ph review failed")
        return {"error": "The review could not be saved. Nothing was changed."}, 500


# PAYPAL_CHECKOUT_V1: server-created order, server-side capture and checks.


def paypal_charge_cents(cert):
    """Amount PayPal actually charges. Normally the full fee; during the defense
    PAYMENT_DEMO_CHARGE_PHP (1-1000) charges that small amount instead, while the
    screens and receipt keep showing the published fee."""
    full = int(cert.total_fee or 0) * 100
    demo = demo_charge_cents()
    return min(full, demo) if demo and full > 0 else full


def _paypal_finish(cert, order, mode, actor):
    """Mark the request Paid only after PayPal's own answer is checked."""
    capture_id, problem = paypal_payments.verified_capture(order, cert.id, paypal_charge_cents(cert))
    if problem == "pending":
        db.session.commit()
        return {"ok": False, "pending": True, "paymentStatus": cert.payment_status,
                "message": "PayPal is still processing this payment. Do not pay again."}, 202
    if problem:
        db.session.rollback()
        return {"error": problem}, 409
    cert.payment_status = "Paid"
    cert.payment_method = paypal_payments.method_name(mode)
    cert.payment_reference = capture_id
    cert.paid_at = datetime.utcnow()
    db.session.add(AuditLog(user=actor, action=f"PayPal {mode} payment verified for request #{cert.id}: capture {capture_id}",
                            document_id=cert.matched_document_id))
    db.session.commit()
    return {"ok": True, "requestId": cert.id, "requesterUserId": cert.requester_user_id,
            "sacramentType": cert.sacrament_type, "paymentStatus": cert.payment_status,
            "paymentMethod": cert.payment_method, "paymentReference": cert.payment_reference}, 200


@app.route("/api/requests/<int:request_id>/certificate-view", methods=["GET"])
def api_released_certificate_view(request_id):
    """After pickup, the parishioner may view their certificate again: a
    watermarked, reduced-size image for viewing only (no PDF, no download)."""
    denied = require_roles("USER")
    if denied:
        return denied
    cert = db.session.get(CertificateRequest, request_id)
    if not cert or cert.requester_user_id != current_user_id():
        return {"error": "Request not found."}, 404
    if cert.status != "Released":
        return {"error": "You can view your certificate after you pick it up at the parish office."}, 409
    document = db.session.get(Document, cert.matched_document_id) if cert.matched_document_id else None
    if not document or not document.active:
        return {"error": "The parish record for this certificate is not available for viewing. Please ask the parish office."}, 404
    try:
        png = official_preview_png(document)
    except Exception:
        app.logger.exception("Certificate view failed for request %s", request_id)
        return {"error": "The certificate could not be shown right now."}, 503
    db.session.add(AuditLog(user=g.user_email or "USER", action=f"Released certificate viewed for request #{request_id}",
                            document_id=document.id))
    db.session.commit()
    response = jsonify({"image": "data:image/png;base64," + base64.b64encode(png).decode("ascii")})
    response.headers["Cache-Control"] = "private, no-store, max-age=0"
    return response, 200


@app.route("/api/requests/<int:request_id>/paypal-order", methods=["POST"])
def api_paypal_order(request_id):
    denied = require_roles("USER")
    if denied:
        return denied
    try:
        mode = paypal_payments.paypal_mode()
    except ValueError:
        return {"error": "PayPal payment is not available right now. Please pay at the parish office."}, 503
    public_url = os.getenv("APP_BASE_URL", "").rstrip("/")
    if not public_url.startswith("https://"):
        return {"error": "PayPal needs the site's HTTPS address (APP_BASE_URL)."}, 503
    cert = db.session.query(CertificateRequest).filter_by(id=request_id).with_for_update().one_or_none()
    if not cert:
        return {"error": "Request not found."}, 404
    if cert.requester_user_id != current_user_id():
        return {"error": "Forbidden."}, 403
    if cert.status not in {"Approved", "Ready"}:
        return {"error": "Payment opens after the parish office approves your request."}, 409
    if cert.payment_status == "Paid":
        return {"error": "This request is already paid."}, 409
    if paypal_charge_cents(cert) <= 0:
        return {"error": "This request has no fee to pay."}, 409
    try:
        # Reuse an unfinished order so the parishioner can never pay twice.
        order = None
        if cert.payment_method == paypal_payments.method_name(mode, pending=True) and cert.payment_reference:
            order = _paypal_existing_order(cert)
        if order is not None:
            if order.get("status") == "COMPLETED":
                return _paypal_finish(cert, order, mode, g.user_email or "USER")
            if order.get("status") == "APPROVED":
                return _paypal_finish(cert, paypal_payments.capture_order(cert.payment_reference), mode, g.user_email or "USER")
            link = paypal_payments.approve_link(order)
            # Reuse an unpaid order only if it is for the amount charged now (the fee or demo charge may have changed).
            units = order.get("purchase_units") or [{}]
            same_amount = (units[0].get("amount") or {}).get("value") == paypal_payments.peso_value(paypal_charge_cents(cert))
            if link and same_amount and order.get("status") in {"CREATED", "PAYER_ACTION_REQUIRED"}:
                db.session.rollback()
                return {"approveUrl": link, "orderId": cert.payment_reference, "mode": mode}, 200
        order_id, link = paypal_payments.create_order(
            cert.id, paypal_charge_cents(cert),
            f"{(cert.sacrament_type or 'Certificate').title()} certificate - request IFI-REQ-{cert.id:04d}",
            f"{public_url}/dashboard?paypal=returned&requestId={cert.id}",
            f"{public_url}/dashboard?paypal=cancelled&requestId={cert.id}")
    except paypal_payments.PayPalError as ex:
        db.session.rollback()
        app.logger.warning("PayPal order for request %s failed: %s", request_id, ex)
        return {"error": str(ex)}, 502
    if not order_id or not link:
        db.session.rollback()
        return {"error": "PayPal did not return a payment page."}, 502
    cert.payment_method = paypal_payments.method_name(mode, pending=True)
    cert.payment_reference = order_id
    db.session.add(AuditLog(user=g.user_email or "USER", action=f"PayPal {mode} order {order_id} created for request #{cert.id}",
                            document_id=cert.matched_document_id))
    db.session.commit()
    return {"approveUrl": link, "orderId": order_id, "mode": mode}, 200


def _paypal_existing_order(cert):
    """Read the request's saved PayPal order. None when PayPal no longer has it:
    unpaid orders expire at PayPal, while completed orders stay readable, so a
    missing order was never paid and a fresh one may be started."""
    try:
        return paypal_payments.get_order(cert.payment_reference)
    except paypal_payments.PayPalError as ex:
        if "HTTP 404" not in str(ex):
            raise
        app.logger.warning("PayPal order for request %s no longer exists; a new one can be started", cert.id)
        return None


@app.route("/api/requests/<int:request_id>/paypal-check", methods=["POST"])
def api_paypal_check(request_id):
    """Confirm a PayPal payment the parishioner approved but whose return page never
    finished (closed tab, phone switched apps, signed out). Asks PayPal directly;
    the request is marked Paid only by _paypal_finish's checks."""
    denied = require_roles("USER", "STAFF")
    if denied:
        return denied
    try:
        mode = paypal_payments.paypal_mode()
    except ValueError:
        return {"error": "PayPal is not configured."}, 503
    cert = db.session.query(CertificateRequest).filter_by(id=request_id).with_for_update().one_or_none()
    if not cert:
        return {"error": "Request not found."}, 404
    if g.user_role == "USER" and cert.requester_user_id != current_user_id():
        db.session.rollback()
        return {"error": "Forbidden."}, 403
    if g.user_role == "STAFF" and not staff_can_access_request(cert):
        db.session.rollback()
        return {"error": "Forbidden."}, 403
    if cert.payment_status == "Paid":
        db.session.rollback()
        return {"ok": True, "paymentStatus": "Paid", "paymentMethod": cert.payment_method,
                "paymentReference": cert.payment_reference}, 200
    if cert.payment_method != paypal_payments.method_name(mode, pending=True) or not cert.payment_reference:
        db.session.rollback()
        return {"ok": True, "paymentStatus": cert.payment_status, "checked": False}, 200
    actor = g.user_email or g.user_role
    try:
        order = _paypal_existing_order(cert)
        if order is None:
            db.session.rollback()
            return {"ok": True, "paymentStatus": cert.payment_status, "expired": True,
                    "message": "The earlier PayPal checkout expired without payment. You can pay again."}, 200
        if order.get("status") == "APPROVED":
            order = paypal_payments.capture_order(cert.payment_reference)
        elif order.get("status") != "COMPLETED":
            db.session.rollback()
            return {"ok": True, "paymentStatus": cert.payment_status, "awaitingPayer": True}, 200
    except paypal_payments.PayPalError as ex:
        db.session.rollback()
        app.logger.warning("PayPal check for request %s failed: %s", request_id, ex)
        return {"error": "PayPal could not be reached. Try again in a minute."}, 502
    return _paypal_finish(cert, order, mode, actor)


@app.route("/api/requests/<int:request_id>/paypal-capture", methods=["POST"])
def api_paypal_capture(request_id):
    denied = require_roles("USER")
    if denied:
        return denied
    try:
        mode = paypal_payments.paypal_mode()
    except ValueError:
        return {"error": "PayPal is not configured."}, 503
    order_id = str((request.get_json(silent=True) or {}).get("orderId") or "")
    cert = db.session.query(CertificateRequest).filter_by(id=request_id).with_for_update().one_or_none()
    if not cert:
        return {"error": "Request not found."}, 404
    if cert.requester_user_id != current_user_id():
        return {"error": "Forbidden."}, 403
    if cert.payment_status == "Paid" and cert.payment_method == paypal_payments.method_name(mode):
        db.session.rollback()
        return {"ok": True, "paymentStatus": "Paid", "paymentMethod": cert.payment_method,
                "paymentReference": cert.payment_reference}, 200
    # Only the order this request created can be captured: the return link alone proves nothing.
    if cert.payment_method != paypal_payments.method_name(mode, pending=True) or cert.payment_reference != order_id:
        db.session.rollback()
        return {"error": "This PayPal payment does not belong to this request."}, 409
    try:
        order = paypal_payments.capture_order(order_id)
    except paypal_payments.PayPalError as ex:
        db.session.rollback()
        app.logger.warning("PayPal capture for request %s failed: %s", request_id, ex)
        return {"error": str(ex) + " You were not charged twice; try again or ask the parish office."}, 502
    return _paypal_finish(cert, order, mode, g.user_email or "USER")


@app.route("/api/paypal/webhook-internal", methods=["POST"])
def api_paypal_webhook_internal():
    # Called only by the website's /api/paypal/webhook with the internal key.
    # The event is only a hint: the order is read back from PayPal before anything changes.
    if request.headers.get("X-User-Role") != "PAYPAL_WEBHOOK":
        return {"error": "Forbidden"}, 403
    try:
        mode = paypal_payments.paypal_mode()
    except ValueError:
        return {"error": "PayPal is not configured."}, 503
    data = request.get_json(silent=True) or {}
    event = data.get("event") or {}
    headers = {k.lower(): str(v) for k, v in (data.get("headers") or {}).items()}
    try:
        if os.getenv("PAYPAL_WEBHOOK_ID") and not paypal_payments.verify_webhook(headers, event):
            return {"error": "Webhook signature not verified."}, 401
    except paypal_payments.PayPalError:
        return {"error": "PayPal could not verify the webhook."}, 503
    order_id = paypal_payments.order_id_from_webhook(event)
    if not order_id:
        return {"received": True}, 200
    cert = db.session.query(CertificateRequest).filter_by(
        payment_reference=order_id, payment_method=paypal_payments.method_name(mode, pending=True)
    ).with_for_update().one_or_none()
    if not cert:
        db.session.rollback()
        return {"received": True}, 200
    try:
        order = paypal_payments.get_order(order_id)
        if order.get("status") == "APPROVED":
            order = paypal_payments.capture_order(order_id)
    except paypal_payments.PayPalError:
        db.session.rollback()
        return {"error": "PayPal unavailable."}, 503
    return _paypal_finish(cert, order, mode, "PAYPAL_WEBHOOK")


@app.route("/api/paymongo/confirm-internal", methods=["POST"])
def paymongo_confirm_internal():
    # The public Next.js webhook verifies PayMongo's HMAC signature first.
    # The private Flask API additionally requires its internal key and reserved role.
    if request.headers.get("X-User-Role") != "PAYMONGO_WEBHOOK":
        return {"error": "Forbidden"}, 403
    data = request.get_json(silent=True) or {}
    session_id = str(data.get("checkoutSessionId") or "")
    try:
        pay_mode, _ = _paymongo_mode()
    except ValueError:
        return {"error": "PayMongo not configured"}, 503
    if data.get('mode') != pay_mode:
        return {"error": "Mode mismatch"}, 409
    if not re.fullmatch(r"cs_[A-Za-z0-9_-]{1,128}", session_id):
        return {"error": "Invalid checkout reference"}, 400
    return reconcile_checkout(session_id, pay_mode)


@app.post("/api/requests/<int:request_id>/payment-result")
def request_payment_result(request_id):
    cert = db.session.get(CertificateRequest, request_id)
    if g.user_role != "USER" or not cert or cert.requester_user_id != current_user_id():
        return {"error":"Not found"}, 404
    if cert.payment_status == "Paid":
        return {"paymentStatus":"Paid"}
    try:
        mode, _ = _paymongo_mode()
    except ValueError:
        return {"error":"Payment service unavailable"}, 503
    if not cert.payment_reference or cert.payment_method != "PAYMONGO_" + mode.upper() + "_PENDING":
        return {"paymentStatus":cert.payment_status}
    return reconcile_checkout(cert.payment_reference, mode)


def reconcile_checkout(session_id, pay_mode):
    # Lock the request until its ledger insert and payment status commit together.
    # Refuse ambiguous checkout IDs instead of crediting an arbitrary request.
    matching = CertificateRequest.query.filter_by(payment_reference=session_id).with_for_update().limit(2).all()
    if not matching:
        return {"error": "Unknown checkout session"}, 404
    if len(matching) != 1:
        return {"error": "Duplicate checkout reference; manual reconciliation required"}, 409
    cert = matching[0]
    if cert.payment_status == "Paid":
        return {"ok": True, "alreadyProcessed": True,
                "requestId": cert.id,
                "requesterUserId": getattr(cert, "requester_user_id", None),
                "sacramentType": getattr(cert, "sacrament_type", None),
                "paymentStatus": cert.payment_status,
                "paymentMethod": cert.payment_method,
                "paymentReference": cert.payment_reference}, 200
    if cert.status not in {"Approved", "Ready"}: return {"error": "Request not approved"}, 409
    try:
        # Independently query PayMongo; do not trust webhook client fields for amount.
        actual = _paymongo_api("GET", "/v1/checkout_sessions/" + session_id)["data"]["attributes"]
        if actual.get("livemode") is not (pay_mode == "live"): return {"error": "Payment environment mismatch"}, 409
        if actual.get("reference_number") != "PARISH-CERT-" + str(cert.id):
            return {"error": "Reference mismatch"}, 409
        price = int(cert.base_fee or 0)
        urgent = int(cert.urgent_fee or 0)
        total = int(cert.total_fee or 0)

        if price <= 0 or urgent < 0 or total != price + urgent:
            return {
                "error": "Stored request fee is inconsistent."
            }, 409

        payments = actual.get("payments") or []
        verified_payments = [
            p for p in payments if isinstance(p, dict) and
            p.get('attributes', p).get('status') == 'paid' and
            p.get('attributes', p).get('amount') == total * 100 and
            p.get('attributes', p).get('currency', 'PHP') == 'PHP' and
            isinstance(p.get('id'), str) and p['id'].startswith('pay_')
        ]
        if len(verified_payments) != 1:
            return {"error": "Verified paid transaction not found or ambiguous"}, 409
        provider_payment_id = verified_payments[0]['id']
        # An additive database migration installs this immutable financial ledger.
        # It is deliberately required: production confirmation fails closed if missing.
        prior = db.session.execute(text(
            'SELECT request_id, checkout_session_id, amount_cents, livemode '
            'FROM paymongo_verified_payment WHERE provider_payment_id = :pid'),
            {'pid': provider_payment_id}).fetchone()
        if prior and (prior[0] != cert.id or prior[1] != session_id or
                      prior[2] != total * 100 or bool(prior[3]) != (pay_mode == 'live')):
            return {"error": "Payment already allocated to another request"}, 409
        if not prior:
            db.session.execute(text(
                'INSERT INTO paymongo_verified_payment '
                '(provider_payment_id,checkout_session_id,request_id,amount_cents,currency,livemode,verified_at) '
                "VALUES (:pid,:sid,:rid,:amount,'PHP',:live,CURRENT_TIMESTAMP)"), {
                    'pid': provider_payment_id, 'sid': session_id, 'rid': cert.id,
                    'amount': total * 100, 'live': 1 if pay_mode == 'live' else 0})
        cert.payment_status = "Paid"
        cert.payment_method = "PAYMONGO_" + pay_mode.upper()
        cert.paid_at = datetime.utcnow()
        db.session.add(AuditLog(user="PAYMONGO_WEBHOOK", action=f"Verified PayMongo {pay_mode} payment for certificate #{cert.id}", document_id=cert.matched_document_id))
        db.session.commit()
        return {"ok": True, "requestId": cert.id,
                "requesterUserId": getattr(cert, "requester_user_id", None),
                "sacramentType": getattr(cert, "sacrament_type", None),
                "paymentStatus": cert.payment_status,
                "paymentMethod": cert.payment_method,
                "paymentReference": cert.payment_reference}, 200
    except Exception:
        db.session.rollback()
        app.logger.exception("PayMongo webhook verification failed")
        return {"error": "Unable to verify checkout against PayMongo"}, 502

if __name__ == "__main__":

    app.run(host="127.0.0.1", port=5000, debug=os.environ.get("FLASK_DEBUG") == "1")