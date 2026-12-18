"""PayPal Checkout for certificate fees (Orders API v2).

The browser never decides that a request is paid. Our server creates the
order, PayPal shows the approval page, and our server captures the order and
checks PayPal's own answer (status, amount, currency and request ID) before
the request is marked Paid. The capture ID becomes the payment reference.

PAYPAL_MODE=sandbox uses PayPal's test site with fake money (the default).
PAYPAL_MODE=live needs PAYPAL_LIVE_ENABLED=YES as well, so a stray key can
never take real money by accident.
"""
import base64
import json
import os
import re
import time
import urllib.error
import urllib.request

API_BASE = {"sandbox": "https://api-m.sandbox.paypal.com", "live": "https://api-m.paypal.com"}
APPROVE_HOSTS = {"sandbox": "https://www.sandbox.paypal.com/", "live": "https://www.paypal.com/"}
ORDER_ID = re.compile(r"^[A-Z0-9]{10,30}$")
CURRENCY = "PHP"

_token_cache = {"value": None, "expires": 0.0, "mode": None}


class PayPalError(RuntimeError):
    """PayPal is unavailable or refused the request. Safe to show to users."""


def paypal_mode():
    """Return 'sandbox' or 'live', or raise ValueError when not configured."""
    mode = os.getenv("PAYPAL_MODE", "sandbox").strip().lower()
    if mode not in API_BASE:
        raise ValueError("PAYPAL_MODE must be sandbox or live.")
    if not os.getenv("PAYPAL_CLIENT_ID", "").strip() or not os.getenv("PAYPAL_CLIENT_SECRET", "").strip():
        raise ValueError("PayPal keys are not set.")
    if mode == "live" and os.getenv("PAYPAL_LIVE_ENABLED") != "YES":
        raise ValueError("Live PayPal needs PAYPAL_LIVE_ENABLED=YES.")
    return mode


def paypal_configured():
    try:
        paypal_mode()
        return True
    except ValueError:
        return False


def method_name(mode, pending=False):
    """Payment method saved on the request, e.g. PAYPAL_SANDBOX or PAYPAL_LIVE_PENDING."""
    return "PAYPAL_" + mode.upper() + ("_PENDING" if pending else "")


def peso_value(cents):
    """PayPal wants the amount as a string with two decimals: 30000 -> '300.00'."""
    cents = int(cents)
    return f"{cents // 100}.{cents % 100:02d}"


def _call(method, path, payload=None, token=None, request_id=None, opener=None):
    mode = paypal_mode()
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    data = None
    if token is None:
        auth = (os.getenv("PAYPAL_CLIENT_ID", "").strip() + ":" + os.getenv("PAYPAL_CLIENT_SECRET", "").strip())
        headers["Authorization"] = "Basic " + base64.b64encode(auth.encode()).decode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
        data = b"grant_type=client_credentials"
    else:
        headers["Authorization"] = "Bearer " + token
        if payload is not None:
            data = json.dumps(payload).encode()
    if request_id:
        # Makes a repeated create/capture return the same result instead of a second one.
        headers["PayPal-Request-Id"] = request_id
    req = urllib.request.Request(API_BASE[mode] + path, data=data, headers=headers, method=method)
    try:
        with (opener or urllib.request.urlopen)(req, timeout=20) as res:
            body = res.read().decode() or "{}"
            return json.loads(body)
    except urllib.error.HTTPError as ex:
        detail = ""
        try:
            detail = json.loads(ex.read().decode()).get("name", "")
        except Exception:
            pass
        raise PayPalError(f"PayPal refused the request (HTTP {ex.code} {detail}).".replace(" )", ")")) from ex
    except (urllib.error.URLError, TimeoutError) as ex:
        raise PayPalError("PayPal could not be reached. Please try again.") from ex


def access_token(opener=None):
    mode = paypal_mode()
    now = time.time()
    if _token_cache["value"] and _token_cache["mode"] == mode and _token_cache["expires"] > now + 60:
        return _token_cache["value"]
    result = _call("POST", "/v1/oauth2/token", opener=opener)
    token = result.get("access_token")
    if not token:
        raise PayPalError("PayPal did not return an access token.")
    _token_cache.update(value=token, mode=mode, expires=now + int(result.get("expires_in", 300)))
    return token


