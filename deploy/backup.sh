#!/usr/bin/env bash
# File: deploy/backup.sh
# Purpose: Backup of the demo server (Step 45): the database (pg_dump, custom format) and the uploaded files (tar.gz) into deploy/backups,
#          named by date and time; only the last 7 of each are kept. ⚠ They stay on THIS server — copy them elsewhere (docs/deploy.md).
# Use:     ./backup.sh      (cron, every night: 0 2 * * * /opt/iprotek/iprotek-platform-api/deploy/backup.sh >> /var/log/iprotek-backup.log 2>&1)
source "$(dirname "$0")/lib.sh"

KEEP=7
STAMP="$(date +%Y-%m-%d_%H%M)"
mkdir -p backups

# ---------- Database ----------
echo "Database → backups/db-$STAMP.dump"
dc exec -T postgres pg_dump -U "$(env_get POSTGRES_USER)" -d "$(env_get POSTGRES_DB)" -Fc > "backups/db-$STAMP.dump"

# ---------- Uploaded files (read inside the API container, which owns the volume) ----------
echo "Uploads → backups/uploads-$STAMP.tar.gz"
dc exec -T api tar czf - -C /app/uploads . > "backups/uploads-$STAMP.tar.gz"
chmod 600 "backups/db-$STAMP.dump" "backups/uploads-$STAMP.tar.gz"

# ---------- Keep the last 7 ----------
for kind in db uploads; do
    ls -1t backups/"$kind"-* 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f
done
echo "Done. Backups: $(ls -1 backups | grep -c -E '^(db|uploads)-') files in deploy/backups"
