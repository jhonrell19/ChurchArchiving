-- Staff-verified QR Ph payments (real money via the parish's own QR Ph code).
-- New tables only; nothing existing is changed. Safe to run twice.
-- Apply BEFORE deploying the code that uses them (the code hides the feature
-- until these tables exist).
--
-- Rollback (after redeploying the previous code):
--   DROP TABLE parish_private.qrph_payment_claim; DROP TABLE parish_private.payment_qr_code;
BEGIN;

-- The parish QR Ph image shown to parishioners (one row).
CREATE TABLE IF NOT EXISTS parish_private.payment_qr_code (
  id          smallint PRIMARY KEY CHECK (id = 1),
  mime        text NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
  image       bytea NOT NULL CHECK (octet_length(image) BETWEEN 100 AND 2097152),
  sha256      text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  updated_by  integer NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- A parishioner's "I paid, here is the reference" report, and Staff's decision.
CREATE TABLE IF NOT EXISTS parish_private.qrph_payment_claim (
  id               bigserial PRIMARY KEY,
  request_id       integer NOT NULL REFERENCES parish_private.certificate_request(id),
  reference_number text NOT NULL CHECK (reference_number ~ '^[A-Z0-9]{6,40}$'),
  amount_cents     bigint NOT NULL CHECK (amount_cents > 0),
  submitted_by     integer NOT NULL,
  submitted_at     timestamptz NOT NULL DEFAULT now(),
  status           text NOT NULL DEFAULT 'submitted'
                   CHECK (status IN ('submitted', 'confirmed', 'rejected', 'reversed')),
  reviewed_by      integer,
  reviewed_role    text CHECK (reviewed_role IN ('STAFF', 'BURIAL_ADMIN')),
  reviewed_at      timestamptz,
  review_note      text CHECK (review_note IS NULL OR char_length(review_note) BETWEEN 5 AND 500),
  reversed_by      integer,
  reversed_at      timestamptz,
  reversal_note    text CHECK (reversal_note IS NULL OR char_length(reversal_note) BETWEEN 5 AND 500),
  CHECK (status = 'submitted' OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND review_note IS NOT NULL)),
  CHECK (status <> 'reversed' OR (reversed_by IS NOT NULL AND reversed_at IS NOT NULL AND reversal_note IS NOT NULL))
);
-- One report waiting for review per request.
CREATE UNIQUE INDEX IF NOT EXISTS qrph_claim_one_open
  ON parish_private.qrph_payment_claim (request_id) WHERE status = 'submitted';
-- A bank/e-wallet reference can pay for only one request, ever.
CREATE UNIQUE INDEX IF NOT EXISTS qrph_claim_reference_used
  ON parish_private.qrph_payment_claim (reference_number) WHERE status IN ('confirmed', 'reversed');
CREATE INDEX IF NOT EXISTS qrph_claim_by_request
  ON parish_private.qrph_payment_claim (request_id, submitted_at DESC);

-- Reports are never deleted and only move forward:
-- submitted -> confirmed | rejected, confirmed -> reversed. Core fields never change.
CREATE OR REPLACE FUNCTION parish_private.guard_qrph_claim()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'QR Ph payment reports are permanent';
  END IF;
  IF NEW.request_id <> OLD.request_id OR NEW.reference_number <> OLD.reference_number
     OR NEW.amount_cents <> OLD.amount_cents OR NEW.submitted_by <> OLD.submitted_by
     OR NEW.submitted_at <> OLD.submitted_at THEN
    RAISE EXCEPTION 'QR Ph payment report details cannot be changed';
  END IF;
  IF NOT ((OLD.status = 'submitted' AND NEW.status IN ('confirmed', 'rejected'))
          OR (OLD.status = 'confirmed' AND NEW.status = 'reversed'
              AND NEW.reviewed_by = OLD.reviewed_by AND NEW.reviewed_at = OLD.reviewed_at
              AND NEW.review_note = OLD.review_note)) THEN
    RAISE EXCEPTION 'Invalid QR Ph payment report change: % -> %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS qrph_claim_guard ON parish_private.qrph_payment_claim;
CREATE TRIGGER qrph_claim_guard
BEFORE UPDATE OR DELETE ON parish_private.qrph_payment_claim
FOR EACH ROW EXECUTE FUNCTION parish_private.guard_qrph_claim();

ALTER TABLE parish_private.payment_qr_code ENABLE ROW LEVEL SECURITY;
ALTER TABLE parish_private.qrph_payment_claim ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON parish_private.payment_qr_code FROM PUBLIC;
REVOKE ALL ON parish_private.qrph_payment_claim FROM PUBLIC;
DO $$ BEGIN
  REVOKE ALL ON parish_private.payment_qr_code, parish_private.qrph_payment_claim FROM anon, authenticated;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;
COMMIT;
