"""PayPal checkout: only PayPal's own verified answer can mark a request Paid."""
import io
import json
import pathlib
import sys
import urllib.error

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "church_backend"))
import paypal_payments as pp  # noqa: E402


@pytest.fixture(autouse=True)
def sandbox_keys(monkeypatch):
    monkeypatch.setenv("PAYPAL_MODE", "sandbox")
    monkeypatch.setenv("PAYPAL_CLIENT_ID", "fictional-client")
    monkeypatch.setenv("PAYPAL_CLIENT_SECRET", "fictional-secret")
    monkeypatch.delenv("PAYPAL_LIVE_ENABLED", raising=False)
    pp._token_cache.update(value=None, expires=0.0, mode=None)


def order(status="COMPLETED", capture_status="COMPLETED", value="300.00", currency="PHP", custom_id="7"):
    return {"id": "5O190127TN364715T", "status": status, "purchase_units": [{
        "custom_id": custom_id,
        "payments": {"captures": [{"id": "3C679366HH908993F", "status": capture_status,
                                   "amount": {"currency_code": currency, "value": value}}]}}]}


def test_mode_rules(monkeypatch):
    assert pp.paypal_mode() == "sandbox"
    monkeypatch.setenv("PAYPAL_MODE", "live")
    with pytest.raises(ValueError):
        pp.paypal_mode()  # live needs PAYPAL_LIVE_ENABLED=YES
    monkeypatch.setenv("PAYPAL_LIVE_ENABLED", "YES")
    assert pp.paypal_mode() == "live"
    monkeypatch.delenv("PAYPAL_CLIENT_SECRET")
    assert pp.paypal_configured() is False


def test_amount_format_and_method_names():
    assert pp.peso_value(30000) == "300.00"
    assert pp.peso_value(105) == "1.05"
    assert pp.method_name("sandbox") == "PAYPAL_SANDBOX"
    assert pp.method_name("live", pending=True) == "PAYPAL_LIVE_PENDING"


def test_verified_capture_accepts_only_exact_completed_payment():
    assert pp.verified_capture(order(), 7, 30000) == ("3C679366HH908993F", None)
    assert pp.verified_capture(order(value="1.00"), 7, 30000)[1].startswith("The amount")
    assert pp.verified_capture(order(currency="USD"), 7, 30000)[1].startswith("The amount")
    assert pp.verified_capture(order(custom_id="8"), 7, 30000)[1].startswith("PayPal order belongs")
    assert pp.verified_capture(order(capture_status="PENDING", status="COMPLETED"), 7, 30000) == (None, "pending")
    assert pp.verified_capture(order(capture_status="DECLINED"), 7, 30000)[0] is None
    approved = {"status": "APPROVED", "purchase_units": [{"custom_id": "7"}]}
    assert pp.verified_capture(approved, 7, 30000) == (None, "pending")


class FakePayPal:
    def __init__(self, replies):
        self.replies = list(replies)
        self.calls = []

    def __call__(self, req, timeout=0):
        self.calls.append((req.get_method(), req.full_url, dict(req.header_items())))
        status, body = self.replies.pop(0)
        if status >= 400:
            raise urllib.error.HTTPError(req.full_url, status, "err", {}, io.BytesIO(json.dumps(body).encode()))
        return io.BytesIO(json.dumps(body).encode())


def test_create_order_uses_sandbox_and_returns_approval_page():
    fake = FakePayPal([
        (200, {"access_token": "tok", "expires_in": 3000}),
        (200, {"id": "5O190127TN364715T", "links": [
            {"rel": "payer-action", "href": "https://www.sandbox.paypal.com/checkoutnow?token=5O190127TN364715T"}]}),
    ])
    order_id, link = pp.create_order(7, 30000, "Baptismal certificate", "https://example.org/r", "https://example.org/c", opener=fake)
    assert order_id == "5O190127TN364715T"
    assert link.startswith("https://www.sandbox.paypal.com/")
    assert all(url.startswith("https://api-m.sandbox.paypal.com/") for _, url, _ in fake.calls)


def test_approve_link_rejects_other_hosts():
    assert pp.approve_link({"links": [{"rel": "payer-action", "href": "https://evil.example/pay"}]}) is None


