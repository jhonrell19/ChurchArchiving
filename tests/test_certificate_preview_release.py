"""Official certificate = signed, dry-sealed paper; online = watermarked preview.

Fictional records only. No Supabase, payment provider or mail is contacted.
"""
import os
import sys
import tempfile
import unicodedata
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "church_backend"))

from certificate_preview import (BANNER_TEXT, MAX_WIDTH, PreviewUnavailable,  # noqa: E402
                                 render_preview_png, watermark_image)
from test_phase8_certificate_access import load_function, status  # noqa: E402


def fictional_certificate(path, size=(1700, 2200)):
    image = Image.new("RGB", size, "white")
    ImageDraw.Draw(image).text((200, 200), "CERTIFICATE OF BAPTISM - MARIA HALIMBAWA", fill="black")
    image.save(path)


class WatermarkTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.png = os.path.join(self.tmp.name, "fictional.png")
        fictional_certificate(self.png)

    def test_image_is_reduced_and_stamped(self):
        with Image.open(self.png) as source:
            stamped = watermark_image(source)
        self.assertLessEqual(stamped.width, MAX_WIDTH)
        self.assertEqual(stamped.getpixel((2, 2)), (150, 15, 15), "red top banner")
        self.assertEqual(stamped.getpixel((2, stamped.height - 3)), (150, 15, 15), "red bottom banner")
        raw = stamped.tobytes()
        reds = sum(1 for i in range(0, len(raw), 3) if raw[i] > 200 and raw[i + 1] < 200 and raw[i + 2] < 200)
        self.assertGreater(reds, 5000, "diagonal FOR VIEWING ONLY stamps cover the page")
        self.assertIn("NOT AN OFFICIAL CERTIFICATE", BANNER_TEXT)

    def test_png_preview_is_png_bytes(self):
        data = render_preview_png(self.png)
        self.assertTrue(data.startswith(b"\x89PNG"))

    def test_docx_has_no_preview(self):
        docx = os.path.join(self.tmp.name, "fictional.docx")
        Path(docx).write_bytes(b"PK")
        with self.assertRaises(PreviewUnavailable):
            render_preview_png(docx)

    def test_pdf_preview_with_pymupdf(self):
        try:
            import fitz  # noqa: F401  (installed in CI and production)
        except ImportError:
            self.skipTest("PyMuPDF not installed locally")
        from reportlab.pdfgen import canvas
        pdf = os.path.join(self.tmp.name, "fictional.pdf")
        page = canvas.Canvas(pdf)
        page.drawString(72, 720, "CERTIFICATE OF BAPTISM - MARIA HALIMBAWA")
        page.save()
        self.assertTrue(render_preview_png(pdf).startswith(b"\x89PNG"))

    def test_hash_named_storage_cache_uses_record_name(self):
        """Private storage caches files by SHA-256 with no extension (Dec 2026 bug)."""
        import shutil
        cached = os.path.join(self.tmp.name, "a" * 64)
        shutil.copyfile(self.png, cached)
        with self.assertRaises(PreviewUnavailable):
            render_preview_png(cached)  # no name: type unknown
        self.assertTrue(render_preview_png(cached, "uploads/releases/request_1/cert.png").startswith(b"\x89PNG"))

    def test_hash_named_pdf_cache(self):
        try:
            import fitz  # noqa: F401
        except ImportError:
            self.skipTest("PyMuPDF not installed locally")
        from reportlab.pdfgen import canvas
        cached = os.path.join(self.tmp.name, "b" * 64)
        page = canvas.Canvas(cached)
        page.drawString(72, 720, "CERTIFICATE OF BAPTISM - MARIA HALIMBAWA")
        page.save()
        self.assertTrue(render_preview_png(cached, "uploads/releases/request_16/cert.pdf").startswith(b"\x89PNG"))


