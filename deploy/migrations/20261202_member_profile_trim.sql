-- Panel follow-up: registration keeps birth date and sex only; address and
-- civil status are no longer collected. Run AFTER 20261202_member_profile.sql
-- and BEFORE deploying the code that stops sending those fields.
-- The table was empty when this was written (2 Dec 2026); any values in the
-- removed columns are discarded. Safe to run twice.
BEGIN;
ALTER TABLE parish_auth."MemberProfile" DROP CONSTRAINT IF EXISTS member_profile_values_check;
ALTER TABLE parish_auth."MemberProfile"
  DROP COLUMN IF EXISTS "civilStatus",
  DROP COLUMN IF EXISTS "addressLine",
  DROP COLUMN IF EXISTS barangay,
  DROP COLUMN IF EXISTS municipality,
  DROP COLUMN IF EXISTS province;
DO $$ BEGIN
  ALTER TABLE parish_auth."MemberProfile" ADD CONSTRAINT member_profile_birth_sex_check
    CHECK (sex IN ('Male', 'Female') AND "birthDate" >= DATE '1900-01-01');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
COMMIT;
