#!/usr/bin/env bash
# The feature is work items: nothing in apps/ or packages/ is called product
# management or `pm` (_plans/initiatives-and-epics/detailed-design-stage2.md,
# chunk 4a). Fails on the folder name, the words, the identifier, the old API
# path and the old Postgres schema. Applied migrations are history and exempt,
# and so is the code-map baseline: a frozen copy of the repository's file list,
# which names this script — and the doer/reviewer baseline's captured records,
# real verification output that prints this script's name.
set -euo pipefail

cd "$(dirname "$0")/.."

hits=$(git grep --untracked -n -I -i -E \
  'product-management|product management|productmanagement|/api/pm([^a-z0-9_-]|$)|@@schema\("pm"\)' \
  -- apps packages ':!apps/api/prisma/migrations/' \
  ':!apps/api/test/fixtures/code-map-baseline/' \
  ':!apps/api/test/fixtures/behaviour-baseline/doer-reviewer/records/' || true)

if [[ -n "$hits" ]]; then
  echo "lint-no-product-management: the feature is work items; found:"
  echo "$hits"
  exit 1
fi
echo "lint-no-product-management: clean"