class PreviewAccessTests(unittest.TestCase):
    def setUp(self):
        from flask import Flask, g, make_response
        self.app = Flask(__name__)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.file = os.path.join(self.tmp.name, "fictional.png")
        fictional_certificate(self.file)
        self.record = SimpleNamespace(id=42, requester_user_id=7, sacrament_type="baptismal",
                                      status="Ready", payment_status="Paid", payment_method="CASH",
                                      generated_file="uploads/releases/request_42/fictional.png")
        self.actor = 7
        db = Mock()
        db.session.get.return_value = self.record
        scope = dict(
            db=db, g=g, os=os, app=self.app, make_response=make_response,
            CertificateRequest=object, PREVIEW_STATUSES={"Ready", "Released"},
            current_user_id=lambda: self.actor,
            staff_can_access_request=lambda r: r.sacrament_type in {"baptismal", "confirmation", "marriage"},
            _payment_is_test_only=lambda r: (r.payment_method or "").upper().startswith("PAYMONGO_TEST"),
            normalize_path=lambda p: p, readable_upload=lambda p: self.file,
            render_preview_png=render_preview_png, PreviewUnavailable=PreviewUnavailable,
        )
        self.preview = load_function("api_request_preview", scope)

    def call(self, role):
        with self.app.test_request_context():
            from flask import g
            g.user_role = role
            return self.preview(42)

    def test_owner_sees_png_marked_no_store(self):
        response = self.call("USER")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["Content-Type"], "image/png")
        self.assertIn("no-store", response.headers["Cache-Control"])
        self.assertTrue(response.headers["Content-Disposition"].startswith("inline"))

    def test_preview_needs_staff_ready_and_verified_real_payment(self):
        for state in [("Pending", "Paid", "CASH"), ("Approved", "Paid", "CASH"),
                      ("Ready", "Unpaid", None), ("Ready", "Paid", "PAYMONGO_TEST")]:
            with self.subTest(state=state):
                self.record.status, self.record.payment_status, self.record.payment_method = state
                self.assertEqual(status(self.call("USER")), 403)

    def test_other_parishioner_and_main_admin_are_refused(self):
        self.actor = 8
        self.assertEqual(status(self.call("USER")), 403)
        self.actor = 7
        self.assertEqual(status(self.call("ADMIN")), 403)

    def test_office_staff_may_view_and_other_office_may_not(self):
        self.assertEqual(self.call("STAFF").status_code, 200)
        self.record.sacrament_type = "funeral"
        self.assertEqual(status(self.call("STAFF")), 403)

    def test_word_file_gets_clear_message(self):
        self.file = os.path.join(self.tmp.name, "fictional.docx")
        Path(self.file).write_bytes(b"PK")
        self.record.generated_file = "uploads/releases/request_42/fictional.docx"
        result = self.call("USER")
        self.assertEqual(status(result), 415)
        self.assertIn("PDF or image", result[0]["error"])


try:
    import flask_sqlalchemy  # noqa: F401
    HAVE_SQLALCHEMY = True
except ImportError:
    HAVE_SQLALCHEMY = False


