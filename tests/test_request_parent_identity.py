"""Exercise request creation and scoped, paginated search with a fictional archive."""
import os
import unittest
import unicodedata
from unittest.mock import patch
from types import SimpleNamespace
from church_backend.certificate_identity import validate_identity

from flask import Flask, g, request
from sqlalchemy import func, or_
from church_backend.models import CertificateIdentity, CertificateIdClaim, CertificateStatusHistory, CertificateRequest, AuditLog, db
from church_backend import recipient_verification
from test_phase8_certificate_access import load_function


class RequestIdentityTests(unittest.TestCase):
    def setUp(self):
        app = Flask(__name__)
        app.config['SQLALCHEMY_DATABASE_URI'] = 'sqlite://'
        db.init_app(app)
        ctx = app.app_context()
        ctx.push()
        self.addCleanup(ctx.pop)
        db.create_all()
        # Exercise request persistence and search without per-request OTP.
        imports = patch.dict("sys.modules", {
            "certificate_identity": SimpleNamespace(validate_identity=validate_identity),
        })
        imports.start()
        self.addCleanup(imports.stop)
        scope = dict(CertificateIdentity=CertificateIdentity, CertificateStatusHistory=CertificateStatusHistory, request=request, g=g, db=db, func=func, or_=or_,
                     os=os, unicodedata=unicodedata, CertificateRequest=CertificateRequest,
                     AuditLog=AuditLog, CertificateIdClaim=CertificateIdClaim,
                     recipient_verification=recipient_verification,
                     MAIN_ADMIN_TYPES=['baptismal'],
                     require_roles=lambda *roles: None if g.user_role in roles else ({}, 403),
                     current_user_id=lambda: g.user_id, qrph_claim_summary=lambda rid: None, relative_claims_enabled=lambda: False,
                     allowed_types_for_current_role=lambda: ['baptismal'],
                     get_certificate_fees=lambda: {'baptismal': 100, 'urgent': 0})
        load_function('request_metadata', scope)
        scope.setdefault("os", __import__("os"))
        load_function('demo_charge_cents', scope)
        load_function('qrph_charge_cents', scope)
        load_function('amount_due_cents', scope)
        load_function('serialize_request', scope)
        # The scoped list endpoint now uses a side-effect-free optional cutoff.
        # Keep the existing SQLite request integration test exercising it.
        scope['app'] = app
        load_function('_active_request_archive_cutoff', scope)
        # Find My Record runs again on the server at submission (Staff-only hint).
        from church_backend.archive_matching import find_record
        from church_backend.models import Document
        scope.update(Document=Document, find_record=find_record)
        for helper in ('_lookup_entry', '_run_lookup', '_lookup_fields'):
            load_function(helper, scope)
        app.add_url_rule('/requests', methods=['GET'], view_func=load_function('api_get_requests', scope))
        app.add_url_rule('/requests', methods=['POST'], view_func=load_function('api_create_request', scope))
        self.client = app.test_client()
        self.role = 'USER'
        self.uid = 1

        @app.before_request
        def identity():
            g.user_email = 'requester@example.invalid'
            g.user_role, g.user_id, g.user_name = self.role, self.uid, 'Ana Sample'

    @patch.dict(os.environ, PARISH_PORTAL_SETTINGS='disabled', FLASK_INTERNAL_KEY='test-internal-key')
    def test_required_fields_matching_and_legacy(self):
        payload = dict(personName='Ana Sample', purpose='Personal copy', sacramentType='baptismal',
                       motherFullName='Ana María Dela Cruz', fatherFullName="Emil O’Reyes",
                       pickupIdType='Postal ID', pickupIdNumber='pid-0000 1234')
        # The pickup ID is required and must be an accepted government ID.
        for bad in [{'pickupIdType': None}, {'pickupIdType': 'School ID'}, {'pickupIdNumber': '12'}]:
            self.assertEqual(self.client.post('/requests', json={**payload, **bad}).status_code, 400, bad)
        # Evaluator-simplified form: approximate baptism date + relationship only.
        payload.update(identity={'baptism':'1990','relationship':'Self'})
        # Email verification happens at account sign-in, never at each request.
        # The backend still validates identity details and saves them for staff review.
        for key in ['motherFullName', 'fatherFullName']:
            for invalid in [None, '  ', '123', 'X' * 151]:
                self.assertEqual(self.client.post('/requests', json={**payload, key: invalid}).status_code, 400)
        # Reject letter/number swaps and free-form years at the HTTP boundary.
        self.assertEqual(self.client.post('/requests', json={**payload, 'personName': 'Ana 123'}).status_code, 400)
        self.assertEqual(self.client.post('/requests', json={**payload, 'recordDateHint': '2018'}).status_code, 400)
        self.assertEqual(self.client.post('/requests', json={**payload, 'recordDateHint': '2099-01-01'}).status_code, 400)
        self.assertEqual(self.client.post('/requests', json={**payload, 'recordDateHint': '2023-02-29'}).status_code, 400)
        for bad_date in ['2099', 'March 1990', '1990-13', '']:
            self.assertEqual(self.client.post('/requests', json={
                **payload, 'identity': {**payload['identity'], 'baptism': bad_date}
            }).status_code, 400, bad_date)
        saved = self.client.post('/requests', json={**payload, 'recordDateHint': '2000-02-29'})
        self.assertEqual(saved.status_code, 201, saved.json)
        self.assertEqual(saved.json['request']['recordDateHint'], '2000-02-29')
        self.assertEqual(saved.json['request']['motherFullName'], payload['motherFullName'])
        self.assertNotIn('requesterAddress', saved.json['request'])
        # The server-side archive search result is stored for Staff only.
        claim = db.session.get(CertificateIdClaim, saved.json['request']['id'])
        self.assertEqual((claim.id_type, claim.id_last4), ('Postal ID', '1234'))
        self.assertNotIn('00001234', claim.id_hash, 'the full ID number is never stored')
        stored = db.session.get(CertificateIdentity, saved.json['request']['id']).fields
        self.assertEqual(stored['lookupOutcome'], 'none')
        self.assertNotIn('lookupOutcome', saved.json['request']['identity'])
        self.assertEqual(saved.json['request']['identity']['baptism'], '1990')
        self.uid = 2
        self.assertEqual(self.client.get('/requests?page=1').json['requests'], [])
        self.assertEqual(self.client.post('/requests', json={**payload, 'motherFullName': 'Rosa Sample'}).status_code, 201)
        # Actual in-memory SQLAlchemy integration: historical rows are
        # preserved but excluded from BOTH role lists, counts and search.
        with patch.dict(os.environ, PARISH_REQUEST_ARCHIVE_THROUGH_ID='1'):
            mine = self.client.get('/requests?page=1').json
            self.assertEqual([r['id'] for r in mine['requests']], [2])
            self.role = 'STAFF'
            office = self.client.get('/requests?page=1').json
            self.assertEqual([r['id'] for r in office['requests']], [2])
            self.assertEqual(office['counts'], {'Pending': 1})
            self.assertEqual(self.client.get('/requests?q=dela%20cruz&page=1').json['requests'], [])
        self.role = 'STAFF'
        data = self.client.get('/requests?q=dela%20cruz&page=1').json
        self.assertEqual(data['counts'], {'Pending': 1})
        self.assertEqual(data['requests'][0]['requesterUserId'], 1)
        # Super Admin manages policy and aggregates, not personal request records.
        self.role = 'ADMIN'
        self.assertEqual(self.client.get('/requests?q=dela%20cruz&page=1').status_code, 403)
        record = db.session.get(CertificateRequest, 1)
        record.mother_full_name = record.father_full_name = None
        db.session.commit()
        self.role, self.uid = 'USER', 1
        self.assertIsNone(self.client.get('/requests?page=1').json['requests'][0]['fatherFullName'])

    @patch.dict(os.environ, PARISH_PORTAL_SETTINGS='disabled')
    def test_retired_document_types_are_rejected(self):
        # Only baptismal, confirmation and marriage certificates can be requested.
        for retired in ('ownership', 'land_agreement'):
            res = self.client.post('/requests', json=dict(
                personName='Fictional Holder', purpose='Personal Record', sacramentType=retired))
            self.assertEqual(res.status_code, 400, res.json)
