#!/usr/bin/env bash
# The configured browser-smoke command inside a managed verification lease.
# The runner installs this worktree's Chromium version first and owns cleanup,
# including cancellation/timeout. This script never selects or removes the shared e2e stack.
# ROGO_E2E_SPECS_FILE, when the runner sets it, is the server-owned spec manifest
# (specs the developer's sandbox could not run). e2e-stack.sh reads it from the
# environment: `specs` refuses it before Docker when a file is not in the tree or
# no runner selects it, and `test --smoke` runs its files beside the smoke set.
# The runner then proves each one ran from this run's own reports.
set -euo pipefail
[ "${ROGO_E2E_MANAGED:-}" = 1 ] || { echo 'verification-smoke: a managed verification lease is required' >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
# Validate all inputs before contacting Docker. env writes only private metadata.
"$here/e2e-stack.sh" --shards 1 env 1 >/dev/null
"$here/e2e-stack.sh" --shards 1 specs
node -e 'require("node:dns").lookup(process.env.ROGO_E2E_CLIENT_HOST || "host.docker.internal", error => { if(error){console.error("verification-smoke: selected client host cannot be resolved");process.exitCode=1;} })'
docker version --format '{{.Server.Version}}' >/dev/null
"$here/e2e-stack.sh" --shards 1 up
"$here/e2e-stack.sh" --shards 1 seed
"$here/e2e-stack.sh" --shards 1 wait
"$here/e2e-stack.sh" --shards 1 test --smoke
