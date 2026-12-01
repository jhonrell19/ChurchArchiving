-- Security test (Dec 2026), Supabase advisor "Function Search Path Mutable".
-- Pins the search_path of the three trigger functions so a role that can
-- create objects in another schema cannot shadow what they call.
-- Their bodies already use fully qualified names; behaviour is unchanged.
-- Safe to run more than once. Skips any function that does not exist yet.
DO $$
DECLARE fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'parish_private.prevent_cash_receipt_mutation()',
    'parish_private.log_certificate_status()',
    'parish_private.prevent_certificate_release_mutation()'
  ] LOOP
    IF to_regprocedure(fn) IS NOT NULL THEN
      EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog, pg_temp', fn);
    END IF;
  END LOOP;
END $$;
