from flask_sqlalchemy import SQLAlchemy
from datetime import datetime

db = SQLAlchemy()

class Document(db.Model):
    id = db.Column(db.Integer, primary_key=True)

    person_name = db.Column(db.String(200))
    sacrament_type = db.Column(db.String(100))
    parish = db.Column(db.String(200))
    priest = db.Column(db.String(200))
    date_of_record = db.Column(db.String(100))

    book_number = db.Column(db.String(100))
    page_number = db.Column(db.String(100))
    certificate_number = db.Column(db.String(100))
    document_type = db.Column(db.String(100))

    filename = db.Column(db.String(300))
    filepath = db.Column(db.String(500))

    file_hash = db.Column(db.String(200), nullable=True)
    department = db.Column(db.String(100), nullable=True)
    ocr_text = db.Column(db.Text, nullable=True)
    extracted_metadata = db.Column(db.Text, nullable=True)
    record_data = db.Column(db.Text, nullable=True)

    uploaded_by = db.Column(db.String(100))
    active = db.Column(db.Boolean, default=True)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)


class AuditLog(db.Model):
    id = db.Column(db.Integer, primary_key=True)

    user = db.Column(db.String(100))
    action = db.Column(db.String(500))
    document_id = db.Column(db.Integer)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)


class CertificateRequest(db.Model):
    id = db.Column(db.Integer, primary_key=True)

    # REAL OWNER OF THE REQUEST
    requester_user_id = db.Column(
        db.Integer,
        nullable=True,
        index=True
    )

    requester_name = db.Column(
        db.String(200),
        nullable=False
    )

    requester_email = db.Column(
        db.String(200)
    )

    contact_number = db.Column(
        db.String(100)
    )

    mother_full_name = db.Column(db.String(150))
    father_full_name = db.Column(db.String(150))

    sacrament_type = db.Column(
        db.String(100),
        nullable=False
    )

    person_name = db.Column(
        db.String(200),
        nullable=False
    )

    purpose = db.Column(
        db.String(300)
    )

    history_hidden = db.Column(db.Boolean, nullable=False, default=False)

    record_date_hint = db.Column(db.String(100), nullable=True)
    record_details = db.Column(db.String(500), nullable=True)

    # How the request arrived: 'online' (parishioner account) or 'walk_in'
    # (Staff at the office, no account). deploy/migrations/20261130_request_channel.sql
    channel = db.Column(db.Text, nullable=False, default="online", server_default="online")
    created_by_staff = db.Column(db.Text, nullable=True)

    # REGULAR / URGENT
    is_urgent = db.Column(
        db.Boolean,
        default=False,
        nullable=False
    )

    # DEMO PAYMENT VALUES
    # Stored as whole Philippine pesos for now.
    base_fee = db.Column(
        db.Integer,
        default=0,
        nullable=False
    )

    urgent_fee = db.Column(
        db.Integer,
        default=0,
        nullable=False
    )

    total_fee = db.Column(
        db.Integer,
        default=0,
        nullable=False
    )

    payment_status = db.Column(
        db.String(30),
        default="Unpaid",
        nullable=False
    )

    payment_method = db.Column(
        db.String(50),
        nullable=True
    )

    payment_reference = db.Column(
        db.String(100),
        nullable=True
    )

    paid_at = db.Column(
        db.DateTime,
        nullable=True
    )

    # REQUEST PROCESSING
    status = db.Column(
        db.String(50),
        default="Pending"
    )

    remarks = db.Column(
        db.String(500)
    )

    matched_document_id = db.Column(
        db.Integer,
        nullable=True
    )

    draft_file = db.Column(
        db.String(500),
        nullable=True
    )

    generated_file = db.Column(
        db.String(500),
        nullable=True
    )

    created_at = db.Column(
        db.DateTime,
        default=datetime.utcnow
    )

    updated_at = db.Column(
        db.DateTime,
        default=datetime.utcnow,
        onupdate=datetime.utcnow
    )

class MassRecord(db.Model):
    id = db.Column(db.Integer, primary_key=True)

    title = db.Column(db.String(300), nullable=False)
    priest = db.Column(db.String(200))
    category = db.Column(db.String(100))
    mass_date = db.Column(db.String(100))
    duration = db.Column(db.String(100))

    status = db.Column(db.String(50), default="Pending")

    filename = db.Column(db.String(300))
    filepath = db.Column(db.String(500))

    transcript_text = db.Column(db.Text)
    summary_text = db.Column(db.Text)
    transcript_filename = db.Column(db.String(300))
    transcript_filepath = db.Column(db.String(500))

    active = db.Column(db.Boolean, default=True)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    updated_at = db.Column(db.DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class Announcement(db.Model):
    id = db.Column(db.Integer, primary_key=True)

    title = db.Column(db.String(300), nullable=False)
    category = db.Column(db.String(100))
    announcement_date = db.Column(db.String(100))
    body = db.Column(db.Text, nullable=False)

    active = db.Column(db.Boolean, default=True)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)

