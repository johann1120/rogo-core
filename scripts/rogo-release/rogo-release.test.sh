#!/usr/bin/env bash
# Tests for `rogo-release`'s step 5 — named production instances move with prod —
# and against the deploy lock: a deploy holding
# `_<env>/.deploy/lock` refuses the release's checkout moves — one
# `rogo: REFUSED` line, non-zero, no checkout moved — as the admin's
# `move-checkout.sh` refuses it.
#
#   scripts/rogo-release/rogo-release.test.sh
#
# Each case builds `$T/shyfox/rogo/` in a temp directory: a bare `origin.git`,
# the edit repo `_repos/rogo-mvp` on develop one commit ahead of main, and the
# deploy checkouts `_repos/rogo-mvp-prod` and `-develop` detached at main. No
# pnpm-lock.yaml, so no install runs; no `_<env>/box`, so no ssh. Part of
# the post-deploy `tests` suite (`scripts/test-deploy.sh --post-deploy`); no Docker, no network. The release's post-deploy status
# (_plans/post-deploy-bench.md 5.3) is read through ROGO_ADMIN, a stub here —
# never the box's own rogo-admin.

set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
RELEASE="$HERE/rogo-release"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/rogo-release-test.XXXXXX")"
trap 'rm -rf "$TMP_ROOT"' EXIT

# No case reaches the real admin: by default the post-deploy read finds no
# command at all; a case that wants one writes a stub (`admin_stub`).
export ROGO_ADMIN="$TMP_ROOT/no-rogo-admin"

PASS=0
FAIL=0
FAILED=()
T=""      # the current case's SOURCE_ROOT
P=""      # its product folder
OLD=""    # the commit the deploy checkouts start at (main)
NEW=""    # the commit the release ships (develop)
OUT=""
RC=0
CASE=""
CASE_OK=1

g() { git -c user.name=test -c user.email=test@example.invalid -c init.defaultBranch=main "$@"; }

begin() {
  CASE="$1"; CASE_OK=1
  T="$TMP_ROOT/case$((PASS + FAIL + 1))"
  P="$T/shyfox/rogo"
  mkdir -p "$P/_repos" "$P/_prod" "$P/_develop"
  g init -q --bare "$T/origin.git"
  local edit="$P/_repos/rogo-mvp"
  g clone -q "$T/origin.git" "$edit" 2>/dev/null
  printf 'one\n' >"$edit/file"
  g -C "$edit" add file
  g -C "$edit" commit -q -m one
  g -C "$edit" push -q origin HEAD:main HEAD:develop
  OLD="$(g -C "$edit" rev-parse HEAD)"
  local env
  for env in prod develop; do
    g clone -q "$T/origin.git" "$P/_repos/rogo-mvp-$env" 2>/dev/null
    g -C "$P/_repos/rogo-mvp-$env" checkout -q --detach "$OLD"
  done
  g -C "$edit" checkout -q -b develop origin/develop 2>/dev/null
  printf 'two\n' >>"$edit/file"
  g -C "$edit" commit -q -am two
  g -C "$edit" push -q origin develop
  NEW="$(g -C "$edit" rev-parse HEAD)"
}

lock() {  # lock <env> — a deploy holding that environment, by this test's pid
  mkdir -p "$P/_$1/.deploy/lock"
  printf '%s\n' "$$" >"$P/_$1/.deploy/lock/pid"
}

run_release() {
  OUT="$(SOURCE_ROOT="$T" "$RELEASE" shyfox/rogo "$@" 2>&1)"
  RC=$?
}

fail() { CASE_OK=0; printf '    FAIL: %s\n' "$*"; }
expect_rc()      { [ "$RC" -eq "$1" ] || fail "exit $RC, expected $1"; }
expect_out()     { grep -qF -- "$1" <<<"$OUT" || fail "output lacks: $1"; }
expect_not_out() { ! grep -qF -- "$1" <<<"$OUT" || fail "output has: $1"; }
expect_at()      {  # expect_at <env> <sha>
  local head; head="$(git -C "$P/_repos/rogo-mvp-$1" rev-parse HEAD)"
  [ "$head" = "$2" ] || fail "rogo-mvp-$1 is at ${head:0:7}, expected ${2:0:7}"
}
expect_refused() {  # exactly one `rogo: REFUSED` line, and it says <text>
  local n; n="$(grep -c '^rogo: REFUSED ' <<<"$OUT")"
  [ "$n" -eq 1 ] || fail "$n 'rogo: REFUSED' lines, expected exactly 1"
  grep '^rogo: REFUSED ' <<<"$OUT" | grep -qF -- "$1" || fail "the REFUSED line does not say: $1"
}

