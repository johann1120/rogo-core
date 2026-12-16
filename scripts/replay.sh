#!/usr/bin/env bash
#
# C2 — differential replay through the production reducer.
#
#   ./scripts/replay.sh self <crId> <ticketId>            # parity vs /session/snapshot
#   ./scripts/replay.sh diff <good.json> <bad.json>       # localize the breaking event
#
# Point at a stack via ROGO_API_URL (dev: http://localhost:4500, e2e: :4600).

set -euo pipefail

WEB_DIR="$(cd "$(dirname "$0")/../apps/web" && pwd)"
exec pnpm --dir "$WEB_DIR" exec tsx scripts/replay.ts "$@"
