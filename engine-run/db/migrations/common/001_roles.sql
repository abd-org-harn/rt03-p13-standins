-- COMMON (every environment). Runs as the database administrator.
-- No passwords in migration files: the deploy step sets them from the environment's own
-- secret store (locally: throwaway values from environment variables, set per run).

-- Owns the schema and tables. Has no policy, so with FORCE ROW LEVEL SECURITY it sees no rows.
CREATE ROLE ng_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;

-- The engine's privileges (group role) and the engine's login.
CREATE ROLE ng_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE engine_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;
GRANT ng_app TO engine_app;

-- Nobody connects or creates by default.
REVOKE ALL ON DATABASE nodegate FROM PUBLIC;
GRANT CONNECT ON DATABASE nodegate TO ng_app;
GRANT CREATE ON DATABASE nodegate TO ng_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