end() {
  if [ "$CASE_OK" -eq 1 ]; then
    PASS=$((PASS + 1)); printf 'ok   %s\n' "$CASE"
  else
    FAIL=$((FAIL + 1)); FAILED+=("$CASE"); printf 'FAIL %s\n' "$CASE"
    printf '%s\n' "$OUT" | sed 's/^/    | /'
  fi
}

# ── cases ──────────────────────────────────────────────────────────────────────

begin "no lock: both deploy checkouts move to the released commit"
run_release
expect_rc 0
expect_out "── PASS"
expect_not_out "rogo: REFUSED"
expect_at prod "$NEW"
expect_at develop "$NEW"
end

begin "a service's running checkout beside the prod checkout is skipped (R7)"
# rogo-admin's shape: `_repos/<svc>-prod` with `_prod/services/<svc>/` is the
# checkout a service runs from, never the prod deploy checkout.
g clone -q "$T/origin.git" "$P/_repos/svc-prod" 2>/dev/null
mkdir -p "$P/_prod/services/svc"
svc_head="$(g -C "$P/_repos/svc-prod" rev-parse HEAD)"
run_release
expect_rc 0
expect_out "── PASS"
expect_not_out "two prod checkouts"
expect_at prod "$NEW"
[ "$(g -C "$P/_repos/svc-prod" rev-parse HEAD)" = "$svc_head" ] || fail "svc-prod was moved"
end

begin "two prod checkouts, neither a service's: refused"
g clone -q "$T/origin.git" "$P/_repos/svc-prod" 2>/dev/null
run_release
expect_rc 1
expect_out "two prod checkouts in $P/_repos — a product has exactly one"
expect_at prod "$OLD"
end

begin "prod locked: refused once, no checkout moved, the lock left alone"
lock prod
run_release
expect_rc 1
expect_refused "shyfox/rogo prod is locked by a deploy (pid $$, $P/_prod/.deploy/lock) — no deploy checkout was moved"
expect_out "── FAILED at 5/5: deploy checkouts"
expect_at prod "$OLD"
expect_at develop "$OLD"
[ "$(cat "$P/_prod/.deploy/lock/pid" 2>/dev/null)" = "$$" ] || fail "the lock was taken or removed"
end

begin "develop locked: refused before prod moves too"
lock develop
run_release
expect_rc 1
expect_refused "shyfox/rogo develop is locked by a deploy"
expect_at prod "$OLD"
expect_at develop "$OLD"
end

begin "a dry run with a lock says what it found and moves nothing"
lock prod
run_release --dry-run
expect_rc 0
expect_out "dry run: $P/_prod/.deploy/lock is held (pid $$) — a real release would be refused"
expect_not_out "rogo: REFUSED"
expect_at prod "$OLD"
expect_at develop "$OLD"
end

begin "_prod/box: a lock on that box refuses its move, once"
# "That box" is a copy of the product folder; the ssh stub runs the remote
# script locally with the product folder's path rewritten to the copy's.
R="$T/farbox/shyfox/rogo"
mkdir -p "$(dirname "$R")" "$T/bin"
cp -R "$P" "$R"
printf 'farbox\n' >"$P/_prod/box"
mkdir -p "$R/_prod/.deploy/lock"
printf '4242\n' >"$R/_prod/.deploy/lock/pid"
cat >"$T/bin/ssh" <<EOF
#!/usr/bin/env bash
shift
from='$P' to='$R' args=()
for a in "\$@"; do args+=("\${a//"\$from"/"\$to"}"); done
exec "\${args[@]}"
EOF
chmod +x "$T/bin/ssh"
OUT="$(PATH="$T/bin:$PATH" SOURCE_ROOT="$T" "$RELEASE" shyfox/rogo 2>&1)"; RC=$?
expect_rc 1
expect_refused "prod on $(hostname -s) is locked by a deploy (pid 4242, $R/_prod/.deploy/lock) — its checkout was not moved"
head="$(git -C "$R/_repos/rogo-mvp-prod" rev-parse HEAD)"
[ "$head" = "$OLD" ] || fail "farbox's rogo-mvp-prod moved to ${head:0:7}"
end

