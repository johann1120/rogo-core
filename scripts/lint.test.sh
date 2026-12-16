#!/usr/bin/env bash
# Tests for `scripts/lint.sh` (_plans/early-lint-and-lint-limits.md 0.2): the real script, copied
# into a temp checkout, with `pnpm` stubbed on PATH to record each pass — never biome, never eslint.
#
#   scripts/lint.test.sh
#
# Cases: the green path runs biome, the four eslint groups (each with its content-keyed cache under
# `.check-all/lint-cache/`) and the three repo lints, in that order, prints only what the passes
# print and exits 0; ROGO_LINT_NO_CACHE=1 points every eslint group at a disposable cache outside
# the checkout and removes it after; a red pass — biome first, an eslint group in the middle, the
# last repo lint — does not stop the passes after it, and the run exits 1 naming each red pass
# (_plans/early-lint-and-lint-limits.md 2.2).
# Part of `pnpm test:deploy`. Exit 0 when every case passes.

set -uo pipefail
# The gates that lint cold (check:all, the build box) export ROGO_LINT_NO_CACHE=1; each case sets
# it itself, so none inherits it.
unset ROGO_LINT_NO_CACHE

here=$(cd "$(dirname "$0")" && pwd)
T=$(mktemp -d "${TMPDIR:-/tmp}/rogo-lint-test.XXXXXX")
trap 'rm -rf "$T"' EXIT
fails=0
pass() { printf 'ok   %s\n' "$1"; }
fail() { printf 'FAIL %s\n' "$1"; [ -z "${2:-}" ] || printf '%s\n' "$2" | sed 's/^/     /'; fails=$((fails + 1)); }

repo="$T/repo"
mkdir -p "$repo/scripts" "$repo/bin"
cp "$here/lint.sh" "$repo/scripts/lint.sh"
# Each pass is one line in $CALLS: its arguments. It prints `pass <first two args>` and exits as
# FAKE_FAIL says: a pass whose arguments contain FAKE_FAIL exits 1.
cat > "$repo/bin/pnpm" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$CALLS"
echo "pass $1 ${2:-}"
if [ -n "${FAKE_FAIL:-}" ] && [[ "$*" == *"$FAKE_FAIL"* ]]; then echo "red $FAKE_FAIL" >&2; exit 1; fi
exit 0
STUB
chmod +x "$repo/bin/pnpm"

run_lint() {
  : > "$T/calls"
  CALLS="$T/calls" PATH="$repo/bin:$PATH" "$repo/scripts/lint.sh" > "$T/out" 2> "$T/err"
  echo $? > "$T/rc"
}

eslint_line() {
  local group=$1 cache=$2
  shift 2
  echo "exec eslint $* --max-warnings 0 --no-warn-ignored --cache --cache-strategy content --cache-location $cache/$group.cache"
}

expected_calls() {
  local cache=$1
  echo "exec biome check ."
  eslint_line api-src "$cache" apps/api/src
  eslint_line api-test "$cache" apps/api/test
  eslint_line web "$cache" apps/web
  eslint_line remaining "$cache" . --ignore-pattern 'apps/api/src/**' \
    --ignore-pattern 'apps/api/test/**' --ignore-pattern 'apps/web/**'
  echo "lint:style"
  echo "lint:no-product-management"
  echo "lint:skills"
}

# ── green path ──
run_lint
if [ "$(cat "$T/rc")" = 0 ]; then pass 'green: exit 0'; else fail 'green: exit 0' "rc=$(cat "$T/rc") $(cat "$T/err")"; fi
want=$(expected_calls .check-all/lint-cache)
got=$(cat "$T/calls")
if [ "$got" = "$want" ]; then pass 'green: every pass, in order, with the warm caches'; else fail 'green: every pass, in order, with the warm caches' "$(diff <(echo "$want") <(echo "$got"))"; fi
want_out=$(printf '%s\n' 'pass exec biome' 'pass exec eslint' 'pass exec eslint' 'pass exec eslint' \
  'pass exec eslint' 'pass lint:style ' 'pass lint:no-product-management ' 'pass lint:skills ')
if [ "$(cat "$T/out")" = "$want_out" ] && [ ! -s "$T/err" ]; then
  pass 'green: prints only what the passes print'
else
  fail 'green: prints only what the passes print' "$(cat "$T/out" "$T/err")"
fi

# ── cold caches ──
: > "$T/calls"
mkdir -p "$T/tmp"
CALLS="$T/calls" PATH="$repo/bin:$PATH" TMPDIR="$T/tmp" ROGO_LINT_NO_CACHE=1 "$repo/scripts/lint.sh" > "$T/out" 2> "$T/err" < /dev/null
rc=$?
cold=$(grep -o -- '--cache-location [^ ]*' "$T/calls" | sed 's/--cache-location //; s#/[^/]*\.cache$##' | sort -u)
if [ "$rc" = 0 ] && [ "$(printf '%s\n' "$cold" | wc -l | tr -d ' ')" = 1 ] && [[ "$cold" == "$T/tmp/"rogo-eslint.* ]] && [ ! -e "$cold" ]; then
  pass 'cold: one disposable cache outside the checkout, removed after'
else
  fail 'cold: one disposable cache outside the checkout, removed after' "rc=$rc cache=$cold $(cat "$T/err")"
fi

# ── keep going after a red pass ──
red_case() {
  local label=$1 fail_on=$2 named=$3
  : > "$T/calls"
  CALLS="$T/calls" FAKE_FAIL="$fail_on" PATH="$repo/bin:$PATH" "$repo/scripts/lint.sh" > "$T/out" 2> "$T/err"
  local rc=$?
  local want got
  want=$(expected_calls .check-all/lint-cache)
  got=$(cat "$T/calls")
  if [ "$rc" = 1 ] && [ "$got" = "$want" ] && grep -q "^lint: 1 red pass(es): $named\$" "$T/err"; then
    pass "red $label: every pass still ran, exit 1 naming $named"
  else
    fail "red $label: every pass still ran, exit 1 naming $named" "rc=$rc $(diff <(echo "$want") <(echo "$got")) $(cat "$T/err")"
  fi
}
red_case biome 'biome check' biome
red_case eslint-group 'exec eslint apps/api/test' eslint:api-test
red_case last-lint 'lint:skills' lint:skills

: > "$T/calls"
CALLS="$T/calls" FAKE_FAIL='exec' PATH="$repo/bin:$PATH" "$repo/scripts/lint.sh" > "$T/out" 2> "$T/err"
rc=$?
if [ "$rc" = 1 ] && grep -q '^lint: 5 red pass(es): biome eslint:api-src eslint:api-test eslint:web eslint:remaining$' "$T/err"; then
  pass 'several red: all named, in order'
else
  fail 'several red: all named, in order' "rc=$rc $(cat "$T/err")"
fi

if [ "$fails" -gt 0 ]; then
  echo "$fails case(s) failed"
  exit 1
fi
echo "all lint.sh cases passed"
