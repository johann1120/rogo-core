#!/usr/bin/env bash
set -euo pipefail

deploy="$(cd "$(dirname "$0")" && pwd)/deploy"
export SOURCE_ROOT="$(mktemp -d)"
trap 'rm -rf "$SOURCE_ROOT"' EXIT
mkdir -p "$SOURCE_ROOT/shyfox/rogo-core/_develop" "$SOURCE_ROOT/bin"
printf '#!/bin/sh\necho "forwarded $*"\n' > "$SOURCE_ROOT/bin/ssh"
chmod +x "$SOURCE_ROOT/bin/ssh"
export PATH="$SOURCE_ROOT/bin:$PATH"
unset ROGO_INSTANCE_ID ROGO_INSTANCE_NAME

check_refusal() {
  local output expected=deploy
  if [ "$1" = rollback ]; then expected=rollback; fi
  if output="$("$deploy" "$@" 2>&1)"; then
    echo "unexpected success: $output" >&2
    exit 1
  fi
  [[ "$output" == *"rogo: REFUSED direct $expected disabled"* ]]
  [[ "$output" != *forwarded* ]]
}

target=(shyfox/rogo-core develop --box remote.invalid)
check_refusal "${target[@]}"
check_refusal deploy "${target[@]}" --force --rebuild --no-check --dry-run
check_refusal rollback "${target[@]}"
ROGO_INSTANCE_NAME=core-develop check_refusal "${target[@]}"
ROGO_INSTANCE_ID=i-test check_refusal "${target[@]}"
for action in status logs smoke; do
  output="$("$deploy" "$action" "${target[@]}" 2>&1)"
  [[ "$output" == *"forwarded "*"rogo-deploy $action shyfox/rogo-core develop"* ]]
done
for action in deploy rollback; do
  output="$(ROGO_INSTANCE_ID=i-test ROGO_INSTANCE_NAME=core-develop "$deploy" "$action" "${target[@]}" 2>&1)"
  [[ "$output" == *"forwarded "*"ROGO_INSTANCE_ID=i-test ROGO_INSTANCE_NAME=core-develop rogo-deploy $action shyfox/rogo-core develop"* ]]
done
echo "deploy entry checks passed"
