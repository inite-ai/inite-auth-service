#!/usr/bin/env bash
# Reproduces a production deploy of the two app containers behind a Traefik
# configured like the host's (v3.0, docker provider, exposedByDefault=false,
# buffered JSON access log), under a constant request load, and counts the
# requests that did not get a 2xx/3xx.
#
#   test/deploy-swap/run.sh swap 3      three deploys with deploy/gapless-swap.sh
#   test/deploy-swap/run.sh inplace 1   one deploy the old way: compose
#                                       recreates the containers in place
#
# It uses deploy/docker-compose.prod.yml itself (labels, healthchecks, grace
# period) with the images replaced:
#   default   stand-ins (standin.js on node:20-alpine): silent while they
#             "boot", graceful on SIGTERM. No database.
#   FIRST_COMPOSE=<file>  the first start uses that compose file and plain
#             `up -d` (set API_NAME and WEB_NAME to its container names).
#   REAL=1    the real images (API_IMAGE, WEB_IMAGE; default the published
#             :latest) with the file's own postgres and redis, and the
#             migration as the swap's one-off step.
# Needs docker, a compose CLI (COMPOSE=... to choose), node 20+, curl,
# openssl. Ports 18443 and 18080 on loopback. Everything it starts
# is removed on exit (KEEP=1 leaves it).
set -euo pipefail

MODE=${1:-swap}
ROUNDS=${2:-3}
RPS=${RPS:-50}
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
SWAP="$REPO/deploy/gapless-swap.sh"
WORK="$(mktemp -d)/swaprepro"
OUT="${OUT:-$WORK/result}"
TRAEFIK=swaprepro-traefik
API_NAME=${API_NAME:-swaprepro-api}
WEB_NAME=${WEB_NAME:-swaprepro-web}
if [ -n "${COMPOSE:-}" ]; then read -r -a DC <<<"$COMPOSE"; elif docker compose version >/dev/null 2>&1; then DC=(docker compose); else DC=(docker-compose); fi
export COMPOSE="${DC[*]}"

mkdir -p "$WORK" "$OUT"
cp "$REPO/deploy/docker-compose.prod.yml" "$WORK/docker-compose.yml"
cd "$WORK"

MADE_NETWORK=0
LOAD_PID=""
cleanup() {
  [ -z "$LOAD_PID" ] || kill "$LOAD_PID" 2>/dev/null || true
  [ "${KEEP:-}" != 1 ] || { echo "KEEP=1: left running, files in $WORK"; return; }
  docker rm -f swaprepro-load swaprepro-dockerapi "$TRAEFIK" >/dev/null 2>&1 || true
  # Only this reproduction's own compose project, by its label.
  docker ps -aq --filter label=com.docker.compose.project=swaprepro | xargs -r docker rm -f >/dev/null 2>&1 || true
  docker volume ls -q --filter label=com.docker.compose.project=swaprepro | xargs -r docker volume rm >/dev/null 2>&1 || true
  docker network rm swaprepro_inite-network >/dev/null 2>&1 || true
  [ "$MADE_NETWORK" = 0 ] || docker network rm traefik-global >/dev/null 2>&1 || true
}
trap cleanup EXIT

# SUBNETS="10.213.77.0/24 10.213.78.0/24" names the two networks' subnets on
# a machine whose docker address pools are used up.
read -r EDGE_SUBNET APP_SUBNET <<<"${SUBNETS:-} "
if ! docker network inspect traefik-global >/dev/null 2>&1; then
  docker network create ${EDGE_SUBNET:+--subnet "$EDGE_SUBNET"} traefik-global >/dev/null
  MADE_NETWORK=1
fi
net_override() {
  [ -n "$APP_SUBNET" ] || return 0
  printf 'networks:\n  inite-network:\n    ipam:\n      config:\n        - subnet: %s\n' "$APP_SUBNET"
}

PRE=()
FORWARDED=()
if [ "${REAL:-}" = 1 ]; then
  API_IMAGE=${API_IMAGE:-mikefluff/inite-auth-service:latest}
  WEB_IMAGE=${WEB_IMAGE:-mikefluff/inite-auth-frontend:latest}
  openssl genrsa -out key.pem 2048 2>/dev/null
  pem() { sed ':a;N;$!ba;s/\n/\\n/g' 2>/dev/null <<<"$1" || awk 'BEGIN{ORS="\\n"}1' <<<"$1"; }
  {
    echo "POSTGRES_PASSWORD=repro-postgres"
    echo "REDIS_PASSWORD=repro-redis"
    echo "JWT_SECRET=$(openssl rand -hex 32)"
    echo "JWT_PRIVATE_KEY=\"$(awk 'BEGIN{ORS="\\n"}1' key.pem)\""
    echo "JWT_PUBLIC_KEY=\"$(openssl rsa -in key.pem -pubout 2>/dev/null | awk 'BEGIN{ORS="\\n"}1')\""
    echo "REFRESH_TOKEN_HMAC_SECRET=$(openssl rand -hex 32)"
    echo "FIELD_ENCRYPTION_KEY=$(openssl rand -base64 32)"
    echo "ADMIN_EMAIL=admin@example.test"
    echo "ADMIN_PASSWORD=$(openssl rand -hex 16)"
    echo "ADMIN_NAME=Repro"
    # The compose file requires it; both images are overridden below.
    echo "IMAGE_TAG=repro"
  } > .env
  rm -f key.pem
  cat > docker-compose.override.yml <<YAML