def test_already_captured_order_is_read_back(monkeypatch):
    fake = FakePayPal([
        (200, {"access_token": "tok", "expires_in": 3000}),
        (422, {"name": "UNPROCESSABLE_ENTITY", "details": [{"issue": "ORDER_ALREADY_CAPTURED"}]}),
        (200, order()),
    ])
    result = pp.capture_order("5O190127TN364715T", opener=fake)
    assert result["status"] == "COMPLETED"


def test_webhook_order_id():
    event = {"event_type": "PAYMENT.CAPTURE.COMPLETED",
             "resource": {"supplementary_data": {"related_ids": {"order_id": "5O190127TN364715T"}}}}
    assert pp.order_id_from_webhook(event) == "5O190127TN364715T"
    assert pp.order_id_from_webhook({"event_type": "PAYMENT.CAPTURE.COMPLETED", "resource": {}}) is None


def test_server_rules():
    server = (ROOT / "church_backend/server.py").read_text(encoding="utf-8")
    # Sandbox money never releases a certificate; live PayPal can.
    assert "method.startswith('PAYPAL_SANDBOX')" in server
    assert '"QRPH_VERIFIED", "PAYPAL_LIVE"}' in server
    # The return link alone proves nothing: the order must be the one this request created.
    assert "cert.payment_reference != order_id" in server
    # PayPal replaces QR Ph when its keys are set.
    assert '"manualQrphAvailable": qrph_code_configured() and not paypal_payments.paypal_configured()' in server
    proxy = (ROOT / "src/app/api/backend/[...path]/route.ts").read_text(encoding="utf-8")
    assert "paypal-(order|capture)" in proxy


def test_demo_charge_applies_to_paypal_but_screens_show_fee():
    server = (ROOT / "church_backend/server.py").read_text(encoding="utf-8")
    start = server.index("def paypal_charge_cents(cert):")
    assert "demo_charge_cents()" in server[start:start + 600]
    start = server.index("def amount_due_cents(cert):")
    assert "int(cert.total_fee or 0) * 100" in server[start:start + 600]


def test_released_certificate_is_view_only():
    server = (ROOT / "church_backend/server.py").read_text(encoding="utf-8")
    start = server.index('@app.route("/api/requests/<int:request_id>/certificate-view"')
    route = server[start:start + 2000]
    assert 'require_roles("USER")' in route and 'cert.status != "Released"' in route
    assert "cert.requester_user_id != current_user_id()" in route
    assert "official_preview_png(document)" in route and "no-store" in route
    proxy = (ROOT / "src/app/api/backend/[...path]/route.ts").read_text(encoding="utf-8")
    assert "certificate-view$/.test(path)) return m === 'GET' && role === 'USER'" in proxy
    dialog = (ROOT / "src/components/CertificateViewDialog.tsx").read_text(encoding="utf-8")
    assert "draggable={false}" in dialog and "onContextMenu" in dialog and "download" not in dialog.split("*/", 1)[1]


def test_unfinished_return_is_checked_with_paypal():
    """A parishioner who approved on PayPal but never came back must not stay Unpaid."""
    server = (ROOT / "church_backend/server.py").read_text(encoding="utf-8")
    start = server.index("def api_paypal_check(request_id):")
    body = server[start:server.index("@app.route", start)]
    # Ownership checked; Paid only through _paypal_finish (amount, currency, request, COMPLETED).
    assert "cert.requester_user_id != current_user_id()" in body
    assert "staff_can_access_request(cert)" in body
    assert "return _paypal_finish(cert, order, mode, actor)" in body
    assert 'payment_status = "Paid"' not in body
    # An order PayPal no longer has (expired, never paid) lets the parishioner pay again.
    start = server.index("def _paypal_existing_order(cert):")
    assert '"HTTP 404" not in str(ex)' in server[start:start + 700]
    proxy = (ROOT / "src/app/api/backend/[...path]/route.ts").read_text(encoding="utf-8")
    assert "paypal-check$/.test(path)) return m === 'POST' && (role === 'USER' || role === 'STAFF')" in proxy
    page = (ROOT / "src/app/dashboard/components/RequestsPage.tsx").read_text(encoding="utf-8")
    assert "/paypal-check`" in page
