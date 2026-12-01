"""Isolated security regressions; no network, credentials, or live database."""
import ast
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

SERVER = Path(__file__).resolve().parents[1] / "church_backend/server.py"


def load_function(name, scope):
    tree = ast.parse(SERVER.read_text(encoding="utf-8"))
    node = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == name)
    node.decorator_list = []
    exec(compile(ast.Module(body=[node], type_ignores=[]), str(SERVER), "exec"), scope)
    return scope[name]


def status(result):
    return result[1] if isinstance(result, tuple) else 200


class StubJson(dict):
    def __init__(self, values):
        super().__init__(values)
        self.headers = {}


class CertificateOwnershipTests(unittest.TestCase):
    def setUp(self):
        self.record = SimpleNamespace(
            id=42, requester_user_id=7, sacrament_type="baptismal",
            status="Released", payment_status="Paid", payment_method="CASH",
            generated_file="uploads/releases/request_42/fictional.pdf",
        )
        self.db = Mock()
        self.db.session.get.return_value = self.record
        self.role = "USER"
        self.actor_id = 7
        self.read_file = Mock(return_value="C:/fixture/fictional.pdf")
        self.send_file = Mock(return_value={"ok": True})
        self.scope = {
            "db": self.db,
            "request": SimpleNamespace(args={}),
            "jsonify": lambda value: StubJson(value),
            "private_uploads": SimpleNamespace(signed_download=Mock(return_value="https://storage.example.test/signed-fixture")),
            "CertificateRequest": object,
            "g": SimpleNamespace(user_role="USER"),
            "current_user_id": lambda: self.actor_id,
            "staff_can_access_request": lambda request: (
                self.scope["g"].user_role == "ADMIN" and request.sacrament_type in
                {"baptismal", "confirmation", "marriage"}
            ) or (
                self.scope["g"].user_role == "BURIAL_ADMIN" and request.sacrament_type in
                {"ownership", "land_agreement", "burial"}
            ),
            "_payment_is_test_only": lambda request: request.payment_method == "DEMO",
            "normalize_path": lambda path: path,
            "readable_upload": self.read_file,
            "os": SimpleNamespace(path=SimpleNamespace(isfile=lambda path: True,
                                     dirname=lambda path: "C:/fixture",
                                     basename=lambda path: "fictional.pdf")),
            "posixpath": __import__("posixpath"),
            "send_from_directory": self.send_file,
        }
        self.download = load_function("api_download_request_document", self.scope)

    def test_second_parishioner_cannot_download_by_request_id(self):
        self.actor_id = 8
        self.assertEqual(status(self.download(42)), 403)
        self.read_file.assert_not_called()

    def test_no_download_before_payment_or_release(self):
        for state in [("Approved", "Paid"), ("Released", "Pending")]:
            with self.subTest(state=state):
                self.record.status, self.record.payment_status = state
                self.assertEqual(status(self.download(42)), 403)
        self.read_file.assert_not_called()

    def test_demo_payment_does_not_authorize_certificate(self):
        self.record.payment_method = "DEMO"
        self.assertEqual(status(self.download(42)), 403)

    def test_owner_gets_paper_pickup_notice_instead_of_file(self):
        # Evaluator rule: the official certificate is signed, dry-sealed paper.
        result = self.download(42)
        self.assertEqual(status(result), 403)
        self.assertIn("parish office", result[0]["error"])
        self.assertIn("View preview", result[0]["error"])
        self.read_file.assert_not_called()
        self.send_file.assert_not_called()

    def _as_office_staff(self):
        self.scope["g"].user_role = "STAFF"
        self.scope["staff_can_access_request"] = lambda request: request.sacrament_type in {
            "baptismal", "confirmation", "marriage"}
        self.download = load_function("api_download_request_document", self.scope)

    def test_office_staff_can_download_file_for_printing(self):
        self._as_office_staff()
        self.assertEqual(status(self.download(42)), 200)
        self.send_file.assert_called_once()

    def test_signed_download_is_staff_only(self):
        self.scope["request"].args = {"signed": "1"}
        self.assertEqual(status(self.download(42)), 403)
        self._as_office_staff()
        result = self.download(42)
        self.assertEqual(result["signedUrl"], "https://storage.example.test/signed-fixture")
        self.assertEqual(result["expiresInSeconds"], 60)

    def test_wrong_office_cannot_download(self):
        self.scope["g"].user_role = "BURIAL_ADMIN"
        self.assertEqual(status(self.download(42)), 403)
        self.read_file.assert_not_called()

    def test_direct_scan_url_is_forbidden_to_parishioner(self):
        scope = {
            "can_access_filepath": lambda _: False,
            "readable_upload": Mock(),
            "send_from_directory": Mock(),
        }
        view = load_function("view_file", scope)
        self.assertEqual(status(view("uploads/baptismal/private-scan.pdf")), 403)
        scope["readable_upload"].assert_not_called()

    def test_archive_original_scan_endpoint_rejects_parishioner(self):
        scope = {
            "require_roles": lambda *_: ({"error": "Forbidden"}, 403),
            "db": Mock(),
        }
        view = load_function("api_archive_original_scan", scope)
        self.assertEqual(status(view(12)), 403)
        scope["db"].session.get.assert_not_called()


if __name__ == "__main__":
    unittest.main()


class ParishionerDirectFileTests(unittest.TestCase):
    """Security test (Dec 2026): the paper-only rule must hold for /files/ and /download/ too."""

    def _scope(self, role):
        from unittest.mock import MagicMock
        released = SimpleNamespace(id=42, requester_user_id=7, status="Released",
                                   payment_status="Paid", payment_method="CASH",
                                   generated_file="uploads/releases/request_42/fictional.pdf")
        cert = MagicMock()
        cert.query.filter.return_value.first.return_value = released  # owned, paid, released
        mass = MagicMock()
        mass.query.filter.return_value.first.return_value = None
        doc = MagicMock()
        doc.query.filter.return_value.first.return_value = None
        return {
            "g": SimpleNamespace(user_role=role), "normalize_path": lambda p: p,
            "func": MagicMock(), "Document": doc, "CertificateRequest": cert, "MassRecord": mass,
            "current_user_id": lambda: 7, "_payment_is_test_only": lambda r: False,
            "MAIN_ADMIN_TYPES": ["baptismal", "confirmation", "marriage"],
            "BURIAL_ADMIN_TYPES": ["burial", "land_agreement", "ownership"],
        }

    def test_owner_cannot_fetch_released_certificate_file_directly(self):
        check = load_function("can_access_filepath", self._scope("USER"))
        self.assertFalse(check("uploads/releases/request_42/fictional.pdf"))

    def test_staff_still_can(self):
        check = load_function("can_access_filepath", self._scope("STAFF"))
        self.assertTrue(check("uploads/releases/request_42/fictional.pdf"))

    def test_storage_path_is_hidden_from_parishioner(self):
        source = SERVER.read_text(encoding="utf-8")
        self.assertIn('("prepared" if r.generated_file else None) if is_parishioner else r.generated_file', source)
        self.assertIn('None if is_parishioner else r.draft_file', source)
