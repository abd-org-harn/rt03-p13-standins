-- COMMON (every environment). Walls between workspaces (NG-DEC-064, S7):
-- row-level security ENABLED and FORCED on every table; the workspace is set per transaction
-- with SET LOCAL app.workspace_id (or set_config(..., true)); the engine sees only that workspace.
SET ROLE ng_owner;

ALTER TABLE ng.workspaces  ENABLE ROW LEVEL SECURITY;
ALTER TABLE ng.workspaces  FORCE  ROW LEVEL SECURITY;
ALTER TABLE ng.tasks       ENABLE ROW LEVEL SECURITY;
ALTER TABLE ng.tasks       FORCE  ROW LEVEL SECURITY;
ALTER TABLE ng.diary_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE ng.diary_lines FORCE  ROW LEVEL SECURITY;

CREATE POLICY app_own_workspace ON ng.workspaces
  FOR SELECT TO ng_app
  USING (id = ng.current_ws());

CREATE POLICY app_own_tasks ON ng.tasks
  FOR ALL TO ng_app
  USING (workspace_id = ng.current_ws())
  WITH CHECK (workspace_id = ng.current_ws());

CREATE POLICY app_read_own_diary ON ng.diary_lines
  FOR SELECT TO ng_app
  USING (workspace_id = ng.current_ws());

CREATE POLICY app_append_own_diary ON ng.diary_lines
  FOR INSERT TO ng_app
  WITH CHECK (workspace_id = ng.current_ws());

GRANT USAGE ON SCHEMA ng TO ng_app;
GRANT SELECT ON ng.workspaces TO ng_app;
GRANT SELECT, INSERT, UPDATE ON ng.tasks TO ng_app;
GRANT SELECT, INSERT ON ng.diary_lines TO ng_app;     -- no UPDATE, no DELETE: append-only
