"""Validation for requests Staff take at the parish office counter.

A walk-in request is an ordinary certificate request with no online account
(requester_user_id NULL, channel 'walk_in'). It never creates or edits a
historical archive record: Staff still match it to an existing record.
"""
from datetime import date, datetime
import re
import unicodedata
from zoneinfo import ZoneInfo

WALK_IN_TYPES = ("baptismal", "confirmation", "marriage")
RELATIONSHIPS = ("Self", "Child", "Parent", "Spouse", "Sibling", "Grandchild",
                 "Authorized representative", "Other relative")
_EMAIL = re.compile(r"[^@\s]{1,64}@[^@\s]+\.[A-Za-z]{2,}")


def valid_person_name(name):
    """Same rule as online requests: letters, spaces, . - ' only."""
    return (2 <= len(name) <= 150 and any(c.isalpha() for c in name)
            and all(c.isalpha() or unicodedata.category(c).startswith("M")
                    or c in " .-'’" for c in name))


def clean_name(value):
    return " ".join(value.split()) if isinstance(value, str) else ""


def approximate_date(value, today=None):
    """Accept YYYY, YYYY-MM or YYYY-MM-DD, not in the future, from 1850.

    Returns the cleaned string, None when blank, or raises ValueError.
    People rarely know the exact sacrament date; never force one.
    """
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if not isinstance(value, str):
        raise ValueError("Enter the year, or the month and year, of the sacrament.")
    text = value.strip()
    today = today or datetime.now(ZoneInfo("Asia/Manila")).date()
    match = re.fullmatch(r"(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?", text)
    if not match:
        raise ValueError("Enter the year (1990), month and year (1990-03), or full date (1990-03-12).")
    year, month, day = (int(part) if part else None for part in match.groups())
    if year < 1850:
        raise ValueError("Enter a year from 1850 onward.")
    try:
        earliest = date(year, month or 1, day or 1)
    except ValueError:
        raise ValueError("That date does not exist. Check the month and day.") from None
    if earliest > today:
        raise ValueError("The sacrament date cannot be in the future.")
    return text


def ph_mobile(value):
    """09XXXXXXXXX / +639XXXXXXXXX / 639XXXXXXXXX -> +639XXXXXXXXX; blank -> None."""
    digits = re.sub(r"[\s()-]", "", value or "") if isinstance(value, str) else ""
    if not digits:
        return None
    if re.fullmatch(r"09\d{9}", digits):
        return "+63" + digits[1:]
    if re.fullmatch(r"\+?639\d{9}", digits):
        return "+" + digits.lstrip("+")
    raise ValueError("Enter a Philippine mobile number like 09171234567, or leave it blank.")


def validate_walk_in(data, allowed_types):
    """Return (fields, None) or (None, message). Only what Staff typed is stored."""
    if not isinstance(data, dict):
        return None, "Send the walk-in details as JSON."
    sacrament = str(data.get("sacramentType") or "").strip().lower()
    if sacrament not in WALK_IN_TYPES or sacrament not in allowed_types:
        return None, "Choose baptismal, confirmation, or marriage certificate."

    requester = clean_name(data.get("requesterName"))
    if not valid_person_name(requester):
        return None, "Enter the full name of the person requesting the certificate."
    relationship = str(data.get("relationship") or "Self").strip()
    if relationship not in RELATIONSHIPS:
        return None, "Choose the requester's relationship to the person on the record."
    try:
        mobile = ph_mobile(data.get("contactNumber"))
        record_date = approximate_date(data.get("recordDateHint"))
    except ValueError as exc:
        return None, str(exc)
    email = str(data.get("requesterEmail") or "").strip() or None
    if email and (len(email) > 200 or not _EMAIL.fullmatch(email)):
        return None, "Enter a valid email address, or leave it blank."

    father = clean_name(data.get("fatherName")) or None
    mother = clean_name(data.get("motherName")) or None
    if sacrament == "marriage":
        spouse1, spouse2 = clean_name(data.get("spouse1Name")), clean_name(data.get("spouse2Name"))
        if not (valid_person_name(spouse1) and valid_person_name(spouse2)):
            return None, "Enter the full names of both spouses."
        person = f"{spouse1} and {spouse2}"
        father = mother = None  # asked later only if the archive search is unclear
    else:
        person = clean_name(data.get("personName"))
        if not valid_person_name(person):
            return None, "Enter the full name on the church record."
    for label, value in (("Father's", father), ("Mother's", mother)):
        if value and not valid_person_name(value):
            return None, f"{label} name may use letters, spaces, apostrophes, periods or hyphens only."

    purpose = " ".join(str(data.get("purpose") or "").split())[:200] or "Walk-in request at the parish office"
    details = f"Walk-in at the parish office. Requester is the {relationship.lower()} of the person on the record."
    if relationship == "Self":
        details = "Walk-in at the parish office. Requester is the person on the record."
    return {
        "sacrament_type": sacrament, "requester_name": requester, "requester_email": email,
        "contact_number": mobile, "person_name": person, "father_full_name": father,
        "mother_full_name": mother, "record_date_hint": record_date, "purpose": purpose,
        "record_details": details,
    }, None
