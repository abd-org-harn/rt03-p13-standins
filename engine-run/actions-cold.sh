#!/usr/bin/env bash
# RT-03 P13 (stand-in, not AWS), on a GitHub-hosted runner: P1's database in Docker, then 8 cold pulls of the engine
# image from ghcr.io (image removed before each pull) and start -> first answer. Output in ./out (uploaded as an artifact).
set -euo pipefail
D="$(cd "$(dirname "$0")" && pwd)"; OUT="$GITHUB_WORKSPACE/out"; mkdir -p "$OUT"
export WORK="$RUNNER_TEMP/p13work"
IMAGE="ghcr.io/abd-org-harn/rt03add-p13-engine:p1-a10a3bf3"
{ echo "== runner $(date -u +%FT%TZ)"; uptime; nproc; free -m | head -2; uname -r; node --version
  docker version --format 'docker {{.Server.Version}}'; docker info --format 'storage {{.Driver}}'
  echo "images before:"; docker images --format '{{.Repository}}:{{.Tag}} {{.Size}}'
  curl -s -m 2 -H Metadata:true 'http://169.254.169.254/metadata/instance/compute?api-version=2021-02-01' | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{try{const j=JSON.parse(s);console.log("imds location",j.location,"vmSize",j.vmSize)}catch{console.log("imds: none")}})' || echo "imds: none"
} > "$OUT/runner-info.txt" 2>&1
cat "$OUT/runner-info.txt"
# Is the package public? (anonymous registry token + manifest HEAD; no credentials)
AT=$(curl -s "https://ghcr.io/token?scope=repository:abd-org-harn/rt03add-p13-engine:pull" | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{try{process.stdout.write(JSON.parse(s).token||"")}catch{}})')
ANON=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $AT" -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json' https://ghcr.io/v2/abd-org-harn/rt03add-p13-engine/manifests/p1-a10a3bf3); unset AT
echo "anonymous manifest GET: HTTP $ANON" | tee "$OUT/package-visibility.txt"
if [ "$ANON" != 200 ]; then printf '%s' "$GHCR_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin >/dev/null; echo "pull with GITHUB_TOKEN (package not public)" | tee -a "$OUT/package-visibility.txt"; fi
unset GHCR_TOKEN
docker pull -q postgres:17@sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9 >/dev/null
bash "$D/db.sh" docker 2>&1 | tee "$OUT/db-setup.log"
PGPASSWORD="$(cat "$WORK/engine_app.pw")"; export PGPASSWORD
MODE=docker IMAGE="$IMAGE" DOCKER_NET=rt03add-p13-net PGHOST_ENGINE=rt03add-p13-pg PGPORT_ENGINE=5432 N_RUNS="${N_RUNS:-8}" \
  node "$D/coldstart.mjs" "$OUT/coldstart-actions.json" 2>&1 | tee "$OUT/coldstart-actions.log"
unset PGPASSWORD
{ echo "== end $(date -u +%FT%TZ)"; uptime; } >> "$OUT/runner-info.txt"
docker rm -f rt03add-p13-pg >/dev/null; docker network rm rt03add-p13-net >/dev/null; docker rmi -f "$IMAGE" >/dev/null 2>&1 || true
docker logout ghcr.io >/dev/null 2>&1 || true; rm -rf "$WORK"
