import base64
import unittest
from certificate_identity import validate_identity


class CertificateIdentityTest(unittest.TestCase):
    def form(self):
        return {"identity":{"bride":"Elena Rivera", "marriageDate":"2000-03-04",
                "groomMother":"Ana Santos","brideMother":"Maria Reyes","relationship":"Child"}}

    def test_redacted_copy(self):
        fields, proof = validate_identity("marriage", self.form(), "Juan Rivera")
        self.assertEqual(fields["brideMother"], "Maria Reyes")
        self.assertIsNone(proof)

    def test_impossible_date(self):
        data = self.form()
        data["identity"]["marriageDate"] = "2000-02-31"
        with self.assertRaises(ValueError):
            validate_identity("marriage", data, "Juan Rivera")

    def test_unredacted_requires_proof(self):
        data = self.form()
        data["identity"]["unredacted"] = True
        with self.assertRaises(ValueError):
            validate_identity("marriage", data, "Juan Rivera")
        data["proofBase64"] = base64.b64encode(b"%PDF-fictional").decode()
        fields, proof = validate_identity("marriage", data, "Juan Rivera")
        self.assertEqual(fields["proofType"], "application/pdf")
        self.assertTrue(proof.startswith(b"%PDF-"))

    def test_confirmation_approximate_date_and_relationship(self):
        # Evaluator rule (Nov 2026): people may give the year, month and year,
        # or the exact date. Impossible or future dates are still refused.
        data = {"identity":{"confirmation":"2015-05-12","relationship":"Self"}}
        self.assertEqual(validate_identity("confirmation",data,"Ana Rivera")[0]["confirmation"], "2015-05-12")
        for approximate in ("2015", "2015-05"):
            data["identity"]["confirmation"] = approximate
            self.assertEqual(validate_identity("confirmation",data,"Ana Rivera")[0]["confirmation"], approximate)
        for invalid in ("2015-13", "2015-02-30", "2099", "May 2015", ""):
            data["identity"]["confirmation"] = invalid
            with self.assertRaises(ValueError):
                validate_identity("confirmation",data,"Ana Rivera")
        data["identity"]["confirmation"] = "2015-05-12"
        data["identity"]["relationship"] = "Unknown"
        with self.assertRaises(ValueError):
            validate_identity("confirmation",data,"Ana Rivera")
