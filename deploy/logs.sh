#!/usr/bin/env bash
# File: deploy/logs.sh
# Purpose: Follows the logs of the demo stack (Step 45). The API writes one JSON line per log.
# Use:     ./logs.sh            all services   ·   ./logs.sh api      one service (api, web, caddy, postgres, mailpit)
source "$(dirname "$0")/lib.sh"
dc logs -f --tail 200 "$@"
