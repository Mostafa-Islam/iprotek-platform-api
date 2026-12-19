#!/usr/bin/env bash
# File: deploy/seed-demo.sh
# Purpose: Fills the demo database with the demo data (prisma/seed.ts, Step 45) through the "tools" image. Refuses when companies already
#          exist, because the seed RESETS the data; --force runs it anyway (everything typed in during the demo is lost).
# Use:     ./seed-demo.sh   ·   ./seed-demo.sh --force
source "$(dirname "$0")/lib.sh"

FORCE=0
[ "${1:-}" = "--force" ] && FORCE=1

# ---------- Is there data already? ----------
COMPANIES="$(dc exec -T postgres psql -U "$(env_get POSTGRES_USER)" -d "$(env_get POSTGRES_DB)" -tAc 'SELECT count(*) FROM "Company"' 2>/dev/null | tr -d '[:space:]' || true)"
if [ -z "$COMPANIES" ]; then
    echo "Can't read the database — is the stack up (./deploy.sh) and migrated?" >&2
    exit 1
fi
if [ "$COMPANIES" != "0" ] && [ "$FORCE" -ne 1 ]; then
    echo "The database already has $COMPANIES companies — not seeding. ./seed-demo.sh --force resets ALL data to the demo data." >&2
    exit 1
fi

# ---------- Seed ----------
echo "Building the tools image and running the demo seed…"
dc --profile tools build tools
dc --profile tools run --rm tools npx prisma db seed --config prisma7.config.ts
echo "Done. Dev logins are in CLAUDE.md §7 (admin@ims.qa / Admin@123 …) — behind the site's basic auth."
