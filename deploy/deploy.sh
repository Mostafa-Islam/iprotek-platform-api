#!/usr/bin/env bash
# File: deploy/deploy.sh
# Purpose: (Re)deploys the demo server (Step 45): pull both repos (read-only deploy keys, see docs/deploy.md), build the images, start the
#          stack (the API applies pending migrations on start), wait until API and web are healthy, print the address.
#          Data (database, uploads, emails, certificates) lives in Docker volumes and survives every redeploy.
# Use:     ./deploy.sh              pull + build + start
#          ./deploy.sh --no-pull    build + start the code as it is on disk (local test, or a hotfix being tried)
source "$(dirname "$0")/lib.sh"

PULL=1
[ "${1:-}" = "--no-pull" ] && PULL=0
BRANCH="$(env_get GIT_BRANCH)"
WEB_DIR="$(env_get WEB_REPO_DIR)"

# ---------- Code ----------
if [ "$PULL" -eq 1 ]; then
    echo "Pulling the API repo ($BRANCH)…"
    git -C .. fetch --quiet origin "$BRANCH"
    git -C .. checkout --quiet "$BRANCH"
    git -C .. pull --ff-only --quiet origin "$BRANCH"
    if [ -d "$WEB_DIR/.git" ]; then
        echo "Pulling the front-end repo ($BRANCH)…"
        git -C "$WEB_DIR" fetch --quiet origin "$BRANCH"
        git -C "$WEB_DIR" checkout --quiet "$BRANCH"
        git -C "$WEB_DIR" pull --ff-only --quiet origin "$BRANCH"
    else
        echo "Cloning the front-end repo into $WEB_DIR…"
        git clone --quiet --branch "$BRANCH" "$(env_get WEB_REPO)" "$WEB_DIR"
    fi
fi
[ -f "$WEB_DIR/Dockerfile" ] || { echo "No front-end repo at deploy/$WEB_DIR (WEB_REPO_DIR)" >&2; exit 1; }

# ---------- Build + start ----------
echo "Building the images…"
dc build api web
echo "Starting the stack…"
dc up -d --remove-orphans

# ---------- Wait ----------
echo "Waiting for the health checks…"
wait_healthy api 300
wait_healthy web 180

# Old image layers of earlier builds (data volumes are never touched)
docker image prune -f > /dev/null

echo
echo "Ready: $(env_get PUBLIC_URL)"
echo "Emails (Mailpit): https://$(env_get MAIL_DOMAIN)$([ "$(env_get HTTPS_PORT)" = "443" ] || echo ":$(env_get HTTPS_PORT)")"
echo "Logins: deploy/credentials.txt · first deploy? run ./seed-demo.sh"