def create_order(request_id, amount_cents, description, return_url, cancel_url, opener=None):
    """Create a PayPal order and return (order_id, approve_url)."""
    body = {
        "intent": "CAPTURE",
        "purchase_units": [{
            "reference_id": f"IFI-REQ-{int(request_id):04d}",
            "custom_id": str(int(request_id)),
            "description": description[:127],
            "amount": {"currency_code": CURRENCY, "value": peso_value(amount_cents)},
        }],
        "payment_source": {"paypal": {"experience_context": {
            "brand_name": "Smart Parish System",
            "shipping_preference": "NO_SHIPPING",
            "user_action": "PAY_NOW",
            "return_url": return_url,
            "cancel_url": cancel_url,
        }}},
    }
    order = _call("POST", "/v2/checkout/orders", body, token=access_token(opener),
                  request_id=f"ifi-order-{int(request_id)}-{int(time.time())}", opener=opener)
    return order.get("id"), approve_link(order)


def approve_link(order):
    mode = paypal_mode()
    for link in order.get("links") or []:
        href = link.get("href") or ""
        if link.get("rel") in {"payer-action", "approve"} and href.startswith(APPROVE_HOSTS[mode]):
            return href
    return None


def get_order(order_id, opener=None):
    if not ORDER_ID.fullmatch(order_id or ""):
        raise PayPalError("Invalid PayPal order ID.")
    return _call("GET", "/v2/checkout/orders/" + order_id, token=access_token(opener), opener=opener)


def capture_order(order_id, opener=None):
    if not ORDER_ID.fullmatch(order_id or ""):
        raise PayPalError("Invalid PayPal order ID.")
    try:
        return _call("POST", f"/v2/checkout/orders/{order_id}/capture", {}, token=access_token(opener),
                     request_id="ifi-capture-" + order_id, opener=opener)
    except PayPalError as ex:
        # Already captured (for example by the webhook): read the order instead.
        if "ORDER_ALREADY_CAPTURED" in str(ex) or "UNPROCESSABLE_ENTITY" in str(ex):
            return get_order(order_id, opener=opener)
        raise


def verified_capture(order, request_id, expected_cents):
    """Check PayPal's answer. Returns (capture_id, problem); exactly one is None.

    problem is 'pending' while PayPal is still processing the money.
    """
    if not isinstance(order, dict):
        return None, "PayPal returned an unreadable answer."
    units = order.get("purchase_units") or []
    if len(units) != 1:
        return None, "PayPal order does not match this request."
    unit = units[0]
    if str(unit.get("custom_id") or "") != str(int(request_id)):
        return None, "PayPal order belongs to a different request."
    captures = ((unit.get("payments") or {}).get("captures") or [])
    if not captures:
        return None, "pending" if order.get("status") in {"APPROVED", "PAYER_ACTION_REQUIRED", "CREATED"} \
            else "PayPal has no payment for this order."
    capture = captures[-1]
    amount = capture.get("amount") or {}
    if amount.get("currency_code") != CURRENCY or amount.get("value") != peso_value(expected_cents):
        return None, "The amount PayPal received does not match the fee."
    if capture.get("status") == "PENDING":
        return None, "pending"
    if capture.get("status") != "COMPLETED" or order.get("status") != "COMPLETED":
        return None, "PayPal did not complete this payment."
    capture_id = capture.get("id") or ""
    if not re.fullmatch(r"[A-Z0-9]{10,30}", capture_id):
        return None, "PayPal returned an invalid capture ID."
    return capture_id, None


def order_id_from_webhook(event):
    """Find the order ID in a PayPal webhook event (capture or order events)."""
    resource = (event or {}).get("resource") or {}
    related = ((resource.get("supplementary_data") or {}).get("related_ids") or {})
    candidate = related.get("order_id") or (resource.get("id") if str(event.get("event_type", "")).startswith("CHECKOUT.ORDER") else "")
    return candidate if ORDER_ID.fullmatch(candidate or "") else None


def verify_webhook(headers, event, opener=None):
    """Ask PayPal whether this webhook is genuine (needs PAYPAL_WEBHOOK_ID)."""
    webhook_id = os.getenv("PAYPAL_WEBHOOK_ID", "").strip()
    if not webhook_id:
        return False
    body = {
        "auth_algo": headers.get("paypal-auth-algo", ""),
        "cert_url": headers.get("paypal-cert-url", ""),
        "transmission_id": headers.get("paypal-transmission-id", ""),
        "transmission_sig": headers.get("paypal-transmission-sig", ""),
        "transmission_time": headers.get("paypal-transmission-time", ""),
        "webhook_id": webhook_id,
        "webhook_event": event,
    }
    result = _call("POST", "/v1/notifications/verify-webhook-signature", body, token=access_token(opener), opener=opener)
    return result.get("verification_status") == "SUCCESS"
