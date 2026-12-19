#!/bin/sh
# File: docker-entrypoint.sh
# Purpose: Start of the API container (Step 45): apply the pending migrations (safe to run every start), then run the app.
set -e

# The uploads volume must be writable by this (non-root) user — stop with a clear message otherwise
if ! touch "$UPLOAD_DIR/.write-test" 2>/dev/null; then
    echo "Upload folder $UPLOAD_DIR is not writable by $(id -un). Fix the volume owner (see docs/deploy.md)." >&2
    exit 1
fi
rm -f "$UPLOAD_DIR/.write-test"

# Only the migrations not applied yet; never resets data
npx prisma migrate deploy --config prisma7.config.ts

# exec: the app becomes PID 1 and gets Docker's stop signal
exec node dist/main.js
