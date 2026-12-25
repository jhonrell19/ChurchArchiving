-- Uploaded government ID for certificate requests (combined ID check, 25 Dec 2026).
-- Additive only. The parishioner uploads an ID photo; the system reads its details;
-- Staff review it (blurred, every reveal logged); the photo is deleted 7 days after
-- the request is released or rejected. Type, last 4, name and review stay as evidence.
--
-- Rollback (only if no rows were recorded after deployment):
--   DROP TABLE parish_private.certificate_id_photo_view;
--   DROP TABLE parish_private.certificate_id_document;
BEGIN;
CREATE TABLE IF NOT EXISTS parish_private.certificate_id_document (
    id bigserial PRIMARY KEY,
    request_id integer NOT NULL REFERENCES parish_private.certificate_request(id),
    id_type text NOT NULL CHECK (length(id_type) BETWEEN 2 AND 60),
    id_last4 text NOT NULL CHECK (id_last4 ~ '^[A-Z0-9]{1,4}$'),
    id_hash text NOT NULL CHECK (id_hash ~ '^[0-9a-f]{64}$'),
    name_on_id text NOT NULL CHECK (length(trim(name_on_id)) BETWEEN 2 AND 150),
    id_expiry date,
    photo_path text,
    uploaded_by text NOT NULL,
    uploaded_at timestamptz NOT NULL DEFAULT now(),
    review_status text NOT NULL DEFAULT 'Pending' CHECK (review_status IN ('Pending', 'Accepted', 'Rejected')),
    review_reason text CHECK (review_reason IS NULL OR length(review_reason) <= 500),
    reviewed_by text,
    reviewed_at timestamptz,
    photo_deleted_at timestamptz
);
CREATE INDEX IF NOT EXISTS certificate_id_document_request
    ON parish_private.certificate_id_document (request_id, uploaded_at DESC);

CREATE TABLE IF NOT EXISTS parish_private.certificate_id_photo_view (
    id bigserial PRIMARY KEY,
    document_id bigint NOT NULL REFERENCES parish_private.certificate_id_document(id),
    viewed_by text NOT NULL,
    purpose text NOT NULL CHECK (purpose IN ('review', 'pickup')),
    viewed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE parish_private.certificate_id_document ENABLE ROW LEVEL SECURITY;
ALTER TABLE parish_private.certificate_id_photo_view ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON parish_private.certificate_id_document FROM PUBLIC;
REVOKE ALL ON parish_private.certificate_id_photo_view FROM PUBLIC;

-- An ID document is never deleted. Allowed changes: one review (Pending ->
-- Accepted/Rejected, with reviewer and time), and removing the photo (photo_path
-- -> NULL with photo_deleted_at). Everything else is fixed.
CREATE OR REPLACE FUNCTION parish_private.guard_id_document()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'certificate_id_document rows cannot be deleted';
  END IF;
  IF NEW.request_id <> OLD.request_id OR NEW.id_type <> OLD.id_type OR NEW.id_last4 <> OLD.id_last4
     OR NEW.id_hash <> OLD.id_hash OR NEW.name_on_id <> OLD.name_on_id
     OR NEW.id_expiry IS DISTINCT FROM OLD.id_expiry OR NEW.uploaded_by <> OLD.uploaded_by
     OR NEW.uploaded_at <> OLD.uploaded_at THEN
    RAISE EXCEPTION 'certificate_id_document: uploaded details cannot change';
  END IF;
  IF NEW.review_status IS DISTINCT FROM OLD.review_status THEN
    IF OLD.review_status <> 'Pending' OR NEW.reviewed_by IS NULL OR NEW.reviewed_at IS NULL
       OR (NEW.review_status = 'Rejected' AND NEW.review_reason IS NULL) THEN
      RAISE EXCEPTION 'certificate_id_document: only a Pending ID can be reviewed, once';
    END IF;
  ELSIF NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at
        OR NEW.review_reason IS DISTINCT FROM OLD.review_reason THEN
    RAISE EXCEPTION 'certificate_id_document: the review cannot be changed';
  END IF;
  IF NEW.photo_path IS DISTINCT FROM OLD.photo_path
     AND (NEW.photo_path IS NOT NULL OR NEW.photo_deleted_at IS NULL) THEN
    RAISE EXCEPTION 'certificate_id_document: the photo can only be removed';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS certificate_id_document_guard ON parish_private.certificate_id_document;
CREATE TRIGGER certificate_id_document_guard
  BEFORE UPDATE OR DELETE ON parish_private.certificate_id_document
  FOR EACH ROW EXECUTE FUNCTION parish_private.guard_id_document();

DROP TRIGGER IF EXISTS certificate_id_photo_view_append_only ON parish_private.certificate_id_photo_view;
CREATE TRIGGER certificate_id_photo_view_append_only
  BEFORE UPDATE OR DELETE ON parish_private.certificate_id_photo_view
  FOR EACH ROW EXECUTE FUNCTION parish_private.prevent_verification_evidence_mutation();
COMMIT;
