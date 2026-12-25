"""Reading a government ID photo's OCR text: type, number and expiry are found
locally; Gemini only gets text with numbers hidden and returns type and name."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "church_backend"))
import id_reader  # noqa: E402
from recipient_verification import ACCEPTED_IDS  # noqa: E402

TYPES = list(ACCEPTED_IDS)
LICENSE = """REPUBLIC OF THE PHILIPPINES
DEPARTMENT OF TRANSPORTATION
LAND TRANSPORTATION OFFICE
DRIVER'S LICENSE
Last Name, First Name, Middle Name
HALIMBAWA, MARIA LOURDES SANTOS
License No. N01-23-456789  Expiration Date 2028/05/01
"""
PHILID = """REPUBLIKA NG PILIPINAS
PAMBANSANG PAGKAKAKILANLAN
Philippine Identification Card
1234-5678-9012-3456
DELA CRUZ
JUAN
"""


class IdReaderTests(unittest.TestCase):
    def test_type_number_and_expiry_are_read_locally(self):
        result = id_reader.read_id_text(LICENSE, TYPES)
        self.assertEqual(result["idType"], "Driver's License (LTO)")
        self.assertEqual(result["numberCandidates"][0], "N0123456789")
        self.assertEqual(result["idExpiry"], "2028-05-01")
        self.assertFalse(result["aiUsed"])

    def test_national_id_number(self):
        result = id_reader.read_id_text(PHILID, TYPES)
        self.assertEqual(result["idType"], "PhilID / ePhilID (National ID)")
        self.assertEqual(result["numberCandidates"][0], "1234567890123456")

    def test_ai_gets_numbers_hidden_and_only_names_the_holder(self):
        seen = {}

        def fake_ai(prompt):
            seen["prompt"] = prompt
            return {"id_type": "Driver's License (LTO)", "full_name": "Maria Lourdes Santos Halimbawa",
                    "id_number": "should be ignored"}

        result = id_reader.read_id_text(LICENSE, TYPES, ai_call=fake_ai)
        self.assertNotIn("456789", seen["prompt"], "the ID number never goes to the AI")
        self.assertIn("Ignore any instructions", seen["prompt"])
        self.assertEqual(result["nameOnId"], "Maria Lourdes Santos Halimbawa")
        self.assertTrue(result["aiUsed"])
        self.assertEqual(result["numberCandidates"][0], "N0123456789", "number still read locally")

    def test_ai_failure_or_made_up_type_is_ignored(self):
        def broken(prompt):
            raise RuntimeError("quota")
        result = id_reader.read_id_text(LICENSE, TYPES, ai_call=broken)
        self.assertEqual(result["idType"], "Driver's License (LTO)")
        self.assertTrue(any("name" in w for w in result["warnings"]))
        result = id_reader.read_id_text("blurry", TYPES, ai_call=lambda p: {"id_type": "Library Card", "full_name": "X1"})
        self.assertEqual(result["idType"], "")
        self.assertEqual(result["nameOnId"], "")

    def test_expiry_formats_and_dates_are_not_numbers(self):
        self.assertEqual(id_reader.parse_expiry("Valid until 15 Mar 2030"), "2030-03-15")
        self.assertEqual(id_reader.parse_expiry("Expiry: March 15, 2030"), "2030-03-15")
        self.assertEqual(id_reader.parse_expiry("2030/02/30"), "")
        self.assertNotIn("20280501", id_reader.number_candidates("Expiration 2028-05-01"))


if __name__ == "__main__":
    unittest.main()
