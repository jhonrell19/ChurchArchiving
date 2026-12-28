"""Recipient verification at pickup: the presented ID must be a valid government
ID, belong to the requester and match the ID registered with the request."""
import os
import sys
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "church_backend"))
import recipient_verification as rv  # noqa: E402

TODAY = date(2026, 12, 23)


@mock.patch.dict(os.environ, {"FLASK_INTERNAL_KEY": "test-internal-key"})
class RecipientVerificationTests(unittest.TestCase):
    def claim(self, id_type="Driver's License (LTO)", number="N01-23-456789"):
        fields, error = rv.validate_claim(id_type, number)
        self.assertIsNone(error)
        return fields

    def check(self, **overrides):
        args = dict(role="Requester", name_on_id="Maria Lourdes Halimbawa", id_type="Driver's License (LTO)",
                    id_number="N01 23 456789", id_expiry=date(2028, 5, 1), philsys_result=None,
                    requester_name="Maria Halimbawa", claim=self.claim(), today=TODAY)
        args.update(overrides)
        return rv.evaluate(**args)

    def failed(self, result):
        return [c["check"] for c in result[1] if not c["ok"]]

    def test_registration_keeps_only_last4_and_a_keyed_hash(self):
        fields = self.claim()
        self.assertEqual(fields["id_last4"], "6789")
        self.assertEqual(len(fields["id_hash"]), 64)
        self.assertNotIn("456789", fields["id_hash"])
        self.assertEqual(rv.validate_claim("School ID", "123456")[1] is not None, True)
        self.assertIsNotNone(rv.validate_claim("Postal ID", "12")[1])

    def test_matching_id_passes(self):
        passed, checks = self.check()
        self.assertTrue(passed, checks)

    def test_different_id_number_is_caught(self):
        self.assertIn("ID matches the request", self.failed(self.check(id_number="N01-23-999999")))

    def test_different_id_type_is_caught(self):
        self.assertIn("ID matches the request", self.failed(self.check(id_type="Philippine Passport")))

    def test_name_on_id_must_match_the_requester(self):
        self.assertIn("Name on ID matches the requester", self.failed(self.check(name_on_id="Pedro Santos")))

    def test_expired_id_is_refused(self):
        self.assertIn("Not expired", self.failed(self.check(id_expiry=date(2025, 1, 1))))
        self.assertIn("Not expired", self.failed(self.check(id_expiry=None)))

    def test_national_id_needs_philsys_verified(self):
        claim = self.claim("PhilID / ePhilID (National ID)", "1234-5678-9012-3456")
        base = dict(id_type="PhilID / ePhilID (National ID)", id_number="1234567890123456", id_expiry=None, claim=claim)
        self.assertTrue(self.check(philsys_result="Verified", **base)[0])
        for result in (None, "Deactivated card", "QR code could not be read"):
            self.assertIn("PhilSys Check (PSA signature)", self.failed(self.check(philsys_result=result, **base)))

    def test_representative_needs_letter_and_requesters_registered_id(self):
        rep = dict(role="Authorized representative", name_on_id="Jose Cruz", id_type="Postal ID",
                   id_number="PX99887766", id_expiry=date(2027, 1, 1))
        self.assertTrue(self.check(**rep, authorization_letter=True, requester_id_number="N01-23-456789")[0])
        self.assertIn("Authorization letter", self.failed(self.check(**rep, requester_id_number="N01-23-456789")))
        self.assertIn("Requester's ID matches the request",
                      self.failed(self.check(**rep, authorization_letter=True, requester_id_number="N01-23-000000")))
        self.assertIn("Requester's ID matches the request",
                      self.failed(self.check(**rep, authorization_letter=True, requester_id_number="N01-23-456789", claim=None)))

    def test_parent_or_guardian_uses_own_id_with_proof_and_requesters_number(self):
        parent = dict(role="Parent or guardian", name_on_id="Ana Halimbawa", id_type="Postal ID",
                      id_number="PX55554444", id_expiry=date(2027, 1, 1))
        self.assertTrue(self.check(**parent, authorization_letter=True, requester_id_number="N01-23-456789")[0])
        self.assertIn("Proof of relationship", self.failed(self.check(**parent, requester_id_number="N01-23-456789")))
        self.assertIn("Requester's ID matches the request",
                      self.failed(self.check(**parent, authorization_letter=True, requester_id_number="N01-23-000000")))

    def test_letter_o_and_zero_compare_equal_but_other_digits_do_not(self):
        self.assertTrue(self.check(claim=self.claim(number="NO1-23-456789"))[0])
        self.assertTrue(self.check(claim=self.claim(number="N0I-23-456789"))[0])
        self.assertFalse(self.check(claim=self.claim(number="N08-23-456789"))[0])

    def test_no_registered_id_note_covers_walk_ins(self):
        passed, checks = self.check(claim=None)
        self.assertTrue(passed)
        self.assertTrue(any("walk-in" in c["detail"] for c in checks))

    def test_unlisted_id_is_refused(self):
        self.assertIn("Accepted government ID", self.failed(self.check(id_type="Company ID")))


if __name__ == "__main__":
    unittest.main()
