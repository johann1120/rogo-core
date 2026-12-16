#!/usr/bin/env bash
#
# C3 — Temporal time-travel replay. Downloads a CR workflow's history and replays
# it against the CURRENT workflow code, offline + deterministic.
#
# Usage:
#   ./scripts/repro-cr.sh <workflowId> [--save <fixtureName>]
#
# The workflowId for a change request is `cr-<changeRequestId>`. Point at a stack
# via TEMPORAL_ADDRESS (dev: localhost:7233, isolated e2e: localhost:7234).
#
#   ./scripts/repro-cr.sh cr-00000000-0000-4000-8000-000000000001
#   TEMPORAL_ADDRESS=localhost:7234 ./scripts/repro-cr.sh cr-… --save my-history

set -euo pipefail

API_DIR="$(cd "$(dirname "$0")/../apps/api" && pwd)"
exec pnpm --dir "$API_DIR" exec tsx scripts/repro-cr.ts "$@"
