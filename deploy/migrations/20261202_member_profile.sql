-- Evaluator revision "Revise registration: need more details".
-- New table only; no existing column or row is changed. Safe to run twice.
-- Apply BEFORE deploying the code that asks for these details.
-- Existing parishioners are asked to fill these in on their next sign-in.
--
-- Rollback (after redeploying the previous code):
--   DROP TABLE parish_auth."MemberProfile";
BEGIN;
CREATE TABLE IF NOT EXISTS parish_auth."MemberProfile" (
  "userId"       integer PRIMARY KEY REFERENCES parish_auth."User"(id) ON DELETE CASCADE,
  "birthDate"    date NOT NULL,
  sex            text NOT NULL,
  "civilStatus"  text NOT NULL,
  "addressLine"  text NOT NULL,
  barangay       text NOT NULL,
  municipality   text NOT NULL,
  province       text NOT NULL,
  "createdAt"    timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"    timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
DO $$ BEGIN
  ALTER TABLE parish_auth."MemberProfile" ADD CONSTRAINT member_profile_values_check CHECK (
    sex IN ('Male', 'Female')
    AND "civilStatus" IN ('Single', 'Married', 'Widowed', 'Separated', 'Annulled')
    AND "birthDate" >= DATE '1900-01-01'
    AND char_length("addressLine") BETWEEN 3 AND 120
    AND char_length(barangay) BETWEEN 2 AND 80
    AND char_length(municipality) BETWEEN 2 AND 80
    AND char_length(province) BETWEEN 2 AND 80
  );
EXCEPTION WHEN duplicate_object OR undefined_column THEN NULL;
END $$;
-- Same protection as the other private tables: no access through the public API roles.
ALTER TABLE parish_auth."MemberProfile" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON parish_auth."MemberProfile" FROM anon, authenticated;
COMMIT;