begin "--no-checkout moves no checkout, so a lock does not refuse it"
lock prod
run_release --no-checkout
expect_rc 0
expect_out "── PASS"
expect_not_out "rogo: REFUSED"
expect_at prod "$OLD"
end

# ── named instances (_plans/deploy-instances.md 1.3) ──

named() {  # named <name> <ROGO_ENV or empty> — `_<name>/` with a deploy checkout at main
  mkdir -p "$P/_$1"
  [ -z "$2" ] || printf 'ROGO_ENV=%s\n' "$2" >"$P/_$1/.env"
  g clone -q "$T/origin.git" "$P/_repos/rogo-mvp-$1" 2>/dev/null
  g -C "$P/_repos/rogo-mvp-$1" checkout -q --detach "$OLD"
}

begin "a named production instance (ROGO_ENV=prod) moves with prod"
named prod-2 prod
run_release
expect_rc 0
expect_out "named:    prod-2"
expect_at prod "$NEW"
expect_at prod-2 "$NEW"
expect_out "rogo-deploy shyfox/rogo prod-2"
end

begin "a named instance locked by a deploy refuses the release before any checkout moves"
named prod-2 prod
lock prod-2
run_release
expect_rc 1
expect_refused "shyfox/rogo prod-2 is locked by a deploy"
expect_at prod "$OLD"
expect_at prod-2 "$OLD"
end

begin "a folder of no production role is said and left where it is"
named staging ""
run_release
expect_rc 0
expect_out "not moved: staging (ROGO_ENV=unset)"
expect_at prod "$NEW"
expect_at staging "$OLD"
end

begin "_repos/*-eu-prod beside _eu-prod/ is eu-prod's checkout, not a second prod one"
named eu-prod prod
run_release
expect_rc 0
expect_not_out "two prod checkouts"
expect_out "prod:     $P/_repos/rogo-mvp-prod"
expect_at prod "$NEW"
expect_at eu-prod "$NEW"
end

# ── the release's post-deploy status (_plans/post-deploy-bench.md 5.3) ──

admin_stub() {  # admin_stub <first line> — a rogo-admin that records its argv and prints the line
  mkdir -p "$T/bin"
  {
    printf '#!/usr/bin/env bash\n'
    printf 'printf "%%s\\n" "$*" >>%q\n' "$T/admin-calls"
    printf 'printf "%%s\\n" %q\n' "$1"
    printf 'printf "  design attempt 1 ...\\n"\n'
  } >"$T/bin/rogo-admin-stub"
  chmod +x "$T/bin/rogo-admin-stub"
}

begin "post-deploy: the admin's line for the released SHA, before anything is pushed"
admin_stub "post-deploy: green for ${NEW:0:7} · 2026-11-08 · two (build b-1)"
OUT="$(ROGO_ADMIN="$T/bin/rogo-admin-stub" SOURCE_ROOT="$T" "$RELEASE" shyfox/rogo 2>&1)"; RC=$?
expect_rc 0
expect_out "rogo-release: post-deploy: green for ${NEW:0:7} · 2026-11-08 · two (build b-1)"
expect_not_out "not green"
[ "$(cat "$T/admin-calls")" = "post-deploy show $NEW" ] || fail "rogo-admin was asked: $(cat "$T/admin-calls")"
before="$(grep -n 'post-deploy: green' <<<"$OUT" | cut -d: -f1)"
push="$(grep -n '── 2/5' <<<"$OUT" | cut -d: -f1)"
[ "${before:-0}" -gt 0 ] && [ "$before" -lt "${push:-0}" ] || fail "the post-deploy line is not before step 2"
end