class CemeterySlot(db.Model):
    id = db.Column(db.Integer, primary_key=True)

    section = db.Column(db.String(100), nullable=True)
    block = db.Column(db.String(50), nullable=True)
    lot_number = db.Column(db.String(50), nullable=False)
    slot_code = db.Column(db.String(120), nullable=False, unique=True, index=True)
    lot_type = db.Column(db.String(50), nullable=False, default="LAWN_LOT")
    status = db.Column(db.String(30), nullable=False, default="AVAILABLE")

    rights_holder_name = db.Column(db.String(200), nullable=True)
    rights_holder_address = db.Column(db.String(500), nullable=True)
    rights_holder_contact = db.Column(db.String(100), nullable=True)

    map_label = db.Column(db.String(120), nullable=True)
    notes = db.Column(db.String(1000), nullable=True)

    active = db.Column(db.Boolean, nullable=False, default=True)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    updated_at = db.Column(db.DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class CemeteryReservation(db.Model):
    id = db.Column(db.Integer, primary_key=True)

    ra_number = db.Column(db.String(100), nullable=True, unique=True, index=True)
    reservation_date = db.Column(db.String(30), nullable=True)

    buyer_name = db.Column(db.String(200), nullable=False)
    buyer_address = db.Column(db.String(500), nullable=True)
    buyer_contact = db.Column(db.String(100), nullable=True)
    civil_status = db.Column(db.String(50), nullable=True)
    spouse_name = db.Column(db.String(200), nullable=True)

    slot_id = db.Column(db.Integer, db.ForeignKey("cemetery_slot.id"), nullable=False, index=True)

    payment_plan = db.Column(db.String(30), nullable=False, default="CASH")
    total_price = db.Column(db.Integer, nullable=False, default=0)
    reservation_fee = db.Column(db.Integer, nullable=False, default=0)
    required_down_payment = db.Column(db.Integer, nullable=False, default=0)
    term_months = db.Column(db.Integer, nullable=True)
    monthly_amortization = db.Column(db.Integer, nullable=True)
    due_date = db.Column(db.String(30), nullable=True)

    status = db.Column(db.String(30), nullable=False, default="ACTIVE")
    contract_file = db.Column(db.String(500), nullable=True)
    notes = db.Column(db.String(1000), nullable=True)

    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    updated_at = db.Column(db.DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    slot = db.relationship("CemeterySlot", backref=db.backref("reservations", lazy=True))
    payments = db.relationship(
        "CemeteryPayment",
        backref="reservation",
        lazy=True,
        cascade="all, delete-orphan",
    )


class CemeteryPayment(db.Model):
    id = db.Column(db.Integer, primary_key=True)

    reservation_id = db.Column(
        db.Integer,
        db.ForeignKey("cemetery_reservation.id"),
        nullable=False,
        index=True,
    )
    amount = db.Column(db.Integer, nullable=False)
    payment_type = db.Column(db.String(50), nullable=False, default="INSTALLMENT")
    payment_method = db.Column(db.String(50), nullable=False, default="CASH")
    receipt_number = db.Column(db.String(100), nullable=True, index=True)
    payment_date = db.Column(db.String(30), nullable=True)
    notes = db.Column(db.String(500), nullable=True)
    recorded_by = db.Column(db.String(200), nullable=True)

    created_at = db.Column(db.DateTime, default=datetime.utcnow)


class BurialRecord(db.Model):
    id = db.Column(db.Integer, primary_key=True)

    slot_id = db.Column(db.Integer, db.ForeignKey("cemetery_slot.id"), nullable=False, index=True)
    deceased_name = db.Column(db.String(200), nullable=False, index=True)
    burial_date = db.Column(db.String(30), nullable=True)

    death_certificate_number = db.Column(db.String(100), nullable=True)
    death_certificate_file = db.Column(db.String(500), nullable=True)
    burial_permit_file = db.Column(db.String(500), nullable=True)
    authorization_file = db.Column(db.String(500), nullable=True)

    deceased_details = db.Column(db.Text, nullable=True)
    notes = db.Column(db.String(1000), nullable=True)
    status = db.Column(db.String(30), nullable=False, default="ACTIVE")

    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    updated_at = db.Column(db.DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    slot = db.relationship("CemeterySlot", backref=db.backref("burials", lazy=True))


class CertificateIdentity(db.Model):
    request_id = db.Column(db.Integer, db.ForeignKey("certificate_request.id"), primary_key=True)
    fields = db.Column(db.JSON, nullable=False)
    proof = db.Column(db.LargeBinary)
    proof_type = db.Column(db.Text)
    verified_email = db.Column(db.Text, nullable=False)
    verified_at = db.Column(db.DateTime(timezone=True), server_default=db.func.now(), nullable=False)


class CertificateRelease(db.Model):
    """Who physically received the signed, dry-sealed certificate.

    Created only by the Staff release action; never edited (append-only
    trigger in deploy/migrations/20261130_certificate_release.sql).
    """
    request_id = db.Column(db.Integer, db.ForeignKey("certificate_request.id"), primary_key=True)
    released_to_name = db.Column(db.Text, nullable=False)
    released_to_relationship = db.Column(db.Text, nullable=False)
    id_checked = db.Column(db.Boolean, nullable=False)
    notes = db.Column(db.Text)
    released_by = db.Column(db.Text, nullable=False)
    released_at = db.Column(db.DateTime(timezone=True), server_default=db.func.now(), nullable=False)


class CertificateIdClaim(db.Model):
    """ID the requester said they will present at pickup. Only the type, the last 4
    characters and an HMAC of the full number are kept (append-only trigger in
    deploy/migrations/20261223_recipient_verification.sql)."""
    request_id = db.Column(db.Integer, db.ForeignKey("certificate_request.id"), primary_key=True)
    id_type = db.Column(db.Text, nullable=False)
    id_last4 = db.Column(db.Text, nullable=False)
    id_hash = db.Column(db.Text, nullable=False)
    created_at = db.Column(db.DateTime(timezone=True), server_default=db.func.now(), nullable=False)


class CertificateIdDocument(db.Model):
    """Government ID photo uploaded with a request, the details read from it and
    the Staff review. Never deleted; the photo is removed 7 days after the
    request is released or rejected (deploy/migrations/20261225_id_documents.sql)."""
    id = db.Column(db.BigInteger().with_variant(db.Integer, "sqlite"), primary_key=True)
    request_id = db.Column(db.Integer, db.ForeignKey("certificate_request.id"), nullable=False)
    id_type = db.Column(db.Text, nullable=False)
    id_last4 = db.Column(db.Text, nullable=False)
    id_hash = db.Column(db.Text, nullable=False)
    name_on_id = db.Column(db.Text, nullable=False)
    id_expiry = db.Column(db.Date)
    photo_path = db.Column(db.Text)
    uploaded_by = db.Column(db.Text, nullable=False)
    uploaded_at = db.Column(db.DateTime(timezone=True), server_default=db.func.now(), nullable=False)
    review_status = db.Column(db.Text, nullable=False, default="Pending")
    review_reason = db.Column(db.Text)
    reviewed_by = db.Column(db.Text)
    reviewed_at = db.Column(db.DateTime(timezone=True))
    photo_deleted_at = db.Column(db.DateTime(timezone=True))


class CertificateIdPhotoView(db.Model):
    """Every time Staff reveal an ID photo (append-only)."""
    id = db.Column(db.BigInteger().with_variant(db.Integer, "sqlite"), primary_key=True)
    document_id = db.Column(db.BigInteger().with_variant(db.Integer, "sqlite"),
                            db.ForeignKey("certificate_id_document.id"), nullable=False)
    viewed_by = db.Column(db.Text, nullable=False)
    purpose = db.Column(db.Text, nullable=False)
    viewed_at = db.Column(db.DateTime(timezone=True), server_default=db.func.now(), nullable=False)


class CertificateReleaseVerification(db.Model):
    """One Staff ID check at the counter, passed or failed. Never edited."""
    id = db.Column(db.BigInteger().with_variant(db.Integer, "sqlite"), primary_key=True)
    request_id = db.Column(db.Integer, db.ForeignKey("certificate_request.id"), nullable=False)
    recipient_role = db.Column(db.Text, nullable=False)
    name_on_id = db.Column(db.Text, nullable=False)
    id_type = db.Column(db.Text, nullable=False)
    id_last4 = db.Column(db.Text, nullable=False)
    id_expiry = db.Column(db.Date)
    philsys_result = db.Column(db.Text)
    passed = db.Column(db.Boolean, nullable=False)
    checks = db.Column(db.JSON, nullable=False)
    verified_by = db.Column(db.Text, nullable=False)
    verified_at = db.Column(db.DateTime(timezone=True), server_default=db.func.now(), nullable=False)


class CertificateFraudReport(db.Model):
    """Suspected fraud at pickup. An Open report blocks release until the Main
    Administrator resolves it; reports are never deleted."""
    id = db.Column(db.BigInteger().with_variant(db.Integer, "sqlite"), primary_key=True)
    request_id = db.Column(db.Integer, db.ForeignKey("certificate_request.id"), nullable=False)
    reason = db.Column(db.Text, nullable=False)
    details = db.Column(db.Text, nullable=False)
    reported_by = db.Column(db.Text, nullable=False)
    reported_at = db.Column(db.DateTime(timezone=True), server_default=db.func.now(), nullable=False)
    status = db.Column(db.Text, nullable=False, default="Open")
    resolution = db.Column(db.Text)
    resolved_by = db.Column(db.Text)
    resolved_at = db.Column(db.DateTime(timezone=True))


class CertificateStatusHistory(db.Model):
    id = db.Column(db.BigInteger, primary_key=True)
    request_id = db.Column(db.Integer, db.ForeignKey("certificate_request.id"), nullable=False)
    status = db.Column(db.Text, nullable=False)
    changed_at = db.Column(db.DateTime(timezone=True), server_default=db.func.now(), nullable=False)
    actor = db.Column(db.Text)
