"""Uploaded ID flow with fictional data: upload rules, Staff must open the photo
before deciding, approval waits for an accepted ID, photos are deleted after
7 days. Uses SQLite in memory; nothing leaves the test."""
import os
import sys
import tempfile
import unicodedata
import unittest
from datetime import date, datetime, timedelta, timezone
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "church_backend"))
from test_phase8_certificate_access import load_function, status  # noqa: E402


def jpeg():
    out = BytesIO()
    Image.new("RGB", (900, 560), "white").save(out, "JPEG")
    return out.getvalue()


@mock.patch.dict(os.environ, {"FLASK_INTERNAL_KEY": "test-internal-key"})
class IdDocumentFlowTests(unittest.TestCase):
    def setUp(self):
        from flask import Flask, g, request, send_file
        from werkzeug.utils import secure_filename
        from church_backend.models import (AuditLog, CertificateIdClaim, CertificateIdDocument, CertificateIdPhotoView,
                                           CertificateRequest, db)
        from church_backend import recipient_verification
        from church_backend.archive_matching import name_score
        from church_backend.upload_checks import document_matches

        self.app = Flask(__name__)
        self.app.config["SQLALCHEMY_DATABASE_URI"] = "sqlite://"
        db.init_app(self.app)
        ctx = self.app.app_context()
        ctx.push()
        self.addCleanup(ctx.pop)
        db.create_all()
        new = datetime(2026, 12, 26, 1, 0)
        db.session.add_all([
            CertificateRequest(id=51, requester_user_id=7, requester_name="Maria Halimbawa", person_name="Maria Halimbawa",
                               sacrament_type="baptismal", status="Pending", payment_status="Unpaid", created_at=new),
            CertificateRequest(id=52, requester_user_id=7, requester_name="Maria Halimbawa", person_name="Old Request",
                               sacrament_type="baptismal", status="Pending", payment_status="Unpaid",
                               created_at=datetime(2026, 12, 20)),
        ])
        db.session.commit()
        folder = tempfile.mkdtemp()
        self.discarded = []
        self.db, self.Doc, self.View, self.Request = db, CertificateIdDocument, CertificateIdPhotoView, CertificateRequest
        scope = dict(
            db=db, g=g, request=request, app=self.app, os=os, uuid=__import__("uuid"), date=date, datetime=datetime,
            timedelta=timedelta, timezone=timezone, send_file=send_file, secure_filename=secure_filename,
            unicodedata=unicodedata, document_matches=document_matches, name_score=name_score,
            recipient_verification=recipient_verification, AuditLog=AuditLog, CertificateRequest=CertificateRequest,
            CertificateIdDocument=CertificateIdDocument, CertificateIdPhotoView=CertificateIdPhotoView,
            CertificateIdClaim=CertificateIdClaim,
            require_roles=lambda *roles: None if g.user_role in roles else ({"error": "Forbidden"}, 403),
            staff_can_access_request=lambda r: True, current_user_id=lambda: g.user_id,
            backend_storage_path=lambda rel: os.path.join(folder, rel), readable_upload=lambda rel: os.path.join(folder, rel),
            private_uploads=SimpleNamespace(preserve=lambda rel, phys: None,
                                            discard=lambda rel, phys: self.discarded.append(rel)),
            ID_UPLOAD_SINCE=datetime(2026, 12, 25, tzinfo=timezone.utc), ID_PHOTO_MAX_BYTES=8 * 1024 * 1024,
            ID_PHOTO_RETENTION_DAYS=7, _last_id_purge={"at": None},
            ID_REJECT_REASONS=("Photo is blurry or cut off", "ID is expired", "Other"),
            _iso=lambda v: v.isoformat() if v else None,
        )
        for name in ("_valid_person_name", "_id_document_required", "_latest_id_document", "_registered_id",
                     "_id_photo_relative", "_store_id_photo", "_id_document_json", "purge_expired_id_photos",
                     "api_request_id_document", "api_id_document_photo", "api_review_id_document"):
            load_function(name, scope)
        self.f = scope

    def as_user(self, role, uid=7, email="tester@example.invalid"):
        from flask import g
        g.user_role, g.user_id, g.user_email = role, uid, email

    def upload(self, request_id=51, **overrides):
        form = {"idType": "Driver's License (LTO)", "idNumber": "N01-23-456789", "nameOnId": "Maria Halimbawa",
                "idExpiry": "2030-01-01", "consent": "true", "file": (BytesIO(jpeg()), "id.jpg")}
        form.update(overrides)
        form = {k: v for k, v in form.items() if v is not None}
        with self.app.test_request_context(method="POST", data=form, content_type="multipart/form-data"):
            self.as_user("USER")
            return self.f["api_request_id_document"](request_id)

    def review(self, doc_id, **body):
        with self.app.test_request_context(method="POST", json=body):
            self.as_user("STAFF", 3, "office@example.invalid")
            return self.f["api_review_id_document"](doc_id)

    def reveal(self, doc_id):
        with self.app.test_request_context(method="GET", query_string={"purpose": "review"}):
            self.as_user("STAFF", 3, "office@example.invalid")
            return self.f["api_id_document_photo"](doc_id)

    def test_upload_rules(self):
        self.assertEqual(status(self.upload(consent=None)), 400)
        self.assertEqual(status(self.upload(idType="Library Card")), 400)
        self.assertEqual(status(self.upload(idExpiry="2020-01-01")), 400, "expired ID")
        self.assertEqual(status(self.upload(idExpiry=None)), 400, "expiry required for a license")
        self.assertEqual(status(self.upload(file=(BytesIO(b"not an image"), "id.jpg"))), 400)
        self.assertEqual(self.Doc.query.count(), 0)
        self.assertEqual(status(self.upload()), 201)
        doc = self.Doc.query.one()
        self.assertEqual((doc.id_last4, doc.review_status), ("6789", "Pending"))
        self.assertNotIn("456789", doc.id_hash)
        self.assertEqual(status(self.upload()), 409, "cannot replace an ID waiting for review")

    def test_staff_must_open_the_photo_and_rejection_allows_a_new_upload(self):
        self.upload()
        doc = self.Doc.query.one()
        self.assertEqual(status(self.review(doc.id, decision="Accepted")), 409, "must reveal first")
        self.reveal(doc.id)
        self.assertEqual(self.View.query.count(), 1, "the reveal is recorded")
        self.assertEqual(status(self.review(doc.id, decision="Rejected")), 400, "reason required")
        self.assertEqual(status(self.review(doc.id, decision="Rejected", reason="ID is expired")), 200)
        self.assertEqual(status(self.review(doc.id, decision="Accepted")), 409, "reviewed once")
        self.assertEqual(status(self.upload(idNumber="N01-23-000111")), 201, "new upload after rejection")

    def test_approval_needs_an_accepted_id_for_new_online_requests_only(self):
        new, old = self.db.session.get(self.Request, 51), self.db.session.get(self.Request, 52)
        self.assertTrue(self.f["_id_document_required"](new))
        self.assertFalse(self.f["_id_document_required"](old))
        new.channel = "walk_in"
        self.assertFalse(self.f["_id_document_required"](new))
        new.channel = "online"
        self.upload()
        doc = self.Doc.query.one()
        self.reveal(doc.id)
        self.review(doc.id, decision="Accepted")
        self.assertEqual(self.f["_registered_id"](51)["id_last4"], "6789", "the counter check uses the accepted ID")

    def test_photos_are_deleted_seven_days_after_release(self):
        self.upload()
        doc = self.Doc.query.one()
        cert = self.db.session.get(self.Request, 51)
        cert.status, cert.updated_at = "Released", datetime.utcnow() - timedelta(days=3)
        self.db.session.commit()
        self.assertEqual(self.f["purge_expired_id_photos"](force=True), 0, "kept within 7 days")
        cert.updated_at = datetime.utcnow() - timedelta(days=8)
        self.db.session.commit()
        self.assertEqual(self.f["purge_expired_id_photos"](force=True), 1)
        doc = self.Doc.query.one()
        self.assertIsNone(doc.photo_path)
        self.assertIsNotNone(doc.photo_deleted_at)
        self.assertEqual(doc.id_last4, "6789", "the record stays")
        self.assertEqual(len(self.discarded), 1)


if __name__ == "__main__":
    unittest.main()
