-- Recipient verification at certificate pickup (panel revision, 23 Dec 2026).
-- Additive only: three new tables, nothing existing is read or changed.
--   certificate_id_claim               ID the requester said they will present (type, last 4, keyed hash)
--   certificate_release_verification   every Staff ID check at the counter, passed or failed (append-only)
--   certificate_fraud_report           suspected fraud reports; an Open report blocks release
-- Full ID numbers are never stored, only the last 4 characters and an HMAC.
--
-- Rollback (only if no rows were recorded after deployment):
--   DROP TABLE parish_private.certificate_fraud_report;
--   DROP TABLE parish_private.certificate_release_verification;
--   DROP TABLE parish_private.certificate_id_claim;
BEGIN;
CREATE TABLE IF NOT EXISTS parish_private.certificate_id_claim (
    request_id integer PRIMARY KEY REFERENCES parish_private.certificate_request(id),
    id_type text NOT NULL CHECK (length(id_type) BETWEEN 2 AND 60),
    id_last4 text NOT NULL CHECK (id_last4 ~ '^[A-Z0-9]{1,4}$'),
    id_hash text NOT NULL CHECK (id_hash ~ '^[0-9a-f]{64}$'),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS parish_private.certificate_release_verification (
    id bigserial PRIMARY KEY,
    request_id integer NOT NULL REFERENCES parish_private.certificate_request(id),
    recipient_role text NOT NULL CHECK (recipient_role IN
        ('Requester', 'Authorized representative', 'Parent or guardian')),
    name_on_id text NOT NULL CHECK (length(trim(name_on_id)) BETWEEN 2 AND 150),
    id_type text NOT NULL CHECK (length(id_type) BETWEEN 2 AND 60),
    id_last4 text NOT NULL CHECK (id_last4 ~ '^[A-Z0-9]{1,4}$'),
    id_expiry date,
    philsys_result text,
    passed boolean NOT NULL,
    checks jsonb NOT NULL,
    verified_by text NOT NULL,
    verified_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS certificate_release_verification_request
    ON parish_private.certificate_release_verification (request_id, verified_at DESC);

CREATE TABLE IF NOT EXISTS parish_private.certificate_fraud_report (
    id bigserial PRIMARY KEY,
    request_id integer NOT NULL REFERENCES parish_private.certificate_request(id),
    reason text NOT NULL CHECK (length(reason) BETWEEN 3 AND 80),
    details text NOT NULL CHECK (length(trim(details)) BETWEEN 10 AND 1000),
    reported_by text NOT NULL,
    reported_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Resolved')),
    resolution text CHECK (resolution IS NULL OR length(resolution) <= 1000),
    resolved_by text,
    resolved_at timestamptz
);
CREATE INDEX IF NOT EXISTS certificate_fraud_report_open
    ON parish_private.certificate_fraud_report (request_id) WHERE status = 'Open';

ALTER TABLE parish_private.certificate_id_claim ENABLE ROW LEVEL SECURITY;
ALTER TABLE parish_private.certificate_release_verification ENABLE ROW LEVEL SECURITY;
ALTER TABLE parish_private.certificate_fraud_report ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON parish_private.certificate_id_claim FROM PUBLIC;
REVOKE ALL ON parish_private.certificate_release_verification FROM PUBLIC;
REVOKE ALL ON parish_private.certificate_fraud_report FROM PUBLIC;

-- Verification records and ID claims are evidence: never edited or deleted.
CREATE OR REPLACE FUNCTION parish_private.prevent_verification_evidence_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION '% rows are append-only', TG_TABLE_NAME;
END $$;
DROP TRIGGER IF EXISTS certificate_release_verification_append_only ON parish_private.certificate_release_verification;
CREATE TRIGGER certificate_release_verification_append_only
  BEFORE UPDATE OR DELETE ON parish_private.certificate_release_verification
  FOR EACH ROW EXECUTE FUNCTION parish_private.prevent_verification_evidence_mutation();
DROP TRIGGER IF EXISTS certificate_id_claim_append_only ON parish_private.certificate_id_claim;
CREATE TRIGGER certificate_id_claim_append_only
  BEFORE UPDATE OR DELETE ON parish_private.certificate_id_claim
  FOR EACH ROW EXECUTE FUNCTION parish_private.prevent_verification_evidence_mutation();

-- A fraud report is never deleted; only an Open report may be resolved, once,
-- and its original reason, details, reporter and time cannot change.
CREATE OR REPLACE FUNCTION parish_private.guard_fraud_report()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'certificate_fraud_report rows cannot be deleted';
  END IF;
  IF OLD.status <> 'Open' OR NEW.status <> 'Resolved'
     OR NEW.request_id <> OLD.request_id OR NEW.reason <> OLD.reason OR NEW.details <> OLD.details
     OR NEW.reported_by <> OLD.reported_by OR NEW.reported_at <> OLD.reported_at
     OR NEW.resolved_by IS NULL OR NEW.resolution IS NULL THEN
    RAISE EXCEPTION 'certificate_fraud_report: only an Open report can be resolved, with a resolution';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS certificate_fraud_report_guard ON parish_private.certificate_fraud_report;
CREATE TRIGGER certificate_fraud_report_guard
  BEFORE UPDATE OR DELETE ON parish_private.certificate_fraud_report
  FOR EACH ROW EXECUTE FUNCTION parish_private.guard_fraud_report();
COMMIT;
