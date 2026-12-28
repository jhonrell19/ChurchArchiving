"""Recipient verification at certificate pickup (panel revision, 23 Dec 2026).

A ticked "ID checked" box is not proof. Before Staff can release a certificate,
the system checks the presented government ID against the request:

1. ID number connection: the parishioner registered the ID type and number when
   requesting. Staff re-type the number from the card; it must give the same
   keyed hash (HMAC-SHA256). Full numbers are never stored, only the last 4.
2. Name connection: the name printed on the ID must match the requester's name
   (fuzzy match, same rules as Find My Record) unless a representative collects,
   or parent/guardian, in which case the requester's registered ID number must
   still match and a letter or proof of relationship must be shown.
3. Validity: the ID must be an accepted government ID and not expired.
4. National ID (PhilID / ePhilID): authenticity is checked with PSA's PhilSys
   Check (verify.philsys.gov.ph), which verifies the PSA digital signature in the
   card's QR code. Only the result "Verified" passes.

Every attempt, passed or failed, is stored as evidence (append-only).
"""
import hashlib
import hmac
import os
import re
from datetime import date

from archive_matching import name_score

# Accepted government-issued IDs. "expires" means the card prints an expiry date.
ACCEPTED_IDS = {
    "PhilID / ePhilID (National ID)": {"expires": False, "philsys": True},
    "Philippine Passport": {"expires": True},
    "Driver's License (LTO)": {"expires": True},
    "UMID": {"expires": False},
    "SSS ID": {"expires": False},
    "PRC ID": {"expires": True},
    "Postal ID": {"expires": True},
    "Voter's ID / Certification": {"expires": False},
    "Senior Citizen ID": {"expires": False},
    "PWD ID": {"expires": True},
}
PHILSYS_RESULTS = ("Verified", "Deactivated card", "QR code could not be read")
RECIPIENT_ROLES = ("Requester", "Authorized representative", "Parent or guardian")
NAME_MATCH_THRESHOLD = 0.85
VERIFICATION_VALID_MINUTES = 30


def normalize_id_number(value):
    """Upper-case letters and digits only; 4-30 characters, else ''."""
    cleaned = re.sub(r"[^A-Z0-9]", "", str(value or "").upper())
    return cleaned if 4 <= len(cleaned) <= 30 else ""


def _key():
    # Derived from the API's internal secret so no new secret is needed. Changing
    # FLASK_INTERNAL_KEY makes earlier registrations unmatchable (staff then see
    # "registered ID does not match" and can report or ask the requester).
    secret = os.environ.get("FLASK_INTERNAL_KEY", "")
    if not secret:
        raise RuntimeError("FLASK_INTERNAL_KEY is not configured")
    return hashlib.sha256(b"smart-parish-id-claim-v1|" + secret.encode()).digest()


def id_hash(id_type, number):
    # O/0 and I/1 look alike on cards and OCR mixes them up, so they compare equal.
    comparable = normalize_id_number(number).translate(str.maketrans("OI", "01"))
    message = f"{id_type}|{comparable}".encode()
    return hmac.new(_key(), message, hashlib.sha256).hexdigest()


def validate_claim(id_type, number):
    """Check what the parishioner registers at request time. Returns
    (claim_fields, error)."""
    if id_type not in ACCEPTED_IDS:
        return None, "Choose the government ID you will present at pickup."
    normalized = normalize_id_number(number)
    if not normalized:
        return None, "Enter the ID number exactly as printed on your ID (4 to 30 letters or digits)."
    return {"id_type": id_type, "id_last4": normalized[-4:], "id_hash": id_hash(id_type, normalized)}, None


def evaluate(*, role, name_on_id, id_type, id_number, id_expiry, philsys_result,
             requester_name, claim, requester_id_number=None, authorization_letter=False, today=None):
    """Run every check. Returns (passed, checks) where checks is a list of
    {"check", "ok", "detail"} shown to Staff and stored as evidence."""
    today = today or date.today()
    checks = []

    def add(label, ok, detail):
        checks.append({"check": label, "ok": bool(ok), "detail": detail})

    add("Recipient type", role in RECIPIENT_ROLES, role if role in RECIPIENT_ROLES else "Unknown recipient type")
    rules = ACCEPTED_IDS.get(id_type)
    add("Accepted government ID", rules is not None,
        id_type if rules else "Not on the parish's accepted government ID list")
    normalized = normalize_id_number(id_number)
    add("ID number entered", bool(normalized), "Typed from the card" if normalized else "Missing or invalid ID number")

    if rules and rules.get("expires"):
        if not isinstance(id_expiry, date):
            add("Not expired", False, "Enter the expiry date printed on the ID")
        else:
            add("Not expired", id_expiry >= today, f"Valid until {id_expiry:%B %d, %Y}"
                if id_expiry >= today else f"Expired on {id_expiry:%B %d, %Y}")
    elif rules:
        add("Not expired", True, "This ID type has no expiry date")

    if rules and rules.get("philsys"):
        add("PhilSys Check (PSA signature)", philsys_result == "Verified",
            "PhilSys Check: Verified" if philsys_result == "Verified"
            else f"PhilSys Check: {philsys_result or 'not done'}. Only Verified is accepted.")

    score = name_score(name_on_id or "", requester_name or "")
    if role in ("Authorized representative", "Parent or guardian"):
        # Someone else collects with their own ID, so their name will differ. They
        # must show why they may collect, and know the requester's registered ID.
        if role == "Authorized representative":
            add("Authorization letter", bool(authorization_letter),
                "Signed authorization letter from the requester seen" if authorization_letter
                else "A representative must bring the requester's signed authorization letter")
        else:
            add("Proof of relationship", bool(authorization_letter),
                "Birth certificate or guardianship document seen" if authorization_letter
                else "A parent or guardian must bring a birth certificate or guardianship document")
        if claim is None:
            add("Requester's ID matches the request", False,
                "No ID was registered with this request; the requester must collect in person")
        else:
            ok = bool(normalize_id_number(requester_id_number)) and hmac.compare_digest(
                id_hash(claim["id_type"], requester_id_number), claim["id_hash"])
            add("Requester's ID matches the request", ok,
                f"Matches the registered {claim['id_type']} ending {claim['id_last4']}" if ok
                else f"Does not match the registered {claim['id_type']} ending {claim['id_last4']}")
    else:
        add("Name on ID matches the requester", score >= NAME_MATCH_THRESHOLD,
            f"Matches {requester_name}" if score >= NAME_MATCH_THRESHOLD
            else f"Name on ID does not match the requester ({requester_name})")
        if claim is None:
            # Walk-ins and requests made before this feature: the name and validity
            # checks still apply, and the record says no ID was registered.
            add("ID matches the request", True,
                "No ID registered (walk-in, or requested before 23 Dec 2026); name and validity checked only")
        else:
            ok = (id_type == claim["id_type"] and bool(normalized)
                  and hmac.compare_digest(id_hash(id_type, normalized), claim["id_hash"]))
            add("ID matches the request", ok,
                f"Same {claim['id_type']} ending {claim['id_last4']} registered with the request" if ok
                else f"Request registered a {claim['id_type']} ending {claim['id_last4']}; this ID is different")
    return all(c["ok"] for c in checks), checks
