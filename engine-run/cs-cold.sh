#!/usr/bin/env bash
# RT-03 P13 (stand-in, not AWS), inside the Codespace (no Docker, no root): cold "pull" + start of P1's engine image
# from its rootfs, with P1's Postgres from db.sh rootfs. Usage: bash cs-cold.sh <tag> oci|ghcr [N_RUNS]
#   oci  = unpack from the docker-save layout already copied to /tmp/p13/engine-oci (no network; unpack cost only)
#   ghcr = pull from ghcr.io/abd-org-harn/rt03add-p13-engine anonymously (needs the package to be public)
set -euo pipefail
D="$(cd "$(dirname "$0")" && pwd)"; OUT=/tmp/p13/out; mkdir -p "$OUT"; export WORK=/tmp/p13/work
BIN="$WORK/pgimg/rootfs/usr/lib/postgresql/17/bin"
LD_LIBRARY_PATH="$WORK/pglibs" "$BIN/pg_isready" -q -h "$WORK/run" -p 55473 || LD_LIBRARY_PATH="$WORK/pglibs" "$BIN/pg_ctl" -D "$WORK/pgdata" -l "$WORK/pg.log" -w -o "-c listen_addresses=127.0.0.1 -c port=55473 -c unix_socket_directories=$WORK/run" start >/dev/null
case "$2" in
  oci)  export REGISTRY=oci:/tmp/p13/engine-oci REPO=local REF=local ;;
  ghcr) export REGISTRY=ghcr.io REPO=abd-org-harn/rt03add-p13-engine REF=p1-a10a3bf3 ;;
  *) echo "oci|ghcr" >&2; exit 2 ;;
esac
PGPASSWORD="$(cat "$WORK/engine_app.pw")"; export PGPASSWORD
{ echo "== start $(date -u +%FT%TZ) (codespace)"; uptime; } > "$OUT/load-$1.log"
MODE=rootfs PULL=1 ROOTFS_DIR=/tmp/p13/engimg PGHOST_ENGINE=127.0.0.1 PGPORT_ENGINE=55473 HPORT=18496 N_RUNS="${3:-8}" \
  node "$D/coldstart.mjs" "$OUT/$1.json"
{ echo "== end $(date -u +%FT%TZ)"; uptime; } >> "$OUT/load-$1.log"
