"""Staff-verified QR Ph payments (real money without a payment-gateway API).

The parish shows its own QR Ph code (from the PayMongo In-Store QR PH page).
A parishioner pays with GCash, Maya or a bank app and submits the transaction
reference number. Nothing is marked paid until a Staff member finds that
reference and amount in the parish's PayMongo dashboard and confirms it.

Pure helpers only; the routes live in server.py.
"""
from __future__ import annotations

import re

MAX_QR_BYTES = 2 * 1024 * 1024
REVIEW_ACTIONS = ("confirm", "reject", "reverse")
CLAIMS_PER_REQUEST_PER_DAY = 5


def normalize_reference(value) -> str | None:
    """Uppercase letters and digits only, 6-40 characters (spaces and dashes dropped)."""
    if not isinstance(value, str):
        return None
    cleaned = re.sub(r"[\s\-]", "", value).upper()
    return cleaned if re.fullmatch(r"[A-Z0-9]{6,40}", cleaned) else None


def detect_image_mime(data: bytes) -> str | None:
    """Accept PNG, JPEG or WebP by file signature (never by the uploaded name)."""
    if not data:
        return None
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def clean_note(value, minimum=5, maximum=500) -> str | None:
    if not isinstance(value, str):
        return None
    text = re.sub(r"\s+", " ", value).strip()
    return text if minimum <= len(text) <= maximum else None


def review_transition(action: str, claim_status: str, payment_status: str, payment_method: str | None):
    """Return (new_claim_status, error). Pure rule table for Staff review."""
    method = (payment_method or "").upper()
    if action == "confirm":
        if claim_status != "submitted":
            return None, "This payment report was already reviewed."
        if payment_status == "Paid":
            return None, "This request is already paid."
        return "confirmed", None
    if action == "reject":
        if claim_status != "submitted":
            return None, "This payment report was already reviewed."
        return "rejected", None
    if action == "reverse":
        if claim_status != "confirmed" or payment_status != "Paid" or method != "QRPH_VERIFIED":
            return None, "Only a confirmed QR Ph payment can be reversed."
        return "reversed", None
    return None, "Unknown action."
