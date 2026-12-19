"""Walk-in requests: Staff record them at the office with no online account.

Fictional people only. No Supabase, mail, SMS or payment provider is used.
"""
import os
import sys
import unittest
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "church_backend"))

from walk_in import approximate_date, ph_mobile, validate_walk_in  # noqa: E402
from test_phase8_certificate_access import load_function, status  # noqa: E402

MAIN = ["baptismal", "confirmation", "marriage"]
BASE = {"sacramentType": "baptismal", "requesterName": "Lola Remedios Halimbawa",
        "personName": "Remedios Halimbawa", "relationship": "Self"}


class ValidationTests(unittest.TestCase):
    def test_approximate_dates(self):
        today = date(2026, 11, 30)
        self.assertEqual(approximate_date("1990", today), "1990")
        self.assertEqual(approximate_date("1990-03", today), "1990-03")
        self.assertEqual(approximate_date("1990-03-12", today), "1990-03-12")
        self.assertIsNone(approximate_date("  ", today))
        for bad in ["03/12/1990", "1990-13", "1990-02-30", "1849", "2027", "2026-12", 1990]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                approximate_date(bad, today)

    def test_mobile_numbers(self):
        self.assertEqual(ph_mobile("0917 123 4567"), "+639171234567")
        self.assertEqual(ph_mobile("+639171234567"), "+639171234567")
        self.assertEqual(ph_mobile("639171234567"), "+639171234567")
        self.assertIsNone(ph_mobile(""))
        with self.assertRaises(ValueError):
            ph_mobile("123")

    def test_minimum_baptismal_walk_in(self):
        fields, error = validate_walk_in(BASE, MAIN)
        self.assertIsNone(error)
        self.assertEqual(fields["person_name"], "Remedios Halimbawa")
        self.assertIsNone(fields["contact_number"])
        self.assertIn("person on the record", fields["record_details"])

    def test_marriage_needs_both_spouses_not_parents(self):
        fields, error = validate_walk_in({**BASE, "sacramentType": "marriage", "spouse1Name": "Jose Halimbawa",
                                          "spouse2Name": "Lourdes Sampaguita", "fatherName": "X Y"}, MAIN)
        self.assertIsNone(error)
        self.assertEqual(fields["person_name"], "Jose Halimbawa and Lourdes Sampaguita")
        self.assertIsNone(fields["father_full_name"])
        _, error = validate_walk_in({**BASE, "sacramentType": "marriage", "spouse1Name": "Jose Halimbawa"}, MAIN)
        self.assertIn("both spouses", error)

    def test_rejections(self):
        cases = [({"requesterName": "1"}, "requesting"), ({"personName": ""}, "church record"),
                 ({"relationship": "Neighbour"}, "relationship"), ({"contactNumber": "12"}, "mobile"),
                 ({"requesterEmail": "not-an-email"}, "email"), ({"recordDateHint": "2099"}, "future"),
                 ({"sacramentType": "funeral"}, "Choose")]
        for patch, words in cases:
            with self.subTest(patch=patch):
                fields, error = validate_walk_in({**BASE, **patch}, MAIN)
                self.assertIsNone(fields)
                self.assertIn(words, error)
        self.assertIn("Choose", validate_walk_in({**BASE, "sacramentType": "marriage"}, ["baptismal"])[1])


try:
    import flask_sqlalchemy  # noqa: F401
    HAVE_SQLALCHEMY = True
except ImportError:
    HAVE_SQLALCHEMY = False