@unittest.skipUnless(HAVE_SQLALCHEMY, "Flask-SQLAlchemy runs in CI")
class PhysicalReleaseRecordTests(unittest.TestCase):
    def setUp(self):
        from flask import Flask, g, request
        from sqlalchemy.exc import OperationalError, ProgrammingError
        from church_backend.models import AuditLog, CertificateRelease, CertificateRequest, db

        self.models = SimpleNamespace(AuditLog=AuditLog, CertificateRelease=CertificateRelease,
                                      CertificateRequest=CertificateRequest, db=db)
        self.app = Flask(__name__)
        self.app.config["SQLALCHEMY_DATABASE_URI"] = "sqlite://"
        db.init_app(self.app)
        ctx = self.app.app_context()
        ctx.push()
        self.addCleanup(ctx.pop)
        db.create_all()
        db.session.add(CertificateRequest(
            id=42, requester_user_id=7, requester_name="Maria Halimbawa", person_name="Lourdes Sampaguita",
            sacrament_type="baptismal", status="Ready", payment_status="Paid", payment_method="CASH",
            generated_file="uploads/releases/request_42/fictional.pdf", matched_document_id=5))
        db.session.commit()

        scope = dict(
            db=db, g=g, request=request, app=self.app, unicodedata=unicodedata,
            CertificateRequest=CertificateRequest, CertificateRelease=CertificateRelease, AuditLog=AuditLog,
            ProgrammingError=ProgrammingError, OperationalError=OperationalError,
            RELEASE_RELATIONSHIPS=("Requester", "Authorized representative", "Parent or guardian"),
            require_roles=lambda *roles: None if g.user_role in roles else ({"error": "Forbidden"}, 403),
            staff_can_access_request=lambda r: True,
            _payment_is_test_only=lambda r: (r.payment_method or "").upper().startswith("PAYMONGO_TEST"),
            serialize_request=lambda r: {"id": r.id, "status": r.status},
        )
        # Real proof-of-pickup saver, writing to a temporary folder instead of the bucket.
        import os
        import tempfile
        from types import SimpleNamespace as NS
        from werkzeug.utils import secure_filename
        from church_backend.upload_checks import document_matches
        folder = tempfile.mkdtemp()
        self.saved = []
        scope.update(os=os, secure_filename=secure_filename, document_matches=document_matches,
                     PICKUP_PROOF_MAX_BYTES=10 * 1024 * 1024,
                     PICKUP_PROOF_TYPES={".jpg": "image/jpeg", ".png": "image/png", ".pdf": "application/pdf"},
                     backend_storage_path=lambda rel: os.path.join(folder, rel),
                     private_uploads=NS(preserve=lambda rel, phys: self.saved.append(rel)))
        load_function("_pickup_proof_relative", scope)
        load_function("_save_pickup_proof", scope)
        load_function("_valid_person_name", scope)
        load_function("_physical_release_record", scope)
        self.update = load_function("api_update_request_status", scope)

    PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64

    def release(self, proof=("proof.png", PNG), **body):
        """Record pickup the way the Staff form sends it: multipart with the proof file."""
        from io import BytesIO
        payload = {"status": "Released", "releasedToName": "Maria Halimbawa",
                   "releasedToRelationship": "Requester", "idChecked": True}
        payload.update(body)
        form = {k: ("true" if v is True else "false" if v is False else str(v)) for k, v in payload.items()}
        if proof:
            form["proof"] = (BytesIO(proof[1]), proof[0])
        with self.app.test_request_context(method="PATCH", data=form, content_type="multipart/form-data"):
            from flask import g
            g.user_role, g.user_id, g.user_email = "STAFF", 3, "office@example.invalid"
            return self.update(42)

    def stored(self):
        m = self.models
        m.db.session.expire_all()
        return m.db.session.get(m.CertificateRequest, 42), m.db.session.get(m.CertificateRelease, 42)

    def test_release_requires_recipient_relationship_and_id_check(self):
        for body in [{"releasedToName": ""}, {"releasedToName": "M4ria <script>"},
                     {"releasedToRelationship": "Neighbour"}, {"idChecked": False}, {"idChecked": "yes"}]:
            with self.subTest(body=body):
                self.assertEqual(status(self.release(**body)), 400)
                request_row, release_row = self.stored()
                self.assertEqual(request_row.status, "Ready")
                self.assertIsNone(release_row)

    def test_release_requires_a_real_proof_of_pickup_file(self):
        for proof in [None, ("proof.exe", self.PNG), ("proof.png", b"not an image"), ("proof.pdf", self.PNG)]:
            with self.subTest(proof=proof and proof[0]):
                self.assertEqual(status(self.release(proof=proof)), 400)
                request_row, release_row = self.stored()
                self.assertEqual(request_row.status, "Ready")
                self.assertIsNone(release_row)
        self.assertEqual(self.saved, [])

    def test_release_records_who_received_the_paper(self):
        self.assertEqual(status(self.release(releasedToName="  Jose   Halimbawa ",
                                             releasedToRelationship="Authorized representative")), 200)
        request_row, release_row = self.stored()
        self.assertEqual(request_row.status, "Released")
        self.assertEqual(release_row.released_to_name, "Jose Halimbawa")
        self.assertEqual(release_row.released_to_relationship, "Authorized representative")
        self.assertTrue(release_row.id_checked)
        self.assertEqual(release_row.released_by, "office@example.invalid")
        audit = self.models.AuditLog.query.order_by(self.models.AuditLog.id.desc()).first()
        self.assertIn("ID checked", audit.action)
        self.assertIn("proof of pickup uploaded", audit.action)
        self.assertEqual(self.saved, ["uploads/releases/request_42/pickup_proof.png"])
        self.assertEqual(status(self.release()), 400, "a released request cannot be released twice")

    def test_test_payment_cannot_release(self):
        m = self.models
        row = m.db.session.get(m.CertificateRequest, 42)
        row.payment_method = "PAYMONGO_TEST"
        m.db.session.commit()
        self.assertEqual(status(self.release()), 409)
        self.assertIsNone(self.stored()[1])

    def test_missing_migration_changes_nothing(self):
        m = self.models
        m.CertificateRelease.__table__.drop(m.db.engine)
        result = self.release()
        self.assertEqual(status(result), 503)
        self.assertIn("migration", result[0]["error"])
        m.db.session.expire_all()
        self.assertEqual(m.db.session.get(m.CertificateRequest, 42).status, "Ready")


if __name__ == "__main__":
    unittest.main()
