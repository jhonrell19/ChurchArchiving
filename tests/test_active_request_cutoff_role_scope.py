"""Regression for PR #62: the active-request cutoff limits ONLY the Staff and
Parishioner active queues; Main Admin reporting and the stored rows are unchanged.

Real Flask-SQLAlchemy queries against an in-memory SQLite database with fictional
records. No Supabase, payment provider, mail, or storage calls are made.
"""
import os
import re
import unittest
from pathlib import Path
from unittest.mock import patch

from flask import Flask, g, request
from sqlalchemy import func, or_

from church_backend.models import (CertificateIdentity, CertificateRequest,
                                   CertificateStatusHistory, db)
from test_phase8_certificate_access import load_function

ROOT = Path(__file__).resolve().parents[1]
SETTING = "PARISH_REQUEST_ARCHIVE_THROUGH_ID"

PARISHIONER_A = 101   # fictional: "Maria Halimbawa"
PARISHIONER_B = 202   # fictional: "Jose Halimbawa"
OLD_THROUGH_ID = 21   # ids 1..21 are "old" (before the demo); 22+ are "new"


class ActiveRequestCutoffRoleScopeTests(unittest.TestCase):
    def setUp(self):
        app = Flask(__name__)
        app.config["SQLALCHEMY_DATABASE_URI"] = "sqlite://"
        db.init_app(app)
        ctx = app.app_context()
        ctx.push()
        self.addCleanup(ctx.pop)
        db.create_all()

        scope = dict(
            request=request, g=g, db=db, func=func, or_=or_, os=os, app=app,
            CertificateRequest=CertificateRequest, CertificateIdentity=CertificateIdentity,
            CertificateStatusHistory=CertificateStatusHistory,
            current_user_id=lambda: g.user_id, qrph_claim_summary=lambda rid: None,
            allowed_types_for_current_role=lambda: ["baptismal", "confirmation", "marriage"],
        )
        load_function("request_metadata", scope)
        scope.setdefault("os", __import__("os"))
        load_function("demo_charge_cents", scope)
        load_function("qrph_charge_cents", scope)
        load_function("amount_due_cents", scope)
        load_function("serialize_request", scope)
        load_function("_active_request_archive_cutoff", scope)
        app.add_url_rule("/requests", view_func=load_function("api_get_requests", scope))
        self.client = app.test_client()
        self.role, self.uid = "STAFF", None

        @app.before_request
        def session_identity():
            g.user_role, g.user_id, g.user_email = self.role, self.uid, "office@example.invalid"

        def add(owner, name, mother, status="Pending", paid=False, hidden=False):
            db.session.add(CertificateRequest(
                requester_user_id=owner, requester_name=name, person_name=name,
                mother_full_name=mother, sacrament_type="baptismal",
                status=status, payment_status="Paid" if paid else "Unpaid",
                history_hidden=hidden))

        # OLD: one released request + 20 abandoned pending ones, all Parishioner A.
        # Twenty-one rows makes the old data alone span several pages of 10.
        add(PARISHIONER_A, "Maria Halimbawa", "Lourdes Sampaguita", "Released", paid=True)
        for _ in range(20):
            add(PARISHIONER_A, "Maria Halimbawa", "Lourdes Sampaguita")
        # NEW (the clean defense demo): one per parishioner, plus a request B
        # already hid from their own history (not eligible for B's list).
        add(PARISHIONER_A, "Maria Halimbawa", "Rosa Ilang-Ilang")                 # id 22
        add(PARISHIONER_B, "Jose Halimbawa", "Carmen Dama de Noche")              # id 23
        add(PARISHIONER_B, "Jose Halimbawa", "Carmen Dama de Noche",
            "Released", paid=True, hidden=True)                                    # id 24
        db.session.commit()
        self.assertEqual(CertificateRequest.query.count(), 24)

    # --- helpers -----------------------------------------------------------
    def get(self, role, uid=None, **params):
        self.role, self.uid = role, uid
        query = "&".join(f"{k}={v}" for k, v in params.items())
        return self.client.get("/requests" + (f"?{query}" if query else ""))

    def ids(self, role, uid=None, **params):
        response = self.get(role, uid, **params)
        self.assertEqual(response.status_code, 200, response.json)
        return [row["id"] for row in response.json["requests"]]

    def snapshot(self):
        return [(r.id, r.requester_user_id, r.status, r.payment_status, r.history_hidden)
                for r in CertificateRequest.query.order_by(CertificateRequest.id)]

    # --- cutoff enabled ----------------------------------------------------
    def test_cutoff_enabled_limits_only_active_queues(self):
        before = self.snapshot()
        with patch.dict(os.environ, {SETTING: str(OLD_THROUGH_ID)}):
            # Staff: only the new requests, in list, counts, status, search, pages.
            self.assertEqual(self.ids("STAFF"), [24, 23, 22])
            page = self.get("STAFF", page=1).json
            self.assertEqual(([r["id"] for r in page["requests"]], page["pages"], page["counts"]),
                             ([24, 23, 22], 1, {"Pending": 2, "Released": 1}))
            clamped = self.get("STAFF", page=2).json   # beyond last page -> page 1
            self.assertEqual((clamped["page"], [r["id"] for r in clamped["requests"]]),
                             (1, [24, 23, 22]))
            self.assertEqual(self.ids("STAFF", page=1, status="Released"), [24])
            self.assertEqual(self.ids("STAFF", page=1, q="Halimbawa"), [24, 23, 22])
            self.assertEqual(self.ids("STAFF", page=1, q="Sampaguita"), [])   # old-only name
            self.assertEqual(self.get("STAFF", summary="counts").json,
                             {"pending": 2})

            # Each parishioner: only their own, eligible (not hidden), new requests.
            self.assertEqual(self.ids("USER", PARISHIONER_A), [22])
            a_page = self.get("USER", PARISHIONER_A, page=1).json
            self.assertEqual((a_page["pages"], a_page["counts"]), (1, {"Pending": 1}))
            self.assertEqual(self.ids("USER", PARISHIONER_B), [23])
            self.assertEqual(self.get("USER", PARISHIONER_B, page=1).json["counts"], {"Pending": 1})

            # Main Admin never uses this active queue; access is unchanged by the cutoff.
            self.assertEqual(self.get("ADMIN", 1).status_code, 403)

        # Nothing was written: every historical row and state is intact,
        # which is what Main Admin reports and the overview aggregate.
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(dict(db.session.query(CertificateRequest.status, func.count())
                              .group_by(CertificateRequest.status).all()),
                         {"Pending": 22, "Released": 2})

    # --- cutoff disabled ---------------------------------------------------
    def test_cutoff_disabled_restores_prior_visibility(self):
        for value in ("", "0"):
            with self.subTest(setting=value), patch.dict(os.environ, {SETTING: value}):
                first = self.get("STAFF", page=1).json
                self.assertEqual((len(first["requests"]), first["pages"], first["counts"]),
                                 (10, 3, {"Pending": 22, "Released": 2}))
                self.assertEqual(self.ids("STAFF", page=3), [4, 3, 2, 1])
                self.assertEqual(self.ids("STAFF", page=1, status="Released"), [24, 1])
                self.assertEqual(len(self.ids("STAFF", page=1, q="Sampaguita")), 10)
                self.assertEqual(self.get("STAFF", summary="counts").json,
                                 {"pending": 22})

                a_first = self.get("USER", PARISHIONER_A, page=1).json
                self.assertEqual((len(a_first["requests"]), a_first["pages"]), (10, 3))
                self.assertEqual(len(self.ids("USER", PARISHIONER_A)), 22)
                self.assertTrue(all(r["requesterUserId"] == PARISHIONER_A
                                    for r in self.get("USER", PARISHIONER_A).json["requests"]))
                self.assertEqual(self.ids("USER", PARISHIONER_B), [23])
                self.assertEqual(self.get("ADMIN", 1).status_code, 403)

    def test_active_and_finished_tabs_split_the_list(self):
        with patch.dict(os.environ, {SETTING: ""}):
            active = self.get("STAFF", page=1, status="Active").json
            self.assertEqual((active["total"], active["pages"]), (22, 3))
            self.assertEqual({r["status"] for r in active["requests"]}, {"Pending"})
            finished = self.get("STAFF", page=1, status="Finished").json
            self.assertEqual((finished["total"], finished["pages"]), (2, 1))
            self.assertEqual({r["id"] for r in finished["requests"]}, {1, 24})
            self.assertEqual(finished["counts"], {"Pending": 22, "Released": 2}, "counts cover both tabs")
            # A request moves to Finished once it is released; latest finished first.
            db.session.get(CertificateRequest, 10).status = "Released"
            db.session.commit()
            self.assertEqual(self.ids("STAFF", page=1, status="Finished")[0], 10)
            self.assertEqual(self.get("STAFF", page=1, status="Active").json["total"], 21)

    # --- Main Admin reporting paths never read the cutoff ------------------
    def test_main_admin_reporting_paths_do_not_reference_cutoff(self):
        pattern = re.compile(r"PARISH_REQUEST_ARCHIVE_THROUGH_ID|_active_request_archive_cutoff")
        for relative in ("church_backend/office_reports.py",
                         "church_backend/run_scheduled_reports.py",
                         "src/app/api/admin/overview/route.ts"):
            with self.subTest(path=relative):
                self.assertIsNone(pattern.search((ROOT / relative).read_text(encoding="utf-8")))
        server = (ROOT / "church_backend/server.py").read_text(encoding="utf-8")
        # Exactly one call site, and it sits inside the Staff/Parishioner list endpoint.
        calls = [m.start() for m in
                 re.finditer(r"(?<!def )_active_request_archive_cutoff\(\)", server)]
        self.assertEqual(len(calls), 1)
        start = server.index("def api_get_requests():")
        end = server.index('@app.route("/api/requests/<int:request_id>/cancel"')
        self.assertTrue(start < calls[0] < end)


if __name__ == "__main__":
    unittest.main()
