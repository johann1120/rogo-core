#!/usr/bin/env bash
# What this harness needs beyond `pnpm install` in this folder: proof that both
# pinned binaries start — codex-acp, and the Codex CLI it spawns for the app
# server — so a broken install fails the image build, not the first activity.
# No network, no login, no state: `--version` reads nothing under CODEX_HOME.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

node_modules/.bin/codex-acp --version >/dev/null
CODEX_HOME="$(mktemp -d)" node_modules/.bin/codex --version >/dev/null
