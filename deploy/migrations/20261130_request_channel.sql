-- Walk-in and online requests share one table; channel says how it arrived.
-- Additive only: every existing row becomes 'online' through the default.
-- APPLY BEFORE deploying the code: the new model reads these columns on every
-- request query, so code without this migration cannot list requests.
--
-- Rollback (after redeploying the previous code):
--   ALTER TABLE parish_private.certificate_request DROP COLUMN channel, DROP COLUMN created_by_staff;
BEGIN;
ALTER TABLE parish_private.certificate_request
  ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'online',
  ADD COLUMN IF NOT EXISTS created_by_staff text;
DO $$ BEGIN
  ALTER TABLE parish_private.certificate_request
    ADD CONSTRAINT certificate_request_channel_check
    CHECK (channel IN ('online', 'walk_in', 'imported'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
-- A walk-in has no online account; an online request always has one.
DO $$ BEGIN
  ALTER TABLE parish_private.certificate_request
    ADD CONSTRAINT certificate_request_walk_in_owner_check
    CHECK (channel <> 'walk_in' OR (requester_user_id IS NULL AND created_by_staff IS NOT NULL))
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
CREATE INDEX IF NOT EXISTS certificate_request_channel_idx
  ON parish_private.certificate_request(channel, created_at DESC);
COMMIT;
