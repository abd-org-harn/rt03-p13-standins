-- P1-ENGINE ADDITION (not a T6 file). Applied after T6's unchanged common/001-004 and staging/100.
-- Agent profiles for the `check` lookup (J25 step 1: "the engine reads the agent profile (level per area)").
-- Same wall as T6's tables: RLS enabled and forced, workspace set per transaction (ng.current_ws()).
-- entity: the agent's Cedar entity (T5 entities.json format: uid, attrs, parents = workspace + area levels).
SET ROLE ng_owner;

CREATE TABLE ng.agent_profiles (
  workspace_id uuid   NOT NULL REFERENCES ng.workspaces(id),
  agent_id     text   NOT NULL,
  person       text   NOT NULL,
  status       text   NOT NULL CHECK (status IN ('active', 'suspended')),
  version      bigint NOT NULL DEFAULT 1,
  entity       jsonb  NOT NULL,
  PRIMARY KEY (workspace_id, agent_id)
);

ALTER TABLE ng.agent_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE ng.agent_profiles FORCE  ROW LEVEL SECURITY;

CREATE POLICY app_own_agent_profiles ON ng.agent_profiles
  FOR SELECT TO ng_app
  USING (workspace_id = ng.current_ws());

GRANT SELECT ON ng.agent_profiles TO ng_app;
