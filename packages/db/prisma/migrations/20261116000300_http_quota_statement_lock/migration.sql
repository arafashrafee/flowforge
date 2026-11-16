-- Forward-only correction: retain migration 002 and its row trigger for
-- immutable scopes and tenant locks. The fleet lock must precede tuple locks.
BEGIN;
CREATE FUNCTION "lock_http_quota_policy_statement"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(746031, 0);
  RETURN NULL;
END;
$$;
CREATE TRIGGER "HttpQuotaPolicy_fleet_lock_statement"
  BEFORE INSERT OR UPDATE OR DELETE ON "HttpQuotaPolicy"
  FOR EACH STATEMENT EXECUTE FUNCTION "lock_http_quota_policy_statement"();
COMMIT;
