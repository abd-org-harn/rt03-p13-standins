-- PRODUCTION ONLY. Guards that make a test-only role useless and visible in production.
-- Deliberately names no staging role: it checks an allow-list instead, so it also catches
-- any other role nobody planned for.

-- 1. No test workspace can exist in production (so even a leaked test reader would see nothing).
SET ROLE ng_owner;
ALTER TABLE ng.workspaces ADD CONSTRAINT production_has_no_test_workspaces CHECK (NOT is_test);
RESET ROLE;

-- 2. Login-role allow-list and policy allow-list: the deploy fails if anything else exists.
--    (On AWS RDS the list also holds the provider's own roles, e.g. rdsadmin.)
DO $$
DECLARE
  extra_roles    text;
  extra_policies text;
BEGIN
  SELECT string_agg(rolname, ', ' ORDER BY rolname) INTO extra_roles
    FROM pg_roles
   WHERE rolcanlogin AND rolname NOT IN ('postgres', 'engine_app');
  SELECT string_agg(policyname || ' -> ' || array_to_string(roles, ','), '; ') INTO extra_policies
    FROM pg_policies
   WHERE schemaname = 'ng' AND NOT roles <@ ARRAY['ng_app']::name[];
  IF extra_roles IS NOT NULL OR extra_policies IS NOT NULL THEN
    RAISE EXCEPTION 'production allow-list violated: roles [%] policies [%]',
      coalesce(extra_roles, ''), coalesce(extra_policies, '');
  END IF;
END
$$;
