"""Find My Record: server-side matching of request details to archive records.

The result is only ever "found", "multiple" or "none" plus an internal
confidence. Callers must never return record contents to a parishioner, and
a match is never proof of identity: Church Staff confirm every suggestion.
"""
from difflib import SequenceMatcher
import json
import re
import unicodedata

FOUND, MULTIPLE, NONE = "found", "multiple", "none"
_SUFFIXES = {"jr", "sr", "ii", "iii", "iv"}
DATE_KEYS = {"baptismal": "date_of_baptism", "confirmation": "date_of_confirmation", "marriage": "date_of_marriage"}
MONTHS = {m: i for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}


def tokens(name):
    """Case, accents, punctuation and spacing do not matter; suffixes are ignored."""
    plain = unicodedata.normalize("NFKD", name or "")
    plain = "".join(c for c in plain if not unicodedata.combining(c)).casefold()
    return [t for t in re.split(r"[^a-z]+", plain) if t and t not in _SUFFIXES]


def _same_token(a, b):
    return a == b or (min(len(a), len(b)) >= 4 and SequenceMatcher(None, a, b).ratio() >= 0.84)


def name_score(entered, recorded):
    """0..1. Word order, a missing middle name and small misspellings are tolerated."""
    a, b = tokens(entered), tokens(recorded)
    if not a or not b:
        return 0.0
    shorter, longer = (a, b) if len(a) <= len(b) else (b, a)
    matched = sum(1 for t in shorter if any(_same_token(t, u) for u in longer))
    overlap = matched / len(shorter)
    if len(shorter) == 1 and len(longer) > 1:
        overlap *= 0.6  # one shared word is weak evidence
    # Spacing variants ("Dela Cruz" / "Delacruz") count only when nearly identical;
    # a shared surname with a different first name must not score high.
    joined = max(SequenceMatcher(None, "".join(a), "".join(b)).ratio(),
                 SequenceMatcher(None, "".join(sorted(a)), "".join(sorted(b))).ratio())
    return round(max(overlap, joined if joined >= 0.9 else 0.0), 3)


def _year_month(text):
    """Pull (year, month) from '1990', '1990-03', '1990-03-12', 'March 12, 1990', '12/03/1990'."""
    text = (text or "").strip().lower()
    year = re.search(r"\b(1[89]\d{2}|20\d{2})\b", text)
    if not year:
        return None, None
    iso = re.fullmatch(r"(\d{4})-(\d{2})(?:-\d{2})?", text)
    if iso:
        return int(iso.group(1)), int(iso.group(2))
    word = re.search(r"\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b", text)
    return int(year.group(1)), MONTHS[word.group(1)] if word else None


def date_score(entered, recorded):
    """1 same year (and month when both known), 0.6 one year apart, 0 otherwise; 0.5 if unknown."""
    year_a, month_a = _year_month(entered)
    year_b, month_b = _year_month(recorded)
    if year_a is None or year_b is None:
        return 0.5
    gap = abs(year_a - year_b)
    if gap > 1:
        return 0.0
    score = 1.0 if gap == 0 else 0.6
    if gap == 0 and month_a and month_b and month_a != month_b:
        score = 0.75
    return score


def _record_data(document):
    try:
        data = json.loads(document.record_data or "{}")
    except (TypeError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _party_name(party):
    if not isinstance(party, dict):
        return ""
    return " ".join(str(party.get(k) or "") for k in ("first_name", "middle_name", "last_name")).strip()


def _party_parent(party, who):
    if not isinstance(party, dict):
        return ""
    return " ".join(str(party.get(f"{who}_{k}") or "") for k in ("first_name", "middle_name", "last_name")).strip()


def score_document(kind, entered, document):
    """Return (confidence 0..1, person_score). Missing archive details lower confidence."""
    data = _record_data(document)
    recorded_date = data.get(DATE_KEYS.get(kind, "")) or document.date_of_record or ""
    if kind == "marriage":
        husband, wife = data.get("husband"), data.get("wife")
        names = (_party_name(husband), _party_name(wife))
        if not all(names):  # template not filled: fall back to the record title
            joined = name_score(f"{entered['spouse1']} {entered['spouse2']}", document.person_name or "")
            person = joined
            parents = 0.0
        else:
            # Each spouse must match on their own; either order is accepted.
            straight = min(name_score(entered["spouse1"], names[0]), name_score(entered["spouse2"], names[1]))
            swapped = min(name_score(entered["spouse1"], names[1]), name_score(entered["spouse2"], names[0]))
            person = max(straight, swapped)
            ordered = (husband, wife) if straight >= swapped else (wife, husband)
            given = [(entered.get("spouse1Mother"), ordered[0], "mother"), (entered.get("spouse2Mother"), ordered[1], "mother"),
                     (entered.get("spouse1Father"), ordered[0], "father"), (entered.get("spouse2Father"), ordered[1], "father")]
            checked = [name_score(value, _party_parent(party, who)) for value, party, who in given
                       if value and _party_parent(party, who)]
            parents = sum(checked) / len(checked) if checked else 0.5
        confidence = 0.65 * person + 0.2 * date_score(entered.get("date"), recorded_date) + 0.15 * parents
        return round(confidence, 3), round(person, 3)

    person = max(name_score(entered["person"], document.person_name or ""),
                 name_score(entered["person"], data.get("child_name") or ""))
    father_on_file, mother_on_file = data.get("father_name") or "", data.get("mother_name") or ""
    father = name_score(entered.get("father"), father_on_file) if father_on_file else 0.4
    mother = name_score(entered.get("mother"), mother_on_file) if mother_on_file else 0.4
    confidence = (0.45 * person + 0.2 * father + 0.2 * mother
                  + 0.15 * date_score(entered.get("date"), recorded_date))
    return round(confidence, 3), round(person, 3)


def find_record(kind, entered, documents):
    """Return (outcome, best_document_id or None, confidence). Never record contents."""
    scored = []
    for document in documents:
        confidence, person = score_document(kind, entered, document)
        if person >= 0.8:
            scored.append((confidence, document.id))
    scored.sort(reverse=True)
    if not scored or scored[0][0] < 0.6:
        return NONE, None, scored[0][0] if scored else 0.0
    best, best_id = scored[0]
    runner_up = scored[1][0] if len(scored) > 1 else 0.0
    if best >= 0.8 and best - runner_up >= 0.1:
        return FOUND, best_id, best
    return MULTIPLE, best_id, best
