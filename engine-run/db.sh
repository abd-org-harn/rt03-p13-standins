#!/usr/bin/env bash
# RT-03 P13 (stand-in, not AWS): P1's database setup (work/tests/p1-engine/db/up.sh + seed.sh + lib.sh), for two places.
#   db.sh docker   Actions runner: container rt03add-p13-pg from postgres:17 at P1's pinned digest (17.12), on network rt03add-p13-net
#   db.sh rootfs   Codespace (no Docker, no root): postgres:17.12-bookworm (Docker Hub official image) pulled with
#                  ocipull.mjs and run from its rootfs as the normal user, on 127.0.0.1:55473
# Same migrations (T6 common + staging + P1's 005, SHA-256 identical to P1's copies), same seed, same roles.
# The superuser password is random and forgotten; admin work uses the local socket. The engine_app password is random,
# written only to $WORK/engine_app.pw (mode 600) for the engine run, and never printed.
set -euo pipefail
MODE="$1"; D="$(cd "$(dirname "$0")" && pwd)"; WORK="${WORK:-$D/work}"; mkdir -p "$WORK"; chmod 700 "$WORK"
p13_random() { openssl rand -hex 24; }
case "$MODE" in
  docker)
    IMG="postgres:17@sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9"
    docker network create rt03add-p13-net >/dev/null
    POSTGRES_PASSWORD="$(p13_random)" docker run -d --name rt03add-p13-pg --network rt03add-p13-net -e POSTGRES_PASSWORD -e POSTGRES_DB=nodegate \
      --label rt03add=p13-standins "$IMG" >/dev/null
    psql_admin() { docker exec -i -e P13_PW rt03add-p13-pg psql -X -q -U postgres -d nodegate -v ON_ERROR_STOP=1 "$@"; }
    ready() { docker exec rt03add-p13-pg pg_isready -U postgres -d nodegate -h 127.0.0.1 >/dev/null 2>&1; }
    SEED_IN_SERVER=/tmp/p13-seed.json ;;
  rootfs)
    PGROOT="$WORK/pgimg"; PORT=55473; SOCK="$WORK/run"; DATA="$WORK/pgdata"
    if [ ! -x "$PGROOT/rootfs/usr/lib/postgresql/17/bin/postgres" ]; then
      echo "== pull postgres:17.12-bookworm (Docker Hub official image)"
      node "$D/ocipull.mjs" docker.io library/postgres sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7 "$PGROOT" | tee "$WORK/pg-pull.json"
    fi
    BIN="$PGROOT/rootfs/usr/lib/postgresql/17/bin"
    # The image's extra libraries (ICU, libxml2, LLVM, ...), but the Codespace's own glibc (both are Debian 12, glibc 2.36).
    rm -rf "$WORK/pglibs"; mkdir -p "$WORK/pglibs" "$SOCK"
    for f in "$PGROOT"/rootfs/usr/lib/x86_64-linux-gnu/*.so*; do
      case "$(basename "$f")" in ld-linux*|libc.so*|libm.so*|libpthread.so*|libdl.so*|librt.so*|libresolv.so*|libnss_*|libutil.so*|libanl.so*|libmvec.so*|libBrokenLocale*|libc_malloc_debug*|libthread_db*|libmemusage*|libpcprofile*) continue ;; esac
      ln -sf "$f" "$WORK/pglibs/"
    done
    export LD_LIBRARY_PATH="$WORK/pglibs"
    "$BIN/postgres" --version
    if [ ! -f "$DATA/PG_VERSION" ]; then
      ( umask 077; p13_random > "$WORK/su.pw" )
      "$BIN/initdb" -D "$DATA" -U postgres --pwfile="$WORK/su.pw" --auth-local=trust --auth-host=scram-sha-256 --locale=C.UTF-8 --encoding=UTF8 >"$WORK/initdb.log" 2>&1
      rm -f "$WORK/su.pw"
    fi
    "$BIN/pg_ctl" -D "$DATA" -l "$WORK/pg.log" -w -o "-c listen_addresses=127.0.0.1 -c port=$PORT -c unix_socket_directories=$SOCK" start >/dev/null
    "$BIN/psql" -X -q -h "$SOCK" -p "$PORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE nodegate" 2>/dev/null || true
    psql_admin() { "$BIN/psql" -X -q -h "$SOCK" -p "$PORT" -U postgres -d nodegate -v ON_ERROR_STOP=1 "$@"; }
    ready() { "$BIN/pg_isready" -h "$SOCK" -p "$PORT" -U postgres -d nodegate >/dev/null 2>&1; }
    SEED_IN_SERVER="$D/db/seed.json" ;;
  *) echo "usage: db.sh docker|rootfs" >&2; exit 2 ;;
esac
for i in $(seq 1 60); do if ready && psql_admin -At -c 'SELECT 1' >/dev/null 2>&1; then break; fi; sleep 1; done
echo "server: $(psql_admin -At -c 'SHOW server_version')"
echo "== migration lint (T6's check-migrations.mjs, copied)"
node "$D/db/check-migrations.t6-copy.mjs" "$D/db/migrations" | tail -1
psql_admin -c "CREATE TABLE IF NOT EXISTS public.schema_migrations (file text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())"
for f in "$D"/db/migrations/common/*.sql "$D"/db/migrations/staging/*.sql; do
  rel="${f#"$D/db/migrations/"}"; sha="$(sha256sum "$f" | cut -d' ' -f1)"
  { cat "$f"; printf '\nRESET ROLE;\nINSERT INTO public.schema_migrations (file, sha256) VALUES (:%s, :%s);\n' "'file'" "'sha'"; } \
    | psql_admin --single-transaction -v file="$rel" -v sha="$sha" -f -
  echo "   apply $rel ${sha:0:16}"
done
[ "$MODE" = docker ] && docker cp "$D/db/seed.json" "rt03add-p13-pg:$SEED_IN_SERVER" >/dev/null
psql_admin -v seed="$SEED_IN_SERVER" <<'SQL'
BEGIN;
CREATE TEMP TABLE s AS SELECT pg_read_file(:'seed')::jsonb AS j;
INSERT INTO ng.workspaces (id, name, is_test)
  SELECT (w->>'uuid')::uuid, w->>'name', true FROM s, jsonb_array_elements(j->'workspaces') w;
INSERT INTO ng.agent_profiles (workspace_id, agent_id, person, status, entity)
  SELECT (a->>'ws_uuid')::uuid, a->>'agent_id', a->>'person', a->>'status', a->'entity' FROM s, jsonb_array_elements(j->'agents') a;
INSERT INTO ng.tasks (workspace_id, task_id, stage, assignee)
  SELECT (t->>'ws_uuid')::uuid, t->>'task_id', t->>'stage', t->>'assignee' FROM s, jsonb_array_elements(j->'tasks') t;
COMMIT;
SELECT 'seed: workspaces=' || (SELECT count(*) FROM ng.workspaces) || ' agents=' || (SELECT count(*) FROM ng.agent_profiles)
    || ' tasks=' || (SELECT count(*) FROM ng.tasks) || ' diary_lines=' || (SELECT count(*) FROM ng.diary_lines);
SQL
( umask 077; p13_random > "$WORK/engine_app.pw" )
P13_PW="$(cat "$WORK/engine_app.pw")"; export P13_PW
printf '%s\n' '\getenv pw_app P13_PW' "ALTER ROLE engine_app PASSWORD :'pw_app';" | psql_admin
unset P13_PW
echo "== settings"
psql_admin -At -c "SELECT name || '=' || setting FROM pg_settings WHERE name IN ('max_connections','shared_buffers','synchronous_commit','fsync','default_transaction_isolation','wal_sync_method') ORDER BY name"
echo "db ready ($MODE)"
