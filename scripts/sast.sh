#!/usr/bin/env bash
# SAST gate — semgrep over the whole repo (part of `pnpm check:all`).
# Rulesets: p/security-audit (OWASP-style code issues) + p/secrets (committed
# credentials). Fetched from the semgrep registry, so this needs network.
# Fails loud if semgrep is missing — no silent skip.
set -euo pipefail

cd "$(dirname "$0")/.."

if ! command -v semgrep >/dev/null 2>&1; then
  # Name the installer for the box this is ACTUALLY running on. The hint used
  # to say `brew install` unconditionally, which is no help on the Linux box
  # where `pnpm check:all` runs — a gate that fails with the wrong fix is a
  # gate people learn to ignore.
  case "$(uname -s)" in
    Darwin) hint="brew install semgrep" ;;
    *)      hint="pip3 install --user semgrep   (or: pipx install semgrep)" ;;
  esac
  echo "sast: semgrep is not installed — $hint" >&2
  exit 1
fi

exec semgrep scan \
  --quiet \
  --error \
  --metrics=off \
  --config p/security-audit \
  --config p/secrets \
  --exclude node_modules \
  --exclude dist \
  --exclude build \
  --exclude .next \
  --exclude coverage \
  --exclude __generated__
