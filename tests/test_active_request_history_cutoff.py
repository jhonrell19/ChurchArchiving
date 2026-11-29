"""Offline tests: legacy requests are hidden only from active queues.

No Supabase connection, migrations, payment provider calls or data writes.
"""
import ast
import os
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

SERVER = Path(__file__).resolve().parents[1] / "church_backend/server.py"
SOURCE = SERVER.read_text(encoding="utf-8")


class Column:
    def __init__(self, name):
        self.name = name

    def __gt__(self, threshold):
        return lambda row: getattr(row, self.name) > threshold

    def in_(self, values):
        return lambda row: getattr(row, self.name) in values

    def desc(self):
        return self


class FakeQuery:
    """Enough of SQLAlchemy's query interface to exercise role and ID filters."""
    def __init__(self, rows):
        self.rows = list(rows)

    def filter_by(self, **kwargs):
        self.rows = [r for r in self.rows
                     if all(getattr(r, key) == val for key, val in kwargs.items())]
        return self

    def filter(self, condition):
        self.rows = [r for r in self.rows if condition(r)]
        return self

    def order_by(self, *_args):
        return self

    def all(self):
        return list(self.rows)


class ActiveRequestHistoryCutoffTests(unittest.TestCase):
    def setUp(self):
        self.rows = [
            SimpleNamespace(id=3, requester_user_id=7, history_hidden=False,
                            sacrament_type="baptismal", status="Ready", payment_status="Paid"),
            SimpleNamespace(id=8, requester_user_id=7, history_hidden=False,
                            sacrament_type="baptismal", status="Ready", payment_status="Paid"),
            SimpleNamespace(id=9, requester_user_id=7, history_hidden=False,
                            sacrament_type="marriage", status="Pending", payment_status="Unpaid"),
            SimpleNamespace(id=10, requester_user_id=7, history_hidden=False,
                            sacrament_type="baptismal", status="Pending", payment_status="Unpaid"),
            SimpleNamespace(id=11, requester_user_id=42, history_hidden=False,
                            sacrament_type="baptismal", status="Pending", payment_status="Unpaid"),
            SimpleNamespace(id=12, requester_user_id=7, history_hidden=True,
                            sacrament_type="baptismal", status="Released", payment_status="Paid"),
        ]
        nodes = []
        for node in ast.parse(SOURCE).body:
            if isinstance(node, ast.FunctionDef) and node.name in {
                "_active_request_archive_cutoff", "api_get_requests"
            }:
                node.decorator_list = []
                nodes.append(node)
        self.assertEqual(len(nodes), 2)
        self.scope = {
            "os": os,
            "app": SimpleNamespace(logger=Mock()),
            "request": SimpleNamespace(args={}),
            "g": SimpleNamespace(user_role="USER"),
            "current_user_id": lambda: 7,
            "CertificateRequest": SimpleNamespace(
                id=Column("id"),
                sacrament_type=Column("sacrament_type"),
                is_urgent=Column("is_urgent"),
            ),
            "allowed_types_for_current_role": lambda: ["baptismal", "marriage"],
            "request_metadata": lambda ids: ({}, {}),
            "serialize_request": lambda row, _metadata: {"id": row.id},
        }
        exec(compile(ast.Module(body=nodes, type_ignores=[]), str(SERVER), "exec"),
             self.scope)

    def list_ids(self, role="USER"):
        self.scope["g"].user_role = role
        self.scope["CertificateRequest"].query = FakeQuery(self.rows)
        result = self.scope["api_get_requests"]()
        self.assertIsInstance(result, dict)
        self.assertIn("requests", result)
        return [row["id"] for row in result["requests"]]

    def test_cutoff_off_keeps_existing_user_and_staff_lists(self):
        with patch.dict(os.environ, {"PARISH_REQUEST_ARCHIVE_THROUGH_ID": ""}):
            self.assertEqual(self.list_ids("USER"), [3, 8, 9, 10])
            self.assertEqual(self.list_ids("STAFF"), [3, 8, 9, 10, 11, 12])

    def test_cutoff_hides_legacy_requests_but_not_newones(self):
        with patch.dict(os.environ, {"PARISH_REQUEST_ARCHIVE_THROUGH_ID": "9"}):
            self.assertEqual(self.list_ids("USER"), [10])
            self.assertEqual(self.list_ids("STAFF"), [10, 11, 12])
            self.assertEqual(self.list_ids("BURIAL_ADMIN"), [10, 11, 12])

    def test_invalid_setting_does_not_hide_anything(self):
        for value in ("garbled", "-1", "999999999999", "5.5"):
            with self.subTest(value=value):
                with patch.dict(os.environ, {"PARISH_REQUEST_ARCHIVE_THROUGH_ID": value}):
                    self.assertEqual(self.list_ids("USER"), [3, 8, 9, 10])

    def test_only_supported_roles_can_list(self):
        with patch.dict(os.environ, {"PARISH_REQUEST_ARCHIVE_THROUGH_ID": "9"}):
            self.scope["g"].user_role = "ADMIN"
            self.scope["CertificateRequest"].query = FakeQuery(self.rows)
            self.assertEqual(self.scope["api_get_requests"]()[1], 403)

    def test_query_filtered_before_counts_search_and_pagination(self):
        function = SOURCE[SOURCE.index("def api_get_requests():"):
                          SOURCE.index('@app.route("/api/requests/<int:request_id>/cancel"')]
        self.assertLess(function.index("archive_through_id = _active_request_archive_cutoff()"),
                        function.index('term = request.args.get("q"'))
        self.assertLess(function.index("archive_through_id = _active_request_archive_cutoff()"),
                        function.index('summary") == "counts"'))
        self.assertLess(function.index("archive_through_id = _active_request_archive_cutoff()"),
                        function.index('if "page" in request.args'))
        self.assertNotIn("db.session.delete", function)
        self.assertNotIn("db.session.commit", function)

    def test_direct_authorized_history_retrieval_not_changed(self):
        function = SOURCE[SOURCE.index("def api_get_single_request(request_id):"):
                          SOURCE.index('@app.route("/api/requests/<int:request_id>/demo-pay"')]
        self.assertNotIn("_active_request_archive_cutoff", function)
        self.assertIn("requester_user_id != user_id", function)
        self.assertIn("staff_can_access_request", function)


if __name__ == "__main__":
    unittest.main()
