-- STAGING ONLY. Never in common/ or production/ (db/check-migrations.mjs refuses that).
-- Option A: a test-only read role for the journey runner (S8 rows 1-2, NG-DEC-140).
--
-- What it can do: read the FIXED columns of diary lines of TEST workspaces, one workspace per
-- transaction (SET LOCAL app.workspace_id), the same per-transaction rule as the engine.
-- What it cannot do: read a non-test workspace (even if it sets the setting itself), read the
-- sealed text, read tasks, write anything, change RLS, become another role.
-- No password here: set at deploy time from the staging account's secret store.

CREATE ROLE journey_reader LOGIN
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS
  CONNECTION LIMIT 4;
-- Convenience only, NOT a wall (a session can switch it off); the grants below are the wall.
ALTER ROLE journey_reader SET default_transaction_read_only = on;

GRANT CONNECT ON DATABASE nodegate TO journey_reader;

SET ROLE ng_owner;
GRANT USAGE ON SCHEMA ng TO journey_reader;
-- Column-level grants: no workspace name, no sealed text.
GRANT SELECT (id, is_test) ON ng.workspaces TO journey_reader;
GRANT SELECT (workspace_id, seq, event, fixed, body_digest, prev_hash, hash, recorded_at)
  ON ng.diary_lines TO journey_reader;

CREATE POLICY journey_reader_test_workspaces ON ng.workspaces
  FOR SELECT TO journey_reader
  USING (is_test);

CREATE POLICY journey_reader_test_diary ON ng.diary_lines
  FOR SELECT TO journey_reader
  USING (
    workspace_id = ng.current_ws()
    AND EXISTS (SELECT 1 FROM ng.workspaces w WHERE w.id = diary_lines.workspace_id AND w.is_test)
  );
