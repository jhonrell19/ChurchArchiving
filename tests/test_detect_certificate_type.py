"""The certificate type comes from the scan's text, not from the open archive tab."""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "church_backend"))
from ocr_fields import detect_certificate_type  # noqa: E402

CONFIRMATION = """IGLESIA FILIPINA INDEPENDIENTE
CERTIFICATE OF CONFIRMATION
Name: Juan Dela Cruz
Date of Baptism: 12 March 1990
Date of Confirmation: 5 May 2005"""
BAPTISMAL = """IGLESIA FILIPINA INDEPENDIENTE
Baptismal Certificate
Name of Child: Ana Santos
Date of Baptism: 1 June 2001"""
MARRIAGE = "CERTIFICATE OF MARRIAGE\nHusband: Pedro Reyes\nWife: Maria Cruz"


def test_titles_decide_the_type():
    assert detect_certificate_type(CONFIRMATION) == "confirmation"
    assert detect_certificate_type(BAPTISMAL) == "baptismal"
    assert detect_certificate_type(MARRIAGE) == "marriage"


def test_confirmation_form_with_baptism_date_and_no_title():
    text = "Name: Juan\nDate of Baptism: 1990\nDate of Confirmation: 2005\nConfirmed by Rev. X"
    assert detect_certificate_type(text) == "confirmation"


def test_filipino_words_and_unclear_text():
    assert detect_certificate_type("Petsa ng kasal\nAsawang lalaki: husband") == "marriage"
    assert detect_certificate_type("Petsa ng binyag: 2001") == "baptismal"
    assert detect_certificate_type("") is None
    assert detect_certificate_type("Name: Juan") is None


def test_preview_and_batch_use_the_detected_type():
    server = (ROOT / "church_backend/server.py").read_text(encoding="utf-8")
    assert "detected = detect_certificate_type(text_value)" in server
    assert '"sacramentType": category' in server
    batch = (ROOT / "src/app/admin/components/BatchArchive.tsx").read_text(encoding="utf-8")
    assert "sacrament_type:row.type" in batch
    assert not re.search(r"sacrament_type:category,record_data", batch)
    page = (ROOT / "src/app/admin/components/ArchivesPage.tsx").read_text(encoding="utf-8")
    assert "sacrament_type: detectedType" in page
