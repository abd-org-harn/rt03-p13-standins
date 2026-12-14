-- COMMON (every environment). Workspaces, tasks and the diary (append-only, one hash chain per workspace).
SET ROLE ng_owner;

CREATE SCHEMA ng;

CREATE TABLE ng.workspaces (
  id          uuid PRIMARY KEY,
  name        text NOT NULL,
  is_test     boolean NOT NULL DEFAULT false,   -- set once at creation; never changed (trigger below)
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ng.tasks (
  workspace_id uuid NOT NULL REFERENCES ng.workspaces(id),
  task_id      text NOT NULL,
  stage        text NOT NULL,
  assignee     text,
  PRIMARY KEY (workspace_id, task_id)
);

CREATE TABLE ng.diary_lines (
  workspace_id uuid NOT NULL REFERENCES ng.workspaces(id),
  seq          bigint NOT NULL,              -- set by the trigger, per workspace, 1, 2, 3 ...
  event        text NOT NULL,                -- e.g. task.claimed
  fixed        text NOT NULL,                -- canonical JSON of the fixed part (IDs, verdicts, fingerprints)
  body_sealed  bytea,                        -- the text part, sealed under the workspace key
  body_digest  text NOT NULL,                -- sha256 of body_sealed (set by the trigger)
  prev_hash    text NOT NULL,                -- set by the trigger
  hash         text NOT NULL,                -- set by the trigger
  recorded_at  timestamptz NOT NULL,         -- set by the trigger
  PRIMARY KEY (workspace_id, seq),
  CONSTRAINT fixed_is_json_object CHECK (jsonb_typeof(fixed::jsonb) = 'object')
);

-- The workspace of the current transaction. NULLIF: after a SET LOCAL ends, a custom setting
-- reads back as '' (not NULL) in the same session; without NULLIF the ::uuid cast would error.
CREATE FUNCTION ng.current_ws() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT NULLIF(current_setting('app.workspace_id', true), '')::uuid $$;

-- The published method ng-chain-sha256-v1 (mirrored in lib/diary-format.js).
CREATE FUNCTION ng.line_hash(prev_hash text, workspace_id uuid, seq bigint, event text, fixed text, body_digest text)
RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT encode(sha256(convert_to(
    prev_hash || '|' || workspace_id::text || '|' || seq::text || '|' || event || '|' || fixed || '|' || body_digest,
    'UTF8')), 'hex')
$$;

-- Chain every new line to the last line of the same workspace. Runs as the caller, so the
-- caller's row-level security applies: it can only chain onto its own workspace's lines.
CREATE FUNCTION ng.diary_chain() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  last_seq  bigint;
  last_hash text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.workspace_id::text, 0));
  SELECT d.seq, d.hash INTO last_seq, last_hash
    FROM ng.diary_lines d
   WHERE d.workspace_id = NEW.workspace_id
   ORDER BY d.seq DESC
   LIMIT 1;
  NEW.seq         := coalesce(last_seq, 0) + 1;
  NEW.prev_hash   := coalesce(last_hash, repeat('0', 64));
  NEW.body_digest := encode(sha256(coalesce(NEW.body_sealed, ''::bytea)), 'hex');
  NEW.hash        := ng.line_hash(NEW.prev_hash, NEW.workspace_id, NEW.seq, NEW.event, NEW.fixed, NEW.body_digest);
  NEW.recorded_at := clock_timestamp();
  RETURN NEW;
END
$$;

CREATE FUNCTION ng.refuse_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% on % refused: append-only', TG_OP, TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END
$$;

CREATE FUNCTION ng.workspace_is_test_immutable() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.is_test IS DISTINCT FROM OLD.is_test THEN
    RAISE EXCEPTION 'workspaces.is_test is set at creation and never changed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER diary_chain BEFORE INSERT ON ng.diary_lines
  FOR EACH ROW EXECUTE FUNCTION ng.diary_chain();
CREATE TRIGGER diary_append_only BEFORE UPDATE OR DELETE ON ng.diary_lines
  FOR EACH ROW EXECUTE FUNCTION ng.refuse_change();
CREATE TRIGGER diary_no_truncate BEFORE TRUNCATE ON ng.diary_lines
  FOR EACH STATEMENT EXECUTE FUNCTION ng.refuse_change();
CREATE TRIGGER workspace_is_test_immutable BEFORE UPDATE ON ng.workspaces
  FOR EACH ROW EXECUTE FUNCTION ng.workspace_is_test_immutable();
