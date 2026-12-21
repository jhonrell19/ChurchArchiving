"""Phone photos of a printed (fictional) certificate: OCR leaves specks before labels
("/ Name of Child", "j Date of Birth") and after dates ("April 21, 2019 Es").
The label reader must still find every field. Text below is real Tesseract output
from a photo of a FICTIONAL SAMPLE RECORD used for system testing."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "church_backend"))
from ocr_fields import parse_official_form_fields, parse_date  # noqa: E402

PHOTO_OCR = """|
IGLESIA FILIPINA INDEPENDIENTE
Parish of Our Lady of the Assumption, Maragondon, Cavite
yy CERTIFICATE OF BAPTISM
Registry: Book 14, Page 22, Entry 61
/ Name of Child: Liza Mae Dimaculangan
j Date of Birth: March 14, 2019
fd Place of Birth: Maragondon, Cavite
Father's Name: Rogelio P. Dimaculangan
: Mother\u2019s Maiden Name: Teresita A. Villafuerte
Address: Brgy. Pinagsanhan A, Maragondon, Cavite
Date of Baptism: April 21, 2019 Es
Sponsors: Arnel B. Cruzado, Marites L. Bautista
Officiating Priest: Rev. Fr. Raymundo T. Alcaraz
| FICTIONAL SAMPLE RECORD - FOR SYSTEM TESTING ONLY |
"""


class PhotoNoiseTests(unittest.TestCase):
    def test_every_field_is_found_despite_specks(self):
        result = parse_official_form_fields(PHOTO_OCR, "baptismal")
        record, archive = result["recordData"], result["archiveFields"]
        self.assertEqual(record["child_name"], "Liza Mae Dimaculangan")
        self.assertEqual(record["date_of_birth"], "2019-03-14")
        self.assertEqual(record["place_of_birth"], "Maragondon, Cavite")
        self.assertEqual(record["father_name"], "Rogelio P. Dimaculangan")
        self.assertEqual(record["mother_name"], "Teresita A. Villafuerte")
        self.assertEqual(record["date_of_baptism"], "2019-04-21")
        self.assertEqual(record["sponsors"], ["Arnel B. Cruzado", "Marites L. Bautista"])
        self.assertEqual(archive["priest"], "Rev. Fr. Raymundo T. Alcaraz")

    def test_date_with_trailing_mark_but_ambiguous_numbers_still_rejected(self):
        self.assertEqual(parse_date("April 21, 2019 Es"), "2019-04-21")
        self.assertEqual(parse_date("03/04/2019"), "")


if __name__ == "__main__":
    unittest.main()