services:
  auth-service:
    image: $API_IMAGE
    environment:
      - DEPLOY_REV=\${DEPLOY_REV:-0}
  auth-frontend:
    image: $WEB_IMAGE
    environment:
      - DEPLOY_REV=\${DEPLOY_REV:-0}
  postgres:
    container_name: swaprepro-postgres
    ports: !reset []
  redis:
    container_name: swaprepro-redis
    ports: !reset []
YAML
  net_override >> docker-compose.override.yml
  "${DC[@]}" up -d postgres redis
  for _ in $(seq 1 60); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' swaprepro-postgres 2>/dev/null)" = healthy ] && break
    sleep 1
  done
  PRE=(--pre 'node scripts/migrate.js')
  API_PATH=/ready
  # The app limits each caller to 60 requests a minute. Production's Traefik
  # takes the caller from the CDN's X-Forwarded-For; here the load names it.
  export SPREAD_CLIENTS=1
  FORWARDED=(--entrypoints.websecure.forwardedheaders.insecure=true)
else
  for v in POSTGRES_PASSWORD REDIS_PASSWORD JWT_SECRET JWT_PRIVATE_KEY JWT_PUBLIC_KEY REFRESH_TOKEN_HMAC_SECRET \
    FIELD_ENCRYPTION_KEY SMTP_USER SMTP_PASS ADMIN_EMAIL ADMIN_PASSWORD ADMIN_NAME IMAGE_TAG; do echo "$v=unused"; done > .env
  cat > docker-compose.override.yml <<YAML
services:
  auth-service:
    image: node:20-alpine
    user: root
    command: ["node", "/standin.js"]
    volumes: ["$HERE/standin.js:/standin.js:ro"]
    depends_on: !reset []
    environment:
      - BOOT_DELAY_MS=\${API_BOOT_DELAY_MS:-6000}
      - DEPLOY_REV=\${DEPLOY_REV:-0}
  auth-frontend:
    image: node:20-alpine
    user: root
    command: ["node", "/standin.js"]
    volumes: ["$HERE/standin.js:/standin.js:ro"]
    environment:
      - PORT=3003
      - BOOT_DELAY_MS=\${WEB_BOOT_DELAY_MS:-2500}
      - DEPLOY_REV=\${DEPLOY_REV:-0}
YAML
  net_override >> docker-compose.override.yml
  API_PATH=/v1/slow
fi

# The host's Traefik: same major.minor, same provider settings, same access
# log. It is limited to this reproduction's project so that other containers
# on this machine stay out of it.
# A certificate for the two host names, served by this Traefik and trusted by
# the load and the probes (nothing skips certificate validation).
mkdir -p tls
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -keyout tls/key.pem -out tls/cert.pem \
  -subj "/CN=auth.inite.ai" -addext "subjectAltName=DNS:auth.inite.ai,DNS:auth-api.inite.ai" 2>/dev/null
