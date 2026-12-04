#!/bin/sh
# Deploys one GatePass build on this server, with automatic rollback.
#
#   sh deploy.sh sha-<full commit sha>     (or a release tag such as 1.2.0)
#
# Run from anywhere; it works in its own folder (next to compose.yml and .env).
# CI runs it over SSH after publishing images, but it works the same by hand.
#
# 1. Points IMAGE_TAG in .env at the new build and pulls it.
# 2. Restarts what changed and reloads Caddy's configuration.
# 3. Waits until the API reports ready (MongoDB and Redis reachable) and the
#    worker is running.
# 4. If any step fails, puts the previous IMAGE_TAG back, restarts on it,
#    and exits non-zero so CI reports the failed deploy.
set -eu

TAG="${1:-}"
case "$TAG" in
  '' | *[!A-Za-z0-9._-]*)
    echo "usage: $0 <image tag>   e.g. sha-0123abc... or 1.2.0" >&2
    exit 2
    ;;
esac

cd "$(dirname "$0")"
if [ ! -f .env ]; then
  echo "No .env here ($(pwd)). Create it from .env.example first." >&2
  exit 1
fi

setting() { sed -n "s/^$1=//p" .env | tail -n 1; }
set_tag() { sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=$1/" .env; }

PREVIOUS="$(setting IMAGE_TAG)"
PREFIX="$(setting IMAGE_PREFIX)"
READY_TIMEOUT="${READY_TIMEOUT:-120}"

log() { echo "[deploy $(date -u +%H:%M:%S)] $*"; }

# True once the API answers /health/ready and the worker is running.
wait_ready() {
  waited=0
  while [ "$waited" -lt "$READY_TIMEOUT" ]; do
    if docker compose exec -T api wget -qO- http://127.0.0.1:4000/health/ready >/dev/null 2>&1 &&
      docker compose ps --status running --services | grep -qx worker; then
      return 0
    fi
    sleep 3
    waited=$((waited + 3))
  done
  return 1
}

start() {
  docker compose up -d --remove-orphans
  # compose.yml and the Caddyfile may have changed with this deploy. A failed
  # reload keeps Caddy serving its previous configuration.
  docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null
}

rollback() {
  log "FAILED: $1"
  docker compose logs --tail=40 api worker || true
  if [ -z "$PREVIOUS" ] || [ "$PREVIOUS" = "$TAG" ]; then
    log "No earlier build to roll back to."
    set_tag "$TAG"
    exit 1
  fi
  log "Rolling back to $PREVIOUS"
  set_tag "$PREVIOUS"
  if docker compose pull --quiet && start && wait_ready; then
    log "Rolled back: $PREVIOUS is serving again."
  else
    log "ROLLBACK ALSO FAILED: check 'docker compose ps' and the logs now."
  fi
  exit 1
}

log "Deploying $TAG (currently ${PREVIOUS:-none})"
set_tag "$TAG"

log "Pulling images"
if ! docker compose pull --quiet; then
  # Nothing was restarted yet, so only the setting needs undoing.
  set_tag "$PREVIOUS"
  log "FAILED: could not pull $TAG (is it published, and is this server logged in to the registry?)"
  exit 1
fi

log "Starting"
start || rollback "could not start the services"

log "Waiting for the API to be ready (up to ${READY_TIMEOUT}s)"
wait_ready || rollback "the API did not become ready"

# Keep the running build and the previous one (for a quick manual rollback);
# remove older GatePass images so deploys don't slowly fill the disk.
if [ -n "$PREFIX" ]; then
  for repo in "$PREFIX-api" "$PREFIX-web"; do
    docker image ls "$repo" --format '{{.Tag}}' | grep -vx -e "$TAG" -e "${PREVIOUS:-$TAG}" |
      while read -r old; do docker image rm "$repo:$old" >/dev/null 2>&1 || true; done
  done
fi

log "Done: $TAG is live."
