-- Physical release record: who received the signed, dry-sealed certificate.
-- Additive only. Apply in Supabase BEFORE deploying the code that uses it;
-- until then, Staff see a clear "release record table missing" message and
-- cannot mark requests Released. No existing row is read or changed.
--
-- Rollback (only if no releases were recorded after deployment):
--   DROP TABLE parish_private.certificate_release;
BEGIN;
CREATE TABLE IF NOT EXISTS parish_private.certificate_release (
    request_id integer PRIMARY KEY REFERENCES parish_private.certificate_request(id),
    released_to_name text NOT NULL CHECK (length(trim(released_to_name)) BETWEEN 2 AND 150),
    released_to_relationship text NOT NULL CHECK (released_to_relationship IN
        ('Requester', 'Authorized representative', 'Parent or guardian')),
    id_checked boolean NOT NULL CHECK (id_checked),
    notes text CHECK (notes IS NULL OR length(notes) <= 500),
    released_by text NOT NULL,
    released_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE parish_private.certificate_release ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON parish_private.certificate_release FROM PUBLIC;
-- A release is a historical fact: no edits or deletes through the application.
CREATE OR REPLACE FUNCTION parish_private.prevent_certificate_release_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'certificate_release rows are append-only';
END $$;
DROP TRIGGER IF EXISTS certificate_release_append_only ON parish_private.certificate_release;
CREATE TRIGGER certificate_release_append_only
  BEFORE UPDATE OR DELETE ON parish_private.certificate_release
  FOR EACH ROW EXECUTE FUNCTION parish_private.prevent_certificate_release_mutation();
COMMIT;
