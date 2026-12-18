"""Staff-verified QR Ph payments: rules that decide what can mark a request paid."""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "church_backend"))

import qrph_payments as q  # noqa: E402

SERVER = (ROOT / "church_backend" / "server.py").read_text(encoding="utf-8")


class ReferenceTests(unittest.TestCase):
    def test_gcash_style_reference_normalized(self):
        self.assertEqual(q.normalize_reference(" 1012 345 678901 "), "1012345678901")
        self.assertEqual(q.normalize_reference("ab-12cd-34"), "AB12CD34")

    def test_bad_references_rejected(self):
        for bad in (None, "", "12345", "x" * 41, "REF#12345", "<script>", 123456):
            self.assertIsNone(q.normalize_reference(bad), bad)


class ImageTests(unittest.TestCase):
    def test_signatures(self):
        self.assertEqual(q.detect_image_mime(b"\x89PNG\r\n\x1a\n" + b"0" * 200), "image/png")
        self.assertEqual(q.detect_image_mime(b"\xff\xd8\xff\xe0" + b"0" * 200), "image/jpeg")
        self.assertEqual(q.detect_image_mime(b"RIFF\x00\x00\x00\x00WEBPVP8 "), "image/webp")

    def test_non_images_rejected(self):
        for data in (b"", b"<svg xmlns='http://www.w3.org/2000/svg'/>", b"%PDF-1.7", b"<html>"):
            self.assertIsNone(q.detect_image_mime(data))


class ReviewRuleTests(unittest.TestCase):
    def test_confirm_only_open_unpaid(self):
        self.assertEqual(q.review_transition("confirm", "submitted", "Unpaid", None), ("confirmed", None))
        self.assertIsNotNone(q.review_transition("confirm", "submitted", "Paid", "CASH")[1])
        self.assertIsNotNone(q.review_transition("confirm", "rejected", "Unpaid", None)[1])
        self.assertIsNotNone(q.review_transition("confirm", "confirmed", "Unpaid", None)[1])

    def test_reject(self):
        self.assertEqual(q.review_transition("reject", "submitted", "Unpaid", None), ("rejected", None))
        self.assertIsNotNone(q.review_transition("reject", "confirmed", "Paid", "QRPH_VERIFIED")[1])

    def test_reverse_only_confirmed_qrph(self):
        self.assertEqual(q.review_transition("reverse", "confirmed", "Paid", "QRPH_VERIFIED"), ("reversed", None))
        self.assertIsNotNone(q.review_transition("reverse", "confirmed", "Paid", "CASH")[1])
        self.assertIsNotNone(q.review_transition("reverse", "submitted", "Unpaid", None)[1])

    def test_unknown_action(self):
        self.assertIsNotNone(q.review_transition("approve", "submitted", "Unpaid", None)[1])

    def test_notes(self):
        self.assertEqual(q.clean_note("  Seen   in PayMongo  "), "Seen in PayMongo")
        self.assertIsNone(q.clean_note("ok"))
        self.assertIsNone(q.clean_note("x" * 501))


class ServerWiringTests(unittest.TestCase):
    """The parishioner's report can never mark a request paid by itself."""

    def _route_body(self, path, method=None):
        marker = f'@app.route("{path}"' + (f', methods=["{method}"]' if method else "")
        start = SERVER.index(marker)
        end = SERVER.index("@app.route(", start + 10)
        return SERVER[start:end]

    def test_parishioner_report_never_sets_paid(self):
        body = self._route_body("/api/requests/<int:request_id>/qrph-claim")
        self.assertIn('require_roles("USER")', body)
        self.assertIn("requester_user_id != current_user_id()", body)
        self.assertNotIn('payment_status = "Paid"', body)
        self.assertNotIn("payment_method =", body)

    def test_only_staff_confirms_and_checks_fee_and_scope(self):
        body = self._route_body("/api/requests/<int:request_id>/qrph-review")
        self.assertIn('require_roles("STAFF")', body)
        self.assertIn("staff_can_access_request(cert)", body)
        self.assertIn('int(claim["amount_cents"]) not in', body)
        self.assertIn('cert.payment_method = "QRPH_VERIFIED"', body)

    def test_qr_upload_is_super_admin_only(self):
        body = self._route_body("/api/payment-qr", "POST")
        self.assertIn('require_roles("ADMIN")', body)
        self.assertIn("detect_image_mime", body)

    def test_release_accepts_staff_verified_qrph(self):
        self.assertIn('{"CASH", "PAYMONGO_LIVE", "QRPH_VERIFIED", "PAYPAL_LIVE"}', SERVER)


if __name__ == "__main__":
    unittest.main()