@unittest.skipUnless(HAVE_SQLALCHEMY, "Flask-SQLAlchemy runs in CI")
class WalkInDatabaseTests(unittest.TestCase):
    def setUp(self):
        from flask import Flask, g, request
        from sqlalchemy import func, or_
        from sqlalchemy.exc import OperationalError, ProgrammingError
        from church_backend.models import (AuditLog, CertificateIdentity, CertificateRequest,
                                           CertificateStatusHistory, db)
        self.CertificateRequest, self.AuditLog, self.db = CertificateRequest, AuditLog, db
        self.app = Flask(__name__)
        self.app.config["SQLALCHEMY_DATABASE_URI"] = "sqlite://"
        db.init_app(self.app)
        ctx = self.app.app_context()
        ctx.push()
        self.addCleanup(ctx.pop)
        db.create_all()
        # An existing online request from a fictional parishioner (id 7).
        db.session.add(CertificateRequest(requester_user_id=7, requester_name="Maria Halimbawa",
                                          person_name="Maria Halimbawa", sacrament_type="baptismal",
                                          status="Pending", payment_status="Unpaid"))
        db.session.commit()

        scope = dict(request=request, g=g, db=db, func=func, or_=or_, os=os, app=self.app,
                     CertificateRequest=CertificateRequest, CertificateIdentity=CertificateIdentity,
                     CertificateStatusHistory=CertificateStatusHistory, AuditLog=AuditLog,
                     ProgrammingError=ProgrammingError, OperationalError=OperationalError,
                     validate_walk_in=validate_walk_in,
                     get_certificate_fees=lambda: {"baptismal": 150, "confirmation": 150, "marriage": 300},
                     allowed_types_for_current_role=lambda: MAIN,
                     current_user_id=lambda: g.user_id, qrph_claim_summary=lambda rid: None,
                     require_roles=lambda *roles: None if g.user_role in roles else ({"error": "Forbidden"}, 403))
        load_function("request_metadata", scope)
        scope.setdefault("os", __import__("os"))
        load_function("demo_charge_cents", scope)
        load_function("qrph_charge_cents", scope)
        load_function("amount_due_cents", scope)
        load_function("serialize_request", scope)
        load_function("_active_request_archive_cutoff", scope)
        self.create = load_function("api_create_walk_in_request", scope)
        self.listing = load_function("api_get_requests", scope)

    def call(self, fn, role, uid, *, json=None, query=""):
        with self.app.test_request_context("/x" + query, method="POST" if json is not None else "GET", json=json):
            from flask import g
            g.user_role, g.user_id, g.user_email = role, uid, "office@example.invalid"
            return fn()

    def test_staff_records_walk_in_without_an_account(self):
        result = self.call(self.create, "STAFF", 3, json={**BASE, "contactNumber": "09171234567",
                                                          "recordDateHint": "1951"})
        self.assertEqual(status(result), 201)
        self.assertEqual(result[0]["request"]["channel"], "walk_in")
        row = self.db.session.get(self.CertificateRequest, result[0]["request"]["id"])
        self.assertIsNone(row.requester_user_id)
        self.assertEqual((row.channel, row.created_by_staff), ("walk_in", "office@example.invalid"))
        self.assertEqual((row.total_fee, row.status, row.payment_status), (150, "Pending", "Unpaid"))
        self.assertEqual((row.contact_number, row.record_date_hint), ("+639171234567", "1951"))
        audit = self.AuditLog.query.order_by(self.AuditLog.id.desc()).first()
        self.assertIn("walk-in", audit.action)

    def test_online_requests_stay_online(self):
        self.assertEqual(self.CertificateRequest.query.filter_by(requester_user_id=7).one().channel, "online")

    def test_only_staff_may_record_and_bad_input_saves_nothing(self):
        for role in ("USER", "ADMIN"):
            with self.subTest(role=role):
                self.assertEqual(status(self.call(self.create, role, 9, json=BASE)), 403)
        self.assertEqual(status(self.call(self.create, "STAFF", 3, json={**BASE, "personName": ""})), 400)
        self.assertEqual(self.CertificateRequest.query.count(), 1)

    def test_walk_in_is_in_staff_queue_and_never_a_parishioners_list(self):
        self.call(self.create, "STAFF", 3, json=BASE)
        staff = self.call(self.listing, "STAFF", 3)
        self.assertEqual(sorted(r["channel"] for r in staff["requests"]), ["online", "walk_in"])
        found = self.call(self.listing, "STAFF", 3, query="?page=1&q=Remedios")
        self.assertEqual([r["channel"] for r in found["requests"]], ["walk_in"])
        for parishioner in (7, 8):
            with self.subTest(parishioner=parishioner):
                mine = self.call(self.listing, "USER", parishioner)
                self.assertNotIn("walk_in", [r["channel"] for r in mine["requests"]])


if __name__ == "__main__":
    unittest.main()