begin "post-deploy not green: said, with what it means, and the release still goes"
admin_stub "post-deploy: red for ${NEW:0:7} · 2026-11-08 · two (build b-1)"
OUT="$(ROGO_ADMIN="$T/bin/rogo-admin-stub" SOURCE_ROOT="$T" "$RELEASE" shyfox/rogo 2>&1)"; RC=$?
expect_rc 0
expect_out "rogo-release: post-deploy: red for ${NEW:0:7}"
expect_out "not green — a deploy to an instance requiring green (rogo-admin instance list) refuses this build"
expect_out "── PASS"
expect_at prod "$NEW"
end

begin "post-deploy: no rogo-admin, or one that says nothing, is unknown; a dry run reads it too"
run_release --dry-run
expect_rc 0
expect_out "rogo-release: post-deploy: unknown — $TMP_ROOT/no-rogo-admin is not on PATH"
mkdir -p "$T/bin"
printf '#!/usr/bin/env bash\nexit 1\n' >"$T/bin/silent-admin"
chmod +x "$T/bin/silent-admin"
OUT="$(ROGO_ADMIN="$T/bin/silent-admin" SOURCE_ROOT="$T" "$RELEASE" shyfox/rogo --dry-run 2>&1)"; RC=$?
expect_rc 0
expect_out "rogo-release: post-deploy: unknown — $T/bin/silent-admin post-deploy show ${NEW:0:7} answered nothing"
end

begin "the output, line by line (golden; post-deploy-bench B.2 — 5.3 added the post-deploy line)"
admin_stub "post-deploy: green for ${NEW:0:7} · 2026-11-08 · two (build b-1)"
OUT="$(ROGO_ADMIN="$T/bin/rogo-admin-stub" SOURCE_ROOT="$T" "$RELEASE" shyfox/rogo 2>&1)"; RC=$?
expect_rc 0
got="$(sed -e "s|$P|<P>|g" -e "s|$T|<T>|g" -e "s|${NEW:0:7}|<new>|g" -e "s|${OLD:0:7}|<old>|g" <<<"$OUT")"
want="$(cat <<'GOLDEN'
rogo-release: product:  shyfox/rogo
rogo-release: edit:     <P>/_repos/rogo-mvp
rogo-release: prod:     <P>/_repos/rogo-mvp-prod
rogo-release: develop:  <P>/_repos/rogo-mvp-develop
rogo-release: named:    (none)

rogo-release: ── 1/5: develop is pushed
rogo-release: develop = origin/develop = <new>
rogo-release: shipping to main:
    <new> two
rogo-release: post-deploy: green for <new> · 2026-11-08 · two (build b-1)

rogo-release: ── 2/5: push develop -> origin/main
To <T>/origin.git
   <old>..<new>  develop -> main

rogo-release: ── 3/5: local main
rogo-release: local main -> <new>

rogo-release: ── 4/5: Rogo's clone
rogo-release: no Rogo clone at <P>/_repos/rogo-mvp.git — Rogo makes it on the first change request

rogo-release: ── 5/5: deploy checkouts
rogo-release: rogo-mvp-prod: <old> -> <new>
rogo-release: rogo-mvp-develop: <old> -> <new>

rogo-release: ── PASS
rogo-release: released <new>
rogo-release: changed: origin/main <old> -> <new>; local main -> <new>; rogo-mvp-prod -> <new>; rogo-mvp-develop -> <new>
rogo-release: next: rogo-deploy shyfox/rogo (and rogo-deploy shyfox/rogo develop)
GOLDEN
)"
[ "$got" = "$want" ] || fail "the output differs from the golden:
$(diff <(printf '%s\n' "$want") <(printf '%s\n' "$got"))"
end

# ── result ─────────────────────────────────────────────────────────────────────

printf '\n%d passed, %d failed\n' "$PASS" "$FAIL"
if [ "$FAIL" -gt 0 ]; then
  printf 'failed: %s\n' "${FAILED[@]}"
  exit 1
fi
