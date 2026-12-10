"""The parish certificate layouts render from fictional archive records."""
import io
import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "church_backend"))

from PIL import Image  # noqa: E402
from official_preview import certificate_values, preview_png, render_certificate  # noqa: E402


def record(kind, **data):
    return SimpleNamespace(sacrament_type=kind, record_data=json.dumps(data), person_name="Fictional Person",
                           date_of_record="1990-03-12", priest="Rev. Fictional Priest",
                           book_number="7", page_number="21")


class OfficialPreviewTests(unittest.TestCase):
    def test_baptism_and_confirmation_use_parish_layout(self):
        for kind in ("baptismal", "confirmation"):
            pages = render_certificate(record(kind, child_name="Maria Halimbawa", sponsors="A\nB\nC\nD"))
            self.assertEqual(len(pages), 1)
            self.assertEqual(pages[0].size, (1275, 1650))

    def test_values_fall_back_to_document_columns(self):
        values = certificate_values(record("baptismal"))
        self.assertEqual(values["name"], "Fictional Person")
        self.assertEqual(values["date_of_sacrament"], "March 12, 1990")
        self.assertEqual((values["book"], values["page"]), ("7", "21"))

    def test_preview_is_a_reduced_png(self):
        png = preview_png(record("confirmation", child_name="Juan Halimbawa"))
        with Image.open(io.BytesIO(png)) as image:
            self.assertEqual(image.format, "PNG")
            self.assertEqual(image.width, 900)

    def test_other_types_are_refused(self):
        with self.assertRaises(ValueError):
            render_certificate(record("burial"))


if __name__ == "__main__":
    unittest.main()
