#!/usr/bin/env bash
# Style and layout gate for apps/web: reject viewport-minus-length heights.
# Colors may only come from the semantic token system
# (app/globals.css) or src/lib/status.ts. Fails on raw palette utilities, raw
# white/black surface utils, hex literals, and dark: variants in components.
# See _plans/branding-rogorails.md and the "Styling" section of CLAUDE.md.
# Rollback: revert WorkItemsPage.tsx, MergeConflictTool.tsx,
# app/(authed)/work-items/[ref]/intake/[n]/page.tsx, IntakeWorkspace.tsx,
# CrLiveView.tsx, DetailPlanSplit.tsx, WorkflowGraph.tsx, this lint check,
# CrLiveView.spec.tsx, workflow-graph.spec.ts, waiting-for-human.spec.ts,
# intake.spec.ts, layout/page-height.spec.ts and layout/long-content.spec.ts
# together BEFORE reverting the shell grid, then run
# `rogo-deploy rollback shyfox/rogo`; or revert the whole change together.
set -euo pipefail

cd "$(dirname "$0")/.."

TARGETS=("apps/web/app" "apps/web/src")
# Files allowed to contain raw color values / palette names.
ALLOW_RE='apps/web/app/globals\.css|apps/web/app/icon\.svg|apps/web/src/change-requests/components/flow-theme\.css'

fail=0

check() {
  local label="$1" pattern="$2"
  local hits
  hits=$(grep -rnE "$pattern" "${TARGETS[@]}" \
    --include='*.tsx' --include='*.ts' --include='*.css' --include='*.svg' 2>/dev/null |
    grep -vE "$ALLOW_RE" || true)
  if [[ -n "$hits" ]]; then
    echo "lint-style: forbidden $label:"
    echo "$hits"
    echo
    fail=1
  fi
}

# Raw Tailwind palette utilities (any prefix: bg-, text-, border-, ring-, from-, …).
check "raw palette utility" '[a-z-]+-(neutral|slate|gray|zinc|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]{2,3}'
# Raw white/black surfaces (text-white on tokens is allowed via *-foreground instead).
check "raw white/black utility" '(bg|text|border)-(white|black)([^a-zA-Z-]|$)'
# Hex color literals in components.
check "hex color literal" '#[0-9a-fA-F]{6}([^0-9a-fA-F]|$)|#[0-9a-fA-F]{3}([^0-9a-fA-F]|$)'
# dark: variants — tokens flip via .dark; components must not hand-pair.
check "dark: variant" '[^a-zA-Z-]dark:'

# Separate allowlist: only the popover's viewport cap is permitted.
HEIGHT_ALLOW_RE='^apps/web/src/shared/components/ui/popover\.tsx:'
height_hits=$(grep -rnE '(min-|max-)?h-\[calc\(100(d|s|l)?vh-' "${TARGETS[@]}" \
  --include='*.tsx' --include='*.ts' --include='*.css' | \
  grep -vE "$HEIGHT_ALLOW_RE" || true)
if [[ -n "$height_hits" ]]; then
  echo "lint-style: forbidden viewport-minus-length height:"
  echo "$height_hits"
  echo "lint-style: size pages from FittedPage and its marked remaining region."
  fail=1
fi

if [[ "$fail" -ne 0 ]]; then
  echo "lint-style: fix the forbidden styles or layout classes listed above."
  exit 1
fi
echo "lint-style: clean"
