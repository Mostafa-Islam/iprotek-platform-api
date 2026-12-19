#!/usr/bin/env bash
# File: deploy/restore.sh
# Purpose: Puts a backup made by backup.sh back (Step 45): REPLACES the whole database and every uploaded file. Asks before doing it.
# Use:     ./restore.sh 2026-12-19_0200       (the date part of backups/db-<date>.dump; ls backups/ shows them)
source "$(dirname "$0")/lib.sh"

STAMP="${1:-}"
DUMP="backups/db-$STAMP.dump"
FILES="backups/uploads-$STAMP.tar.gz"
[ -n "$STAMP" ] && [ -f "$DUMP" ] && [ -f "$FILES" ] || { echo "Give the date of a backup, e.g. ./restore.sh 2026-12-19_0200. Available:"; ls -1 backups | grep -E '^db-' | sed 's/^db-//; s/\.dump$//'; exit 1; }

# ---------- Confirm ----------
read -r -p "This REPLACES all data and files with the backup of $STAMP. Type restore to go on: " ANSWER
[ "$ANSWER" = "restore" ] || { echo "Stopped, nothing changed."; exit 1; }

# ---------- Stop the apps (the database keeps running) ----------
dc stop web api

# ---------- Database ----------
echo "Restoring the database…"
dc exec -T postgres pg_restore -U "$(env_get POSTGRES_USER)" -d "$(env_get POSTGRES_DB)" --clean --if-exists --no-owner < "$DUMP"

# ---------- Files: a one-off API container (user "node", the volume's owner) empties the folder and unpacks the backup ----------
echo "Restoring the uploaded files…"
dc run --rm --no-deps -T --entrypoint sh api -c 'find /app/uploads -mindepth 1 -delete && tar xzf - -C /app/uploads' < "$FILES"

# ---------- Start again ----------
dc up -d api web
wait_healthy api 300
wait_healthy web 180
echo "Restored $STAMP."
