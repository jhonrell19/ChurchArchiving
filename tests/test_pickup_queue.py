"""Pickup queue: Staff/Admin only, first ready = first served, numbers on Ready requests."""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SERVER = (ROOT / "church_backend" / "server.py").read_text(encoding="utf-8")
PROXY = (ROOT / "src/app/api/backend/[...path]/route.ts").read_text(encoding="utf-8")


class PickupQueueTests(unittest.TestCase):
    def test_endpoint_is_staff_and_admin_only(self):
        self.assertRegex(SERVER, r'@app.route\("/api/requests/pickup-queue", methods=\["GET"\]\)\s*@require_roles\("STAFF", "ADMIN"\)')
        self.assertIn("path === 'api/requests/pickup-queue') return m === 'GET' && ['STAFF', 'ADMIN'].includes(role)", PROXY)

    def test_order_is_oldest_ready_first_and_only_ready(self):
        body = SERVER[SERVER.index("def pickup_queue_rows"):SERVER.index("def pickup_queue_positions")]
        self.assertIn("r.status = 'Ready'", body)
        self.assertIn("ORDER BY ready_at, r.id", body)

    def test_list_numbers_only_ready_requests(self):
        self.assertIn('if item.get("status") == "Ready":', SERVER)


if __name__ == "__main__":
    unittest.main()
