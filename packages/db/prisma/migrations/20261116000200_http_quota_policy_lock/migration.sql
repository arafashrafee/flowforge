-- Serialize operator edits with admission without granting runtime policy UPDATE.
CREATE FUNCTION "lock_http_quota_policy"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."id" IS DISTINCT FROM OLD."id" OR NEW."organizationId" IS DISTINCT FROM OLD."organizationId") THEN
    RAISE EXCEPTION 'Quota policy scope is immutable';
  END IF;
  PERFORM pg_advisory_xact_lock(746031, 0);
  IF TG_OP = 'DELETE' THEN
    IF OLD."id" <> 'fleet' THEN PERFORM pg_advisory_xact_lock(746032, hashtext(OLD."id")); END IF;
    RETURN OLD;
  END IF;
  IF NEW."id" <> 'fleet' THEN PERFORM pg_advisory_xact_lock(746032, hashtext(NEW."id")); END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "HttpQuotaPolicy_operator_lock" BEFORE INSERT OR UPDATE OR DELETE ON "HttpQuotaPolicy"
  FOR EACH ROW EXECUTE FUNCTION "lock_http_quota_policy"();
