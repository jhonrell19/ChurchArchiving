"""PDF and Excel report exports: the monthly summary or the request list, never both."""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "church_backend"))
from report_exports import build_pdf, build_xlsx, summarize  # noqa: E402

ROWS = [dict(month="2026-12", type="baptismal", channel="online", status="Released", requests=3, collected=900),
        dict(month="2026-12", type="confirmation", channel="walk_in", status="Pending", requests=2, collected=0)]
DETAILS = [dict(reference="IFI-REQ-0020", date="2026-12-10 09:00", type="baptismal", channel="online",
                status="Released", payment="Paid", method="CASH", collected=300)]


def test_summary_totals():
    assert summarize(ROWS) == (5, 900, {"baptismal": 3, "confirmation": 2})


def test_xlsx_summary_export_has_no_request_list():
    import openpyxl
    book = openpyxl.load_workbook(build_xlsx("Requests created", "2026-12-01", "2026-12-19", ROWS, DETAILS, {}))
    assert book.sheetnames == ["Summary"]
    values = [[c.value for c in row] for row in book["Summary"].iter_rows()]
    assert ["Total", None, None, None, "=SUM(E7:E8)", "=SUM(F7:F8)"] in values
    assert not any(row[0] == "IFI-REQ-0020" for row in values)


def test_xlsx_list_export_has_only_the_request_list():
    import openpyxl
    book = openpyxl.load_workbook(build_xlsx("Requests created", "2026-12-01", "2026-12-19", ROWS, DETAILS, {},
                                             part="list"))
    assert book.sheetnames == ["Requests"]
    assert any(row[0] == "IFI-REQ-0020" for row in [[c.value for c in r] for r in book["Requests"].iter_rows()])


def _pdf_text(data):
    import fitz
    with fitz.open(stream=data, filetype="pdf") as doc:
        return "".join(page.get_text() for page in doc)


def test_pdf_summary_has_no_request_list():
    data = build_pdf("Requests created", "2026-12-01", "2026-12-19", ROWS, DETAILS, {"type": "baptismal"}).read()
    assert data.startswith(b"%PDF") and len(data) > 1500
    text = _pdf_text(data)
    assert "Monthly summary" in text and "IFI-REQ-0020" not in text and "Request list" not in text


def test_pdf_list_has_only_the_request_list():
    text = _pdf_text(build_pdf("Requests created", "2026-12-01", "2026-12-19", ROWS, DETAILS, {}, part="list").read())
    assert "IFI-REQ-0020" in text and "Monthly summary" not in text


def test_endpoint_uses_new_exports():
    source = (ROOT / "church_backend/office_reports.py").read_text(encoding="utf-8")
    assert "from report_exports import build_pdf, build_xlsx" in source
    assert 'reference=f"IFI-REQ-{rid:04d}"' in source
