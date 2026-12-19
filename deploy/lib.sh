#!/usr/bin/env bash
# File: deploy/lib.sh
# Purpose: Helpers shared by the deploy scripts (Step 45): run from deploy/, read one value of .env.prod, call docker compose with the right
#          project, env file and compose file. Sourced, never run on its own.
set -euo pipefail

# Always work from the deploy/ folder, wherever the script was started
DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DEPLOY_DIR"
ENV_FILE=".env.prod"

# One value of .env.prod (never `source` it: values may contain spaces or < >)
env_get() {
    [ -f "$ENV_FILE" ] || { echo "deploy/$ENV_FILE is missing — run ./gen-secrets.sh first" >&2; exit 1; }
    grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2-
}

# docker compose of the demo stack
dc() {
    docker compose -p iprotek-demo --env-file "$ENV_FILE" -f docker-compose.prod.yml "$@"
}

# Waits until a service's container reports "healthy" (max $2 seconds)
wait_healthy() {
    local service="$1" limit="${2:-300}" waited=0 id status
    while :; do
        id="$(dc ps -q "$service")"
        status="$( [ -n "$id" ] && docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" || echo missing)"
        [ "$status" = "healthy" ] && { echo "  $service: healthy"; return 0; }
        if [ "$waited" -ge "$limit" ]; then
            echo "  $service is still '$status' after ${limit}s — see: ./logs.sh $service" >&2
            return 1
        fi
        sleep 5; waited=$((waited + 5))
    done
}