chmod 644 tls/key.pem
printf 'tls:\n  certificates:\n    - certFile: /tls/cert.pem\n      keyFile: /tls/key.pem\n' > tls/tls.yml
ENDPOINT=()
engine_major=$(docker version -f '{{.Server.Version}}' | cut -d. -f1)
if [ "${engine_major:-0}" -ge 29 ]; then
  # docker-api-proxy.js: Traefik 3.0 and a Docker Engine 29+ do not speak.
  docker run -d --name swaprepro-dockerapi --network traefik-global --user root \
    -v /var/run/docker.sock:/var/run/docker.sock -v "$HERE/docker-api-proxy.js:/proxy.js:ro" \
    node:20-alpine node /proxy.js >/dev/null
  ENDPOINT=(--providers.docker.endpoint=tcp://swaprepro-dockerapi:2375)
fi
docker run -d --name "$TRAEFIK" --network traefik-global \
  -p 127.0.0.1:18443:443 -p 127.0.0.1:18080:80 \
  -v /var/run/docker.sock:/var/run/docker.sock:ro -v "$WORK/tls:/tls:ro" \
  "${TRAEFIK_IMAGE:-traefik:v3.0}" --providers.file.directory=/tls \
  --accesslog=true --accesslog.filepath=/tmp/access.log --accesslog.format=json --accesslog.bufferingsize=100 \
  --log.level=INFO --providers.docker=true --providers.docker.exposedbydefault=false \
  '--providers.docker.constraints=Label(`com.docker.compose.project`,`swaprepro`)' \
  ${ENDPOINT[@]+"${ENDPOINT[@]}"} ${FORWARDED[@]+"${FORWARDED[@]}"} \
  --entrypoints.web.address=:80 --entrypoints.websecure.address=:443 >/dev/null

# The curl of the swap's probes reaches this Traefik under the real host names.
export PROBE_CURL_ARGS="--cacert $WORK/tls/cert.pem --resolve auth-api.inite.ai:18443:127.0.0.1 --resolve auth.inite.ai:18443:127.0.0.1"
swap_one() { # service name image
  DEPLOY_REV=$REV "$SWAP" --service "$1" --name "$2" --project-dir "$WORK" \
    --traefik "$TRAEFIK" --health-timeout 180 --settle "${SETTLE:-3}" "${@:3}"
}
deploy() {
  REV=$1
  if [ "$MODE" = swap ] || [ "$REV" = 0 ]; then
    swap_one auth-service "$API_NAME" --probe-url https://auth-api.inite.ai:18443/health ${PRE[@]+"${PRE[@]}"}
    swap_one auth-frontend "$WEB_NAME" --probe-url https://auth.inite.ai:18443/
  else
    # What deploy.yml did before: compose replaces each container in place.
    [ "${#PRE[@]}" -eq 0 ] || "${DC[@]}" run --rm --no-deps -T -l traefik.enable=false auth-service node scripts/migrate.js
    DEPLOY_REV=$REV "${DC[@]}" up -d --no-deps auth-service auth-frontend
    for c in auth-service auth-frontend; do
      id=$("${DC[@]}" ps -q "$c")
      for _ in $(seq 1 180); do
        [ "$(docker inspect -f '{{.State.Health.Status}}' "$id")" = healthy ] && break
        sleep 1
      done
    done
  fi
}

echo "== first start"
if [ -n "${FIRST_COMPOSE:-}" ]; then
  # Start from another compose file the old way (for example the one in
  # production before this procedure), then deploy with the current file.
  cp "$FIRST_COMPOSE" docker-compose.yml
  "${DC[@]}" up -d --no-deps auth-service auth-frontend
  cp "$REPO/deploy/docker-compose.prod.yml" docker-compose.yml
else
  deploy 0
fi
for _ in $(seq 1 30); do
  code=$(curl -s -o /dev/null -w '%{http_code}' $PROBE_CURL_ARGS https://auth.inite.ai:18443/ || true)
  case "$code" in 2?? | 3??) break ;; esac
  sleep 1
done

TARGETS=$(cat <<JSON
[
 {"name":"api /health (auth-api.inite.ai)","url":"https://127.0.0.1:18443/health","host":"auth-api.inite.ai","rps":$RPS},
 {"name":"api $API_PATH (auth.inite.ai)","url":"https://127.0.0.1:18443$API_PATH","host":"auth.inite.ai","rps":$RPS},
 {"name":"api /.well-known/openid-configuration","url":"https://127.0.0.1:18443/.well-known/openid-configuration","host":"auth.inite.ai","rps":$RPS},
 {"name":"page / (auth.inite.ai)","url":"https://127.0.0.1:18443/","host":"auth.inite.ai","rps":$RPS}
]
JSON
)
TARGETS="$TARGETS" CA_FILE="$WORK/tls/cert.pem" OUT="$OUT/edge.json" node "$HERE/load.mjs" > /dev/null &
LOAD_PID=$!
# A caller inside the docker network that reaches the API by its container
# name, a new connection per request (in place: by its compose alias).
INTERNAL=$API_NAME
[ "$MODE" = swap ] || INTERNAL=auth-service
docker run -d --name swaprepro-load --network traefik-global -v "$HERE/load.mjs:/load.mjs:ro" \
  -e TARGETS="[{\"name\":\"internal http://$INTERNAL:3002/health\",\"url\":\"http://$INTERNAL:3002/health\",\"rps\":20,\"keepAlive\":false,\"allow\":[429]}]" \
  node:20-alpine node /load.mjs >/dev/null
sleep 5

for i in $(seq 1 "$ROUNDS"); do
  echo "== deploy $i of $ROUNDS ($MODE)"
  deploy "$i"
  sleep 5
done

kill -TERM "$LOAD_PID"; wait "$LOAD_PID" 2>/dev/null || true; LOAD_PID=""
docker stop -t 10 swaprepro-load >/dev/null
docker logs swaprepro-load > "$OUT/internal.json" 2>/dev/null
echo "== result ($MODE, $ROUNDS deploys, $RPS requests/s per target)"
node -e '
  const fs = require("fs");
  for (const f of ["edge.json", "internal.json"]) {
    for (const s of JSON.parse(fs.readFileSync(process.argv[1] + "/" + f, "utf8")).summary) {
      console.log(`${s.name}: sent ${s.sent}, failed ${s.failed} ${s.counts.map(([k, v]) => `${k}:${v}`).join(" ")}`);
    }
  }' "$OUT"
