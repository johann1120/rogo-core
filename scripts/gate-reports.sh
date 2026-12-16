#!/usr/bin/env bash
# Sourced by the gate runners (scripts/check-all.sh, scripts/check.sh). Gives the run one report
# folder, `.check-all/reports/<run>/`, that every vitest script and Playwright write their JSON
# report into (they write one only while ROGO_REPORT_DIR is set), and keeps the last 50 runs.
# A runner nested inside another (check.sh under check:all) reuses the outer run's folder.
# scripts/gate-inventory.sh reads a run's folder; _plans/faster-check-gates.md Phase 9 reads them all.

GATE_REPORTS_KEEP=${GATE_REPORTS_KEEP:-50}

gate_reports_open() {
  local root
  root="$(git rev-parse --show-toplevel)/.check-all/reports"
  if [ -z "${ROGO_REPORT_DIR:-}" ]; then
    ROGO_REPORT_DIR="$root/$(date -u +%Y%m%dT%H%M%SZ)-$$"
    mkdir -p "$ROGO_REPORT_DIR"
    export ROGO_REPORT_DIR
    # Run folders sort by their UTC stamp; everything past the newest $GATE_REPORTS_KEEP goes.
    find "$root" -mindepth 1 -maxdepth 1 -type d | sort -r | tail -n "+$((GATE_REPORTS_KEEP + 1))" |
      while IFS= read -r old; do rm -rf -- "$old"; done
  fi
}
