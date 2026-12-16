#!/usr/bin/env bash
# What this harness needs beyond `pnpm install` in this folder: one dry boot
# of the shipped `acp` profile, so a broken install fails the image build, not
# the first activity; then the proof that the pi-ai patch (patches/) is
# applied — a provider block's `body` reaches the request (prove-patch.mjs).
# `pnpm harnesses:verify` checks the lockfile only, so an install without the
# patch would pass it. No network beyond loopback, no provider, no credential.
#
# `DSH_HOME="$PWD"` is not optional: dsh resolves `DSH_HOME` > `~/.dsh`, and
# without it the dry boot looks for root's `~/.dsh`.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

DSH_HOME="$PWD" DSH_TELEMETRY_DISABLED=1 node_modules/.bin/dsh --profile acp --dump-config >/dev/null
node prove-patch.mjs
