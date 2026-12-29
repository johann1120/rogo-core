#!/usr/bin/env bash
# Tests for `scripts/deploy`'s pre-deploy dump retention (prune_dumps,
# _plans/box-disk-maintenance.md 6.1) and its forwarding to another box
# (`_<env>/box`, `--box`), against a product folder built in a temp directory —
# never a real checkout, never docker, never a real ssh.
#
#   scripts/deploy.test.sh
#
# Each case builds `$T/shyfox/rogo/` the way a box has it: `_repos/rogo-prod/`, a
# git checkout whose commit carries a `_rogo/deploy.sh` of no-op hooks, and
# `_prod/` with its `.env` (mode 600, no DEPLOY_DUMP_SERVICE, so no dump is
# taken) and `backups/` of fake dumps with chosen mtimes. Then it runs the real
# script with SOURCE_ROOT pointed at `$T` and `--sha` at that commit, and looks
# at what is left in `backups/`. Exit 0 when every case passes.
#
# The later cases run a whole release through the REAL `_rogo/deploy.sh` with
# docker, curl and pnpm stubbed on PATH, and compare the commands it hands the
# box with the golden files in `scripts/deploy.test.expected/` — see "a whole
# release" below — then prove Phase 6 of
# _plans/central-admin/image-registry-and-builder.md and 1.3/1.4 of
# _plans/deploy-instances.md through the same stubs: the admin's handed-over
# images and the check skipped, every fallback, no request to the admin, the
# image prune, one `rogo: REFUSED` line per refusal, the deploy lock, and named
# instances (`_prod-2/`) — their own project and ports, their refusals, and their
# rollback to a recipe from before named instances existed.
# Part of the post-deploy `tests` suite (`scripts/test-deploy.sh --post-deploy`); no Docker, no network.

set -uo pipefail

# What the admin hands a box's deploy (its instance, its images) must not reach these cases from
# the shell that runs them: a gate run on a box has them exported, and each case sets its own.
unset ROGO_INSTANCE_ID ROGO_INSTANCE_NAME ROGO_API_IMAGE_REF ROGO_WEB_IMAGE_REF ROGO_API_IMAGE_ID ROGO_WEB_IMAGE_ID
# Nor what the recipe reads from the deployer's shell before `.env` (`box_key`), or compose's
# own pin: a deploy's `pnpm check` runs inside the recipe, so on a named instance (mac04)
# ROGO_PROJECT=rogo-prod-mac04 would reach every case and every golden log would differ.
unset ROGO_PROJECT ROGO_API_ORIGIN ROGO_WEB_ORIGIN_LOCAL ROGO_LOKI_URL \
  COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_ENV_FILES
for __v in $(compgen -v PROD_ | grep -E '^PROD_[A-Z0-9_]+_PORT$' || true); do unset "$__v"; done
unset __v
# The boxes the cases forward to are named so no real machine is one of them: a box named as
# the host running the tests is that host, and `scripts/deploy` would run there instead.

HERE="$(cd "$(dirname "$0")" && pwd)"
DEPLOY="$HERE/deploy"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/deploy-test.XXXXXX")"
trap 'rm -rf "$TMP_ROOT"' EXIT

PASS=0
FAIL=0
FAILED=()
T=""        # the current case's SOURCE_ROOT
BACKUPS=""  # its _prod/backups
SHA=""      # the fixture checkout's commit
OUT=""      # the last run's stdout + stderr
RC=0
CASE=""
CASE_OK=1

# ── fixture ────────────────────────────────────────────────────────────────────

begin() {
  CASE="$1"; CASE_OK=1
  T="$TMP_ROOT/case$((PASS + FAIL + 1))"
  local repo="$T/shyfox/rogo/_repos/rogo-prod" env_dir="$T/shyfox/rogo/_prod"
  mkdir -p "$repo/_rogo" "$env_dir/backups"
  BACKUPS="$env_dir/backups"
  cat >"$repo/_rogo/deploy.sh" <<'EOF'
preflight() { :; }
build()     { :; }
migrate()   { :; }
up()        { :; }
# A case that wants verify to fail leaves this file in the environment folder.
verify()    { [ ! -e "$ENV_DIR/verify-fails" ]; }
EOF
  git -C "$repo" init -q
  git -C "$repo" -c user.name=test -c user.email=test@example.invalid add _rogo/deploy.sh
  git -C "$repo" -c user.name=test -c user.email=test@example.invalid commit -q -m fixture
  SHA="$(git -C "$repo" rev-parse HEAD)"
  printf 'PUBLIC_HOST=test.invalid\n' >"$env_dir/.env"
  chmod 600 "$env_dir/.env"
}

env_line() { printf '%s\n' "$1" >>"$T/shyfox/rogo/_prod/.env"; }

# dumps <n> — n fake pre-deploy dumps; dump i is i days old. Their names are
# shuffled against their age (i*7 mod 13 — a permutation of 1..12 that is
# neither ascending nor descending), as SHAs are: a prune that went by name in
# either direction would keep the wrong ones.
dumps() {
  local i name now; now="$(date -u +%s)"
  for ((i = 1; i <= $1; i++)); do
    name="$(dump_name "$i")"
    printf 'dump %d\n' "$i" >"$BACKUPS/$name"
    # BSD date takes -r <epoch>, GNU date takes -d @<epoch>.
    touch -t "$(date -u -r "$((now - i * 86400))" +%Y%m%d%H%M 2>/dev/null \
      || date -u -d "@$((now - i * 86400))" +%Y%m%d%H%M)" "$BACKUPS/$name"
  done
}
dump_name() { printf 'pre-deploy-%02dffffff.dump' "$(( ($1 * 7) % 13 ))"; }

run_deploy() {
  OUT="$(SOURCE_ROOT="$T" "$DEPLOY" shyfox/rogo --sha "$SHA" --no-check "$@" 2>&1)"
  RC=$?
}

# ── assertions ─────────────────────────────────────────────────────────────────

fail() { CASE_OK=0; printf '    FAIL: %s\n' "$*"; }
expect_rc()       { [ "$RC" -eq "$1" ] || fail "exit $RC, expected $1"; }
expect_out()      { grep -qF -- "$1" <<<"$OUT" || fail "output lacks: $1"; }
expect_not_out()  { ! grep -qF -- "$1" <<<"$OUT" || fail "output has: $1"; }
expect_present()  { [ -e "$BACKUPS/$1" ] || fail "$1 was removed"; }
expect_absent()   { [ ! -e "$BACKUPS/$1" ] || fail "$1 is still there"; }
expect_count()    {
  local n; n="$(find "$BACKUPS" -name 'pre-deploy-*.dump' | wc -l | tr -d ' ')"
  [ "$n" -eq "$1" ] || fail "$n pre-deploy dumps left, expected $1"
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

export ROGO_INSTANCE_ID=i-test ROGO_INSTANCE_NAME=test-instance

begin "default keeps the newest 3 by mtime, not by name, and leaves other dumps alone"
dumps 12
printf 'daily\n' >"$BACKUPS/rogo-2026-10-01.dump"
touch -t 202001010000 "$BACKUPS/rogo-2026-10-01.dump"
run_deploy
expect_rc 0
expect_count 3
for i in 1 2 3; do expect_present "$(dump_name "$i")"; done
expect_absent "$(dump_name 4)"
expect_absent "$(dump_name 12)"
expect_present rogo-2026-10-01.dump
expect_out "dumps: keep   $(dump_name 1)"
expect_out "dumps: remove $(dump_name 12)"
expect_out "dumps: kept 3, removed 9 (newest 3 kept)"
expect_out "PASS"
end

begin "DEPLOY_DUMP_KEEP from the env file"
dumps 6
env_line DEPLOY_DUMP_KEEP=3
run_deploy
expect_rc 0
expect_count 3
for i in 1 2 3; do expect_present "$(dump_name "$i")"; done
for i in 4 5 6; do expect_absent "$(dump_name "$i")"; done
expect_out "dumps: kept 3, removed 3 (newest 3 kept)"
end

begin "the last DEPLOY_DUMP_KEEP line wins, as for every key"
dumps 6
env_line DEPLOY_DUMP_KEEP=2
env_line DEPLOY_DUMP_KEEP=4
run_deploy
expect_count 4
end

begin "DEPLOY_DUMP_KEEP=1 is clamped to 2"
dumps 5
env_line DEPLOY_DUMP_KEEP=1
run_deploy
expect_rc 0
expect_count 2
expect_present "$(dump_name 1)"
expect_present "$(dump_name 2)"
expect_out "DEPLOY_DUMP_KEEP=1 is below 2 — keeping 2"
expect_out "dumps: kept 2, removed 3 (newest 2 kept)"
end

begin "DEPLOY_DUMP_KEEP=0 is clamped to 2"
dumps 4
env_line DEPLOY_DUMP_KEEP=0
run_deploy
expect_count 2
expect_out "is below 2 — keeping 2"
end

begin "a DEPLOY_DUMP_KEEP that is not a whole number keeps 3"
dumps 11
env_line DEPLOY_DUMP_KEEP=-3
run_deploy
expect_rc 0
expect_count 3
expect_out "is not a whole number — keeping 3"
end

begin "fewer dumps than N: nothing removed, and it says so"
dumps 3
run_deploy
expect_rc 0
expect_count 3
expect_out "dumps: kept 3, removed 0 (newest 3 kept)"
expect_not_out "dumps: remove"
end

begin "no dumps at all"
run_deploy
expect_rc 0
expect_out "dumps: kept 0, removed 0 (newest 3 kept)"
end

begin "no backups folder"
rmdir "$BACKUPS"
run_deploy
expect_rc 0
expect_out "nothing to prune"
expect_out "PASS"
end

begin "dry run lists what it would remove and removes nothing"
dumps 12
run_deploy --dry-run
expect_rc 0
expect_count 12
expect_out "dumps: remove $(dump_name 11)"
expect_out "would run: rm -f $BACKUPS/$(dump_name 12)"
expect_out "dumps: would keep 3, would remove 9 (newest 3 kept)"
end

begin "a failed verify prunes nothing"
dumps 12
touch "$T/shyfox/rogo/_prod/verify-fails"
run_deploy
expect_rc 1
expect_count 12
expect_not_out "dumps:"
end

# ── another box: `_<env>/box` and `--box` ───────────────────────────────────────
#
# `ssh` is a stub on PATH that prints what it was asked to run, so nothing leaves
# the machine. A forwarded command never touches this box's backups.

remote_path='PATH=$HOME/bin:$HOME/.orbstack/bin:/opt/homebrew/opt/node@24/bin:/opt/homebrew/bin:$PATH'
stub_ssh() {
  mkdir -p "$T/bin"
  printf '#!/bin/sh\necho "SSH $*"\n' >"$T/bin/ssh"
  chmod +x "$T/bin/ssh"
}
run_deploy_stubbed() {
  OUT="$(PATH="$T/bin:$PATH" SOURCE_ROOT="$T" "$DEPLOY" "$@" 2>&1)"
  RC=$?
}

begin "_prod/box forwards a plain deploy to that box, with its flags"
stub_ssh
dumps 12
printf 'box-a.invalid\n' >"$T/shyfox/rogo/_prod/box"
run_deploy_stubbed shyfox/rogo --sha abc123 --force
expect_rc 0
expect_out "shyfox/rogo prod runs on box-a.invalid"
expect_out "SSH box-a.invalid env $remote_path ROGO_INSTANCE_ID=i-test ROGO_INSTANCE_NAME=test-instance rogo-deploy deploy shyfox/rogo prod --sha abc123 --force"
expect_count 12
expect_not_out "PASS"
end

begin "_prod/box forwards status too"
stub_ssh
printf 'box-a.invalid\n' >"$T/shyfox/rogo/_prod/box"
ROGO_INSTANCE_ID= ROGO_INSTANCE_NAME= run_deploy_stubbed status shyfox/rogo
expect_rc 0
expect_out "SSH box-a.invalid env $remote_path rogo-deploy status shyfox/rogo prod"
end

begin "_develop/box forwards develop to that box"
stub_ssh
mkdir -p "$T/shyfox/rogo/_develop"
printf 'box-b.invalid\n' >"$T/shyfox/rogo/_develop/box"
run_deploy_stubbed shyfox/rogo develop --force
expect_rc 0
expect_out "shyfox/rogo develop runs on box-b.invalid"
expect_out "SSH box-b.invalid env $remote_path ROGO_INSTANCE_ID=i-test ROGO_INSTANCE_NAME=test-instance rogo-deploy deploy shyfox/rogo develop --force"
end

begin "an explicit --box wins over _prod/box"
stub_ssh
printf 'box-a.invalid\n' >"$T/shyfox/rogo/_prod/box"
run_deploy_stubbed shyfox/rogo --box box-b.invalid
expect_rc 0
expect_out "SSH box-b.invalid env $remote_path ROGO_INSTANCE_ID=i-test ROGO_INSTANCE_NAME=test-instance rogo-deploy deploy shyfox/rogo prod"
expect_not_out "runs on box-a.invalid"
end

begin "an empty _prod/box refuses"
stub_ssh
: >"$T/shyfox/rogo/_prod/box"
run_deploy_stubbed shyfox/rogo
expect_rc 1
expect_out "is empty"
expect_not_out "SSH"
end

begin "a _prod/box naming this box deploys here"
stub_ssh
dumps 1
hostname -s >"$T/shyfox/rogo/_prod/box"
PATH="$T/bin:$PATH" run_deploy
expect_rc 0
expect_out "PASS"
expect_not_out "SSH"
expect_not_out "runs on"
end

begin "no _prod/box deploys here"
dumps 1
run_deploy
expect_rc 0
expect_not_out "runs on"
expect_out "PASS"
end

# ── a whole release: the command sequence, against golden files ─────────────────
#
# _plans/central-admin/image-registry-and-builder.md 6.0. The cases above run a
# no-op recipe; these run the REAL `_rogo/deploy.sh` — copied from this working
# tree into the fixture's commit with the files it reads at the deployed SHA —
# and record every command the deployer and the recipe hand to the box:
#
#   docker (and `docker compose`), curl, pnpm   stubs on PATH: append their argv to
#                                               a log, exit 0, and print what the
#                                               recipe parses (ps, inspect, psql's
#                                               in-flight count, the auth status)
#   git                                         a recording pass-through to the
#                                               real git — `scripts/deploy` needs a
#                                               real one for its worktrees, SHAs and
#                                               `git show`s, so it is logged, never
#                                               faked
#
# The fixture's recipe gets a trailer that writes `== <hook>` into the log as each
# hook starts, so the log reads preflight → build → (the deployer's dump) →
# migrate → up → verify; after the run the test appends the record and the builds
# left. Temp paths and SHAs are normalised (`$ROOT`, `<sha>`, `<prev>`, `<old>`).
# Each case compares its log with `scripts/deploy.test.expected/<case>.txt`,
# exactly, in order, and prints the diff when they differ.
#
# A change that means to alter the sequence rewrites the golden files:
#
#   DEPLOY_TEST_UPDATE=1 scripts/deploy.test.sh
#
# and then lists every difference it meant below, so the diff of the golden files
# in that commit has nothing on it the list does not explain.
#
# Deliberate differences from the 6.0 baseline (today's `preflight → build → up`),
# made by Phase 6 (6.1-6.8) and nothing else in prod.txt, prod-no-check.txt and
# develop.txt:
#   - The images are `rogo-api:<sha>` / `rogo-web:<sha>` (docker-compose.prod.yml,
#     docker-compose.develop.yml) instead of `<project>-api:latest` and an unnamed
#     web image (docker-compose.yml:339). Compose names them, so no command line
#     changes for it; it shows as `images:` after `== recorded` — the record now
#     lists what the stub daemon holds, newest first.
#   - `images_resolve` runs first in preflight, before the gate. With no image
#     refs handed over in these three cases it runs no command, only prints its one
#     WARNING line; prod-admin.txt and develop-admin.txt are its full path.
#     _plans/deploy-instances.md 1.4 changed those two files, and only those: the
#     admin's agent pulls the images before the deploy and hands their refs over,
#     so the recipe's admin request, registry probe, pulls and tags are gone and
#     what is left is the two `RepoDigests` inspects that prove the handed-over
#     digests → `pnpm check` skipped (the daemon holds one row per image now).
#   - build() asks first: `docker image inspect -f '{{.Id}}' rogo-api:<sha>` (and
#     rogo-web's when the api's is there), as preflight does before anything else; one
#     missing refuses the deploy — no deploy ever runs `docker compose build`.
#   - `up`'s stack line carries `--no-build`.
#   - `== prune` after the record: the recipe's prune() lists the
#     `rogo.image=rogo` images (`docker images --no-trunc --filter …`), and in
#     these three cases keeps them all (both are recorded SHAs).
#   - Not in any golden file: the lock (`_<env>/.deploy/lock`, mkdir and a pid
#     file, no command) and the `rogo: REFUSED` lines (output, not commands).
#   - `-u node` on every `exec` into an api / worker container (the webhook check, stack-verify's
#     worker and api probes): the production api image starts as root and drops to `node` in
#     its entrypoint (image-oriented-deploy.md Phase 3), so an exec without `-u` would be root.
#   - verify's model-uses check (_plans/dispatcher-keeps-work-moving.md 1.6), in every golden file:
#     one `docker compose exec -T -u node -e NODE_OPTIONS= <api> pnpm --filter @rogo/api exec tsx
#     scripts/check-model-uses.ts` after the auth probe.

REAL_GIT="$(command -v git)"
REPO_ROOT="$(cd "$HERE/.." && pwd)"
GOLDEN_DIR="$HERE/deploy.test.expected"
# What the fixture commit carries, from this working tree: the recipe, the files
# its preflight reads at the deployed SHA (`.env.prod.example`, version.ts), the
# compose files it names, the verify script it runs, and the .gitignore that
# keeps the deployer's own `.deploy/` from making the checkout dirty.
RELEASE_FILES=(
  _rogo/deploy.sh
  .env.prod.example
  .gitignore
  docker-compose.yml
  docker-compose.prod.yml
  docker-compose.develop.yml
  scripts/stack-verify.sh
  apps/api/src/change-requests/infrastructure/temporal/workflows/version.ts
)
OLD=""   # an older deploy, still in builds/ — the prune removes it
PREV=""  # the deploy recorded as current before this one
STUB_LOG=""
ENV_NAME=""
RUN_ENV=()   # KEY=value pairs a release case runs the deployer with (run_command)

fixture_commit() {  # fixture_commit <repo> <message>
  git -C "$1" -c user.name=test -c user.email=test@example.invalid add -f -A
  git -C "$1" -c user.name=test -c user.email=test@example.invalid commit -q -m "$2"
  git -C "$1" rev-parse HEAD
}

# begin_release <env> <case> [<tweak>] — `$T/shyfox/rogo/` as a box has it after
# two earlier deploys: the checkout `_repos/rogo-mvp-<env>` at the commit being
# deployed (clean, so the full gate passes), `.deploy/current` = <prev> and
# `previous` = <old>, both builds still in `_<env>/builds/`, and `_<env>/.env`
# carrying every key `.env.prod.example` asks for plus the environment's own.
# <tweak>, a function, runs in the checkout before the new commit is made: what
# the new SHA changes against <prev> (a version bump, a temporal file, …).
place_release_files() {
  local f
  for f in "${RELEASE_FILES[@]}"; do
    mkdir -p "$1/$(dirname "$f")"
    cp "$REPO_ROOT/$f" "$1/$f"
  done
  if [ "${2:-}" = fixed-port ]; then
    sed 's/${PROD_PROXY_PORT:-19500}/8080/g' "$1/docker-compose.prod.yml" >"$1/fixed.yml"
    mv "$1/fixed.yml" "$1/docker-compose.prod.yml"
  fi
  cat >>"$1/_rogo/deploy.sh" <<'EOF'

# ── deploy.test.sh: hook markers (the fixture's copy only, never the repo's) ──
for __hook in preflight build migrate up verify prune; do
  declare -F "$__hook" >/dev/null || continue
  eval "__test_real_$__hook() $(declare -f "$__hook" | tail -n +2)"
  eval "$__hook() { printf '== %s\n' $__hook >>\"\$STUB_LOG\"; __test_real_$__hook \"\$@\"; }"
done
unset __hook
EOF
}

PREV_FROM=""
INSTANCE_ENV=""
begin_release() {
  ENV_NAME="$1"; begin "$2"; RUN_ENV=()
  rm -rf "$T"
  local product="$T/shyfox/rogo-core"
  local repo="$product/_repos/rogo-core-$ENV_NAME" env_dir="$product/_$ENV_NAME"
  mkdir -p "$repo" "$env_dir/backups" "$T/bin" "$T/stub"
  place_release_files "$repo"
  git -C "$repo" init -q
  OLD="$(fixture_commit "$repo" old)"
  [ -z "$PREV_FROM" ] || place_release_files "$repo" "$PREV_FROM"
  printf 'prev\n' >"$repo/release.txt"; PREV="$(fixture_commit "$repo" prev)"
  [ -z "$PREV_FROM" ] || place_release_files "$repo"
  printf 'new\n' >"$repo/release.txt"
  [ -z "${3:-}" ] || ( cd "$repo" && "$3" )
  SHA="$(fixture_commit "$repo" new)"
  git -C "$repo" worktree add -q --detach "$env_dir/builds/$OLD" "$OLD"
  git -C "$repo" worktree add -q --detach "$env_dir/builds/$PREV" "$PREV"
  mkdir -p "$repo/.deploy"
  printf 'SHA_CURRENT=%s\nAT=2026-10-01T00:00:00Z\n' "$PREV" >"$repo/.deploy/current"
  printf 'SHA_CURRENT=%s\nAT=2026-09-01T00:00:00Z\n' "$OLD" >"$repo/.deploy/previous"

  sed '/^ROGO_PROJECT=/d' "$REPO_ROOT/.env.prod.example" >"$env_dir/.env"
  if [ "$ENV_NAME" = prod ]; then
    cat >>"$env_dir/.env" <<'EOF'
ROGO_PROJECT=rogo-core-prod
PUBLIC_HOST=https://box.test.invalid:4443
ROGO_DOCKER_GID=984
DEPLOY_DUMP_SERVICE=postgres
DEPLOY_DUMP_USER=rogo
DEPLOY_DUMP_DB=rogo
EOF
  elif [ "$ENV_NAME" = develop ]; then
    cat >>"$env_dir/.env" <<'EOF'
ROGO_PROJECT=rogo-core-develop
PUBLIC_HOST=https://box.test.invalid:6443
DEVELOP_ORIGIN=https://box.test.invalid:6443
DEV_GRAFANA_URL=https://box.test.invalid:13505
SHARED_COMPOSE_PROJECT=rogo-core-local
ROGO_CR_SEEDS=/seeds
DEPLOY_GUARDS=off
ROGO_DOCKER_GID=984
EOF
  else
    printf '%s\n' "$INSTANCE_ENV" >>"$env_dir/.env"
  fi
  chmod 600 "$env_dir/.env"
  STUB_LOG="$T/stub/commands.log"
  stub_release_tools
  on_box "$SHA"
}

image_row() { printf '%s\t%s\t%s\n' "$1" "$2" "${3:-}" >>"$T/stub/images.tsv"; }  # oldest last
on_box() {  # on_box <sha> — both its images are on the box, handed over by nobody
  image_row "sha256:built-web-$1" "rogo-core-web:$1"
  image_row "sha256:built-api-$1" "rogo-core-api:$1"
}
no_images() { : >"$T/stub/images.tsv"; }

stub_release_tools() {
  # Shared by every stub: quote an argument only when it needs it, and say when
  # the compose pin (project, files, env files) differs from the last compose call.
  cat >"$T/stub/lib.sh" <<'EOF'
stub_q() {
  case "$1" in
    ''|*[!A-Za-z0-9_@%+=:,./-]*)
      case "$1" in *"'"*) printf '"%s"' "$1" ;; *) printf "'%s'" "$1" ;; esac ;;
    *) printf '%s' "$1" ;;
  esac
}
stub_log() {
  local line="" a
  for a in "$@"; do line="$line $(stub_q "$a")"; done
  printf '%s\n' "${line# }" >>"$STUB_LOG"
}
stub_compose_env() {
  local ctx
  ctx="$(printf '  COMPOSE_PROJECT_NAME=%s\n  COMPOSE_FILE=%s\n  COMPOSE_ENV_FILES=%s' \
    "${COMPOSE_PROJECT_NAME:-}" "${COMPOSE_FILE:-}" "${COMPOSE_ENV_FILES:-}")"
  [ "$ctx" = "$(cat "$STUB_DIR/compose-env" 2>/dev/null)" ] && return 0
  printf '%s' "$ctx" >"$STUB_DIR/compose-env"
  printf -- '-- compose pin\n%s\n' "$ctx" >>"$STUB_LOG"
}
EOF
  # docker keeps a small image store, `$STUB_DIR/images.tsv` — one row per
  # reference, newest first: `<id> TAB <ref> TAB <repo digests, comma-separated>`
  # — so `image inspect`, `pull`, `tag`, `images`, `image rm` and a compose
  # build agree with each other the way a daemon's would. A case seeds rows
  # with `image_row`. Knobs, as files in $STUB_DIR: `missing-<svc>` (no such
  # container in the shared project), `unhealthy-<svc>` (never healthy),
  # `pull-fails`.
  cat >"$T/bin/docker" <<'EOF'
#!/usr/bin/env bash
. "$STUB_DIR/lib.sh"
[ "${1:-}" = compose ] && stub_compose_env
stub_log docker "$@"
DB="$STUB_DIR/images.tsv"; touch "$DB"
img_line() { awk -F'\t' -v r="$1" '$2 == r' "$DB" | head -n 1; }
img_add() {  # img_add <id> <ref> <digests> — the newest row
  { printf '%s\t%s\t%s\n' "$1" "$2" "$3"; cat "$DB"; } >"$DB.new" && mv "$DB.new" "$DB"
}
img_untag() {  # img_untag <ref> — its image goes dangling when that was its last ref
  local line id; line="$(img_line "$1")"; [ -n "$line" ] || return 0
  id="${line%%$'\t'*}"
  awk -F'\t' -v r="$1" '$2 != r' "$DB" >"$DB.new" && mv "$DB.new" "$DB"
  awk -F'\t' -v i="$id" '$1 == i' "$DB" | grep -q . || printf '%s\t<none>:<none>\t\n' "$id" >>"$DB"
}
all=" $* "
last="${*: -1}"
case "${1:-}" in
  compose)
    case "$all" in
      *' build '*)
        img_untag "rogo-core-api:$DEPLOY_SHA"; img_add "sha256:built-api-$DEPLOY_SHA" "rogo-core-api:$DEPLOY_SHA" ""
        img_untag "rogo-core-web:$DEPLOY_SHA"; img_add "sha256:built-web-$DEPLOY_SHA" "rogo-core-web:$DEPLOY_SHA" "" ;;
      *' up '*)
        # `bound-ports`: host ports another stack on this box already holds. An
        # `up` whose prod compose file publishes one fails the way Docker's bind
        # does. A port is a literal or `${PROD_<X>_PORT:-<n>}`, resolved here.
        if [ -f "$STUB_DIR/bound-ports" ]; then
          IFS=: read -ra files <<<"$COMPOSE_FILE"
          for f in "${files[@]}"; do
            case "$f" in *docker-compose.prod.yml) ;; *) continue ;; esac
            for spec in $(grep -oE '127\.0\.0\.1:(\$\{[A-Z_]+:-[0-9]+\}|[0-9]+):' "$f" | sed -e 's/^127\.0\.0\.1://' -e 's/:$//'); do
              case "$spec" in
                '${'*) var="${spec#??}"; var="${var%%:-*}"; def="${spec##*:-}"; def="${def%?}"; port="${!var:-$def}" ;;
                *) port="$spec" ;;
              esac
              if grep -qx "$port" "$STUB_DIR/bound-ports"; then
                echo "Error response from daemon: Bind for 127.0.0.1:$port failed: port is already allocated (stub, project ${COMPOSE_PROJECT_NAME:-})" >&2
                exit 1
              fi
            done
          done
        fi ;;
      *' ps '*'{{.Name}}'*)
        for s in api worker web api-develop worker-develop web-develop; do
          echo "$s stub-$s-1"
          # Prove consumers drain ps output under pipefail. Without draining,
          # the next row hits SIGPIPE after an early-exiting awk reads api.
          if [ "$s" = api ] && [ -e "$STUB_DIR/pace-api-container-rows" ]; then sleep 0.02; fi
        done ;;
      *' ps '*)
        for s in api worker web api-develop worker-develop web-develop; do echo "$s running healthy"; done ;;
      *' psql '*)                echo "${STUB_INFLIGHT:-0}" ;;
      *check-github-webhook*)    echo '{"ok":true}'; echo "webhook: the App points at this box (stub)" >&2 ;;
      # `model-uses-unresolved`: the api's `model_uses` check names a required use that
      # resolves to nothing (_plans/dispatcher-keeps-work-moving.md 1.6).
      *check-model-uses*)
        if [ -e "$STUB_DIR/model-uses-unresolved" ]; then
          echo "model-uses: required model uses reach no model: ask.change_impact — required ask.change_impact resolves to nothing — no entry on the Model uses page, no purpose model and no ROGO_ASK_MODEL (stub)" >&2
          exit 1
        fi
        echo "model-uses: every required model use reaches a model (stub)" >&2 ;;
    esac ;;
  image)
    case "${2:-}" in
      inspect)
        line="$(img_line "$last")"
        [ -n "$line" ] || { echo "Error: No such image: $last" >&2; exit 1; }
        case "$all" in
          *RepoDigests*) printf '%s\n' "$line" | cut -f3 | tr ',' '\n' | sed '/^$/d' ;;
          *)             printf '%s\n' "${line%%$'\t'*}" ;;
        esac ;;
      rm)
        awk -F'\t' -v i="$last" '$1 != i' "$DB" >"$DB.new" && mv "$DB.new" "$DB" ;;
    esac ;;
  pull)
    [ ! -e "$STUB_DIR/pull-fails" ] || { echo "Error: pull failed (stub)" >&2; exit 1; }
    case "$last" in *@sha256:*) ;; *) echo "stub: a pull by tag — $last" >&2; exit 3 ;; esac
    id="${last%@*}"; img_untag "$last"; img_add "sha256:pulled-${id##*/}" "$last" "$last"
    echo "$last" ;;
  tag)
    line="$(img_line "$2")"
    [ -n "$line" ] || { echo "Error: No such image: $2" >&2; exit 1; }
    img_untag "$3"; img_add "${line%%$'\t'*}" "$3" "$(printf '%s\n' "$line" | cut -f3)" ;;
  images)
    # `<id> <repo>:<tag>`, a digest reference showing as `<repo>:<none>`.
    while IFS=$'\t' read -r id ref _; do
      [ -n "$id" ] || continue
      case "$ref" in *@*) ref="${ref%@*}:<none>" ;; esac
      echo "$id $ref"
    done <"$DB" ;;
  ps)
    case "$all" in
      *service=janitor*project=rogo-box*|*project=rogo-box*service=janitor*) echo cid-box-janitor ;;
      *service=janitor*) ;;
      *) svc="${all##*com.docker.compose.service=}"; svc="${svc%% *}"
         [ -e "$STUB_DIR/missing-$svc" ] || echo "cid-$svc" ;;
    esac ;;
  inspect)
    case "$all" in
      *State.Running*) echo true ;;
      *) if [ -e "$STUB_DIR/unhealthy-${last#cid-}" ]; then echo starting; else echo healthy; fi ;;
    esac ;;
esac
exit 0
EOF
  # curl answers the admin (`…/builds/<sha>`) from `$STUB_DIR/admin-code` and
  # `admin-body`, and the registry probe (`…/v2/`) from `registry-code`; either
  # file absent is a host that does not answer (curl's 000, exit 7).
  cat >"$T/bin/curl" <<'EOF'
#!/usr/bin/env bash
. "$STUB_DIR/lib.sh"
stub_log curl "$@"
case " $* " in
  */builds/*)
    [ -f "$STUB_DIR/admin-code" ] || { printf '\n000'; echo "curl: (7) Failed to connect (stub)" >&2; exit 7; }
    cat "$STUB_DIR/admin-body" 2>/dev/null; printf '\n%s' "$(cat "$STUB_DIR/admin-code")" ;;
  */v2/*)
    [ -f "$STUB_DIR/registry-code" ] || { printf '000'; echo "curl: (7) Failed to connect (stub)" >&2; exit 7; }
    printf '%s' "$(cat "$STUB_DIR/registry-code")" ;;
  *' -w '*) printf '%s' "${STUB_AUTH_CODE:-000}" ;;
esac
exit 0
EOF
  cat >"$T/bin/pnpm" <<'EOF'
#!/usr/bin/env bash
. "$STUB_DIR/lib.sh"
# The gate's switches are environment, not argv: logged when set, so the sequence shows them.
gate_env=()
for v in ROGO_GATE_NO_SKIP ROGO_LINT_NO_CACHE ROGO_ADMIN_URL ROGO_ADMIN_TOKEN; do
  [ -n "${!v:-}" ] && gate_env+=("($v=${!v})")
done
stub_log pnpm "$@" "(cwd: $PWD)" ${gate_env[@]+"${gate_env[@]}"}
exit 0
EOF
  cat >"$T/bin/git" <<'EOF'
#!/usr/bin/env bash
. "$STUB_DIR/lib.sh"
stub_log git "$@"
exec "$REAL_GIT" "$@"
EOF
  chmod +x "$T/bin/docker" "$T/bin/curl" "$T/bin/pnpm" "$T/bin/git"
}

run_release() {  # run_release [flags] — deploys $SHA to $ENV_NAME and records it
  run_command deploy --sha "$SHA" "$@"
}
run_rollback() {  # run_rollback [flags] — re-deploys $ENV_NAME's `previous`
  run_command rollback "$@"
}
run_command() {  # run_command <command> [flags] — with RUN_ENV (KEY=value …) in its environment
  local cmd="$1" env_args=() auth=401 repo record; shift
  [ "$ENV_NAME" = prod ] || env_args=("$ENV_NAME")
  [ "$ENV_NAME" != develop ] || auth=200
  : >"$STUB_LOG"
  OUT="$(env ${RUN_ENV[@]+"${RUN_ENV[@]}"} PATH="$T/bin:$PATH" SOURCE_ROOT="$T" STUB_LOG="$STUB_LOG" STUB_DIR="$T/stub" \
    REAL_GIT="$REAL_GIT" STUB_AUTH_CODE="$auth" \
    "$DEPLOY" "$cmd" shyfox/rogo-core ${env_args[@]+"${env_args[@]}"} "$@" 2>&1)"
  RC=$?
  # What the release left behind, after the commands: the record, the builds
  # and the images the stub daemon holds (newest first).
  repo="$T/shyfox/rogo-core/_repos/rogo-core-$ENV_NAME"
  {
    printf '== recorded\n'
    for record in current previous; do
      printf '%s: %s\n' "$record" "$(sed -n 's/^SHA_CURRENT=//p' "$repo/.deploy/$record" 2>/dev/null)"
    done
    # In a fixed order, not ls's: SHAs sort differently on every run.
    local kept="" b
    for b in "$OLD" "$PREV" "$SHA"; do
      [ -d "$T/shyfox/rogo-core/_$ENV_NAME/builds/$b" ] && kept="$kept $b"
    done
    printf 'builds: %s (of %s)\n' "${kept# }" "$(find "$T/shyfox/rogo-core/_$ENV_NAME/builds" -mindepth 1 -maxdepth 1 | wc -l | tr -d ' ')"
    printf 'images:\n'
    # A case whose stub daemon never stored an image has no images.tsv at all.
    if [ -f "$T/stub/images.tsv" ]; then
      tr '\t' ' ' <"$T/stub/images.tsv" | sed -e 's/^/  /' -e 's/ *$//'
    fi
  } >>"$STUB_LOG"
}

# The log with this case's temp root and SHAs replaced by stable names.
normalised_log() {
  # The root as given (macOS's TMPDIR ends in `/`, so it can hold a `//`), as a
  # shell's $PWD spells it, and with its symlinks resolved.
  local logical real
  logical="$(cd "$T" && pwd -L)"; real="$(cd "$T" && pwd -P)"
  sed -e "s|$T|\$ROOT|g" -e "s|$logical|\$ROOT|g" -e "s|$real|\$ROOT|g" \
      -e "s|$SHA|<sha>|g" -e "s|$PREV|<prev>|g" -e "s|$OLD|<old>|g" "$STUB_LOG"
}

expect_sequence() {  # expect_sequence <golden name>
  local golden="$GOLDEN_DIR/$1.txt" actual="$T/stub/actual.log"
  normalised_log >"$actual"
  if [ -n "${DEPLOY_TEST_UPDATE:-}" ]; then
    mkdir -p "$GOLDEN_DIR"
    cp "$actual" "$golden"
    printf '    wrote %s\n' "${golden#"$REPO_ROOT"/}"
    return 0
  fi
  if [ ! -f "$golden" ]; then
    fail "no golden file ${golden#"$REPO_ROOT"/} — DEPLOY_TEST_UPDATE=1 $0 writes it"
    return 0
  fi
  if ! diff -u "$golden" "$actual" >"$T/stub/sequence.diff"; then
    fail "the command sequence differs from ${golden#"$REPO_ROOT"/} (- golden, + this run):"
    sed 's/^/      /' "$T/stub/sequence.diff"
  fi
}

begin_release prod "prod release with --no-check: the recorded command sequence"
run_release --no-check
expect_rc 0
expect_out "--no-check — skipping the test gate"
expect_out "rogo: verify PASS"
expect_out "PASS"
expect_sequence prod-no-check
end

begin_release prod "verify drains container lookup output before proceeding"
touch "$T/stub/pace-api-container-rows"
run_release --no-check
expect_rc 0
expect_out "rogo: verify PASS"
expect_out "PASS"
expect_sequence prod-no-check
end

begin_release prod "prod release with the gate: HEAD, clean tree and pnpm check recorded too"
run_release
expect_rc 0
expect_out "rogo: pnpm check"
expect_out "rogo: verify PASS"
expect_sequence prod
end

begin_release develop "develop release: the recorded command sequence"
run_release
expect_rc 0
expect_out "DEPLOY_GUARDS=off"
expect_out "rogo: verify PASS"
expect_sequence develop
end

# ── dispatcher-keeps-work-moving 1.6: a required model use that reaches no model ──

begin_release prod "verify: a prod box whose required model use resolves to nothing fails, keeping the old record"
touch "$T/stub/model-uses-unresolved"
run_release --no-check
expect_rc 1
expect_out "rogo: verify FAIL"
expect_out "models   FAIL  required model uses reach no model: ask.change_impact"
expect_not_out "rogo: verify PASS"
grep -qx "SHA_CURRENT=$PREV" "$T/shyfox/rogo-core/_repos/rogo-core-prod/.deploy/current" \
  || fail "a failed verify rotated .deploy/current"
end

begin_release prod "verify: a prod box whose required model uses reach a model passes, naming it"
run_release --no-check
expect_rc 0
expect_out "rogo: verify PASS"
expect_out "models   ok    every required model use reaches a model (stub)"
grep -qx "SHA_CURRENT=$SHA" "$T/shyfox/rogo-core/_repos/rogo-core-prod/.deploy/current" \
  || fail "a passed verify did not record the deploy"
end

begin_release develop "verify: develop shows an unresolved required model use as WARN and passes"
touch "$T/stub/model-uses-unresolved"
run_release --no-check
expect_rc 0
expect_out "rogo: verify PASS"
expect_out "models   WARN  required model uses reach no model: ask.change_impact"
end

# ── Phase 6 / 1.4: the admin's images, prune, refusals, the lock ─────────────────
#
# _plans/central-admin/image-registry-and-builder.md 6.2-6.8 and
# _plans/deploy-instances.md 1.4, through the same stubs. The admin's agent has
# already pulled a passed build onto the box (the stub daemon's image store holds
# `rogo-core-api:<sha>` carrying the registry digest) and hands its two references to
# the deploy in the environment (`ROGO_API_IMAGE_REF` / `ROGO_WEB_IMAGE_REF`).
# The recipe never pulls, resolves or calls anything of the admin's.

REG=registry.test.invalid:5000
ADMIN=http://admin.test.invalid:7700
API_DIGEST="sha256:$(printf 'a%.0s' $(seq 1 64))"
WEB_DIGEST="sha256:$(printf 'b%.0s' $(seq 1 64))"
API_REF="$REG/rogo-core-api@$API_DIGEST"
WEB_REF="$REG/rogo-core-web@$WEB_DIGEST"

release_env_line() { printf '%s\n' "$1" >>"$T/shyfox/rogo-core/_$ENV_NAME/.env"; }
release_env_drop() {  # release_env_drop <KEY> — every line of it
  local f="$T/shyfox/rogo-core/_$ENV_NAME/.env"
  grep -v "^$1=" "$f" >"$f.new"; mv "$f.new" "$f"; chmod 600 "$f"
}
# What the admin's agent leaves on the box before it runs the deploy: both
# images pulled by digest and tagged after the commit.
agent_pulled() {
  no_images
  image_row sha256:pulled-rogo-core-api "rogo-core-api:$SHA" "$API_REF"
  image_row sha256:pulled-rogo-core-web "rogo-core-web:$SHA" "$WEB_REF"
}
handed_over() { RUN_ENV=("ROGO_API_IMAGE_REF=$API_REF" "ROGO_WEB_IMAGE_REF=$WEB_REF"); }
log_has()   { normalised_log | grep -qF -- "$1" || fail "the command log lacks: $1"; }
log_lacks() { ! normalised_log | grep -qF -- "$1" || fail "the command log has: $1"; }
# Nothing in the command log reaches the admin or its registry.
no_admin_request() {
  log_lacks "admin.test.invalid"
  log_lacks "/gate-passes/"
  log_lacks "$REG/v2"
  log_lacks "docker pull"
  log_lacks "ROGO_ADMIN_URL"
}
expect_warnings() {  # expect_warnings <n> — `rogo: WARNING` lines in the output
  local n; n="$(grep -c '^rogo: WARNING' <<<"$OUT")"
  [ "$n" -eq "$1" ] || fail "$n warning lines, expected $1"
}
expect_refused() {  # exactly one `rogo: REFUSED` line, and it says <text>
  local n; n="$(grep -c '^rogo: REFUSED ' <<<"$OUT")"
  [ "$n" -eq 1 ] || fail "$n 'rogo: REFUSED' lines, expected exactly 1"
  grep '^rogo: REFUSED ' <<<"$OUT" | grep -qF -- "$1" || fail "the REFUSED line does not say: $1"
}

begin_release prod "admin: handed-over images on the box -> skip pnpm check, nothing built, nothing pulled"
agent_pulled; handed_over
run_release
expect_rc 0
expect_out "rogo: rogo-core-api:$SHA is $API_REF"
expect_out "rogo: rogo-core-web:$SHA is $WEB_REF"
expect_out "rogo: images for $SHA are the admin's passed build — skipping pnpm check"
expect_out "are on this box — nothing to build"
expect_warnings 0
log_lacks "pnpm check"
log_lacks "docker compose build"
no_admin_request
# HEAD == SHA and the clean tree still ran.
log_has "rev-parse HEAD"
log_has "status --porcelain"
expect_sequence prod-admin
end

begin_release develop "admin on develop: the same skip"
agent_pulled; handed_over
run_release
expect_rc 0
expect_out "skipping pnpm check"
log_lacks "pnpm check"
log_lacks "docker compose build"
no_admin_request
expect_sequence develop-admin
end

begin_release prod "the recipe makes no request to any admin URL, with ROGO_ADMIN_URL in .env and in the shell"
# A box that still carries an old ROGO_ADMIN_URL, and a deployer shell that has
# one (and a token): handed over or not, nothing asks the admin — the recipe no
# longer reads the key, and its gate runs with neither in its environment, so
# scripts/check.sh's `/gate-passes` lookup cannot fire either.
release_env_line "ROGO_ADMIN_URL=$ADMIN"
agent_pulled
RUN_ENV=("ROGO_ADMIN_URL=$ADMIN" "ROGO_ADMIN_TOKEN=secret-token")
run_release
expect_rc 0
log_has "pnpm check"
no_admin_request
expect_not_out "admin.test.invalid"
handed_over; RUN_ENV+=("ROGO_ADMIN_URL=$ADMIN" "ROGO_ADMIN_TOKEN=secret-token")
run_release
expect_rc 0
expect_out "skipping pnpm check"
no_admin_request
end

begin_release prod "nothing handed over -> today's path, one warning, the admin never asked"
agent_pulled
run_release
expect_rc 0
expect_warnings 1
expect_out "rogo: WARNING no passed build of $SHA was handed over (ROGO_API_IMAGE_REF / ROGO_WEB_IMAGE_REF)"
log_has "pnpm check"
expect_out "are on this box — nothing to build"
no_admin_request
end

begin_release prod "a local build never skips: handed-over refs the local images do not carry -> check runs, images reused"
handed_over
run_release
expect_rc 0
expect_warnings 1
expect_out "rogo: WARNING rogo-core-api:$SHA / rogo-core-web:$SHA do not carry the handed-over digests"
expect_not_out "skipping pnpm check"
log_has "pnpm check"
# The recipe's gate runs every stage and lints cold (scripts/check.sh, scripts/lint.sh).
log_has "'(ROGO_GATE_NO_SKIP=1)' '(ROGO_LINT_NO_CACHE=1)'"
expect_out "are on this box — nothing to build"
log_lacks "docker compose build"
no_admin_request
end

for env in prod develop; do
  begin_release "$env" "REFUSED: $env never builds — no images of the SHA on the box, handed over or not, --no-check and --force or not"
  no_images
  for handed in no yes; do
    [ "$handed" = no ] || handed_over
    run_release --no-check --force
    expect_rc 1
    expect_refused "no images of $SHA on this box"
    log_lacks " build "
    log_lacks "docker compose up"
    log_lacks "pnpm check"
    no_admin_request
  done
  end
done

begin_release prod "REFUSED: one of the two images is missing"
no_images
image_row "sha256:only-api" "rogo-core-api:$SHA"
run_release --no-check
expect_rc 1
expect_refused "no images of $SHA on this box"
log_lacks " build "
end

begin_release prod "a handed-over ref that is not a digest reference -> today's path, one warning"
agent_pulled
RUN_ENV=("ROGO_API_IMAGE_REF=$REG/rogo-core-api:latest" "ROGO_WEB_IMAGE_REF=$WEB_REF")
run_release
expect_rc 0
expect_warnings 1
expect_out "are not two <registry>/rogo-core-{api,web}@sha256:<digest> references"
log_has "pnpm check"
no_admin_request
end

begin_release prod "one ref handed over without the other -> today's path, one warning"
agent_pulled
RUN_ENV=("ROGO_API_IMAGE_REF=$API_REF")
run_release
expect_rc 0
expect_warnings 1
expect_out "are not two <registry>/rogo-core-{api,web}@sha256:<digest> references"
log_has "pnpm check"
end

# ── 9.3: a pushed build, proven by image ID ──────────────────────────────────
#
# _plans/central-admin/second-prod-instance-and-demo-repo.md 9.3. A box that may
# open no connection to the admin gets both images streamed into `docker load` and
# tagged: they carry no RepoDigests, so the admin hands over each image's ID beside
# its ref, and the recipe accepts a local image whose `.Id` is exactly that.

API_ID="sha256:$(printf 'c%.0s' $(seq 1 64))"
WEB_ID="sha256:$(printf 'd%.0s' $(seq 1 64))"
# What the admin leaves on a push box: loaded images, tagged after the commit, no digests.
admin_pushed() {
  no_images
  image_row "$API_ID" "rogo-core-api:$SHA"
  image_row "$WEB_ID" "rogo-core-web:$SHA"
}
handed_over_ids() { handed_over; RUN_ENV+=("ROGO_API_IMAGE_ID=$API_ID" "ROGO_WEB_IMAGE_ID=$WEB_ID"); }

begin_release prod "admin push: loaded images whose IDs match -> skip pnpm check, nothing built"
admin_pushed; handed_over_ids
run_release
expect_rc 0
expect_out "rogo: rogo-core-api:$SHA is $API_REF (image id $API_ID)"
expect_out "rogo: rogo-core-web:$SHA is $WEB_REF (image id $WEB_ID)"
expect_out "skipping pnpm check"
expect_out "are on this box — nothing to build"
expect_warnings 0
log_lacks "pnpm check"
log_lacks "docker compose build"
no_admin_request
end

begin_release prod "admin pull with IDs handed over too: the digest still proves it, and says so"
agent_pulled; handed_over_ids
run_release
expect_rc 0
expect_out "rogo: rogo-core-api:$SHA is $API_REF (registry digest)"
expect_out "rogo: rogo-core-web:$SHA is $WEB_REF (registry digest)"
expect_out "skipping pnpm check"
expect_warnings 0
log_lacks "pnpm check"
end

begin_release prod "admin push: a local image whose ID is not the handed-over one -> check runs, one warning"
no_images
image_row "$API_ID" "rogo-core-api:$SHA"
image_row "sha256:built-web" "rogo-core-web:$SHA"
handed_over_ids
run_release
expect_rc 0
expect_warnings 1
expect_out "rogo: WARNING rogo-core-api:$SHA / rogo-core-web:$SHA do not carry the handed-over digests or image IDs"
expect_not_out "skipping pnpm check"
log_has "pnpm check"
expect_out "are on this box — nothing to build"
no_admin_request
end

begin_release prod "admin push: an image ID that is not sha256:<64 hex> -> today's path, one warning"
admin_pushed; handed_over
RUN_ENV+=("ROGO_API_IMAGE_ID=$API_ID" "ROGO_WEB_IMAGE_ID=cccc")
run_release
expect_rc 0
expect_warnings 1
expect_out "rogo: WARNING the handed-over image IDs for $SHA are not sha256:<64 hex>"
expect_not_out "skipping pnpm check"
log_has "pnpm check"
end

begin_release prod "admin push: image IDs without their refs are ignored -> today's path, one warning"
admin_pushed
RUN_ENV=("ROGO_API_IMAGE_ID=$API_ID" "ROGO_WEB_IMAGE_ID=$WEB_ID")
run_release
expect_rc 0
expect_warnings 1
expect_out "rogo: WARNING ROGO_API_IMAGE_ID / ROGO_WEB_IMAGE_ID was handed over without its image reference"
expect_not_out "skipping pnpm check"
log_has "pnpm check"
end

begin_release prod "admin push: one ID without its ref, the other ref alone -> today's path, one warning"
admin_pushed
RUN_ENV=("ROGO_API_IMAGE_REF=$API_REF" "ROGO_API_IMAGE_ID=$API_ID" "ROGO_WEB_IMAGE_ID=$WEB_ID")
run_release
expect_rc 0
expect_warnings 1
expect_out "rogo: WARNING ROGO_WEB_IMAGE_ID was handed over without its image reference"
log_has "pnpm check"
end

begin_release prod "admin: --no-check deploy with handed-over images builds nothing"
agent_pulled; handed_over
run_release --no-check
expect_rc 0
expect_out "--no-check — skipping the test gate"
log_lacks "docker compose build"
no_admin_request
end

begin_release prod "REFUSED: --rebuild — a deploy never builds"
agent_pulled; handed_over
run_release --rebuild
expect_rc 1
expect_refused "a deploy never builds images"
log_lacks " build "
end

begin "the handed-over refs and the instance are forwarded over --box"
stub_ssh
OUT="$(PATH="$T/bin:$PATH" SOURCE_ROOT="$T" ROGO_INSTANCE_ID=i-1 ROGO_INSTANCE_NAME=prod \
  ROGO_API_IMAGE_REF=r/rogo-api@sha256:a ROGO_WEB_IMAGE_REF=r/rogo-web@sha256:b \
  "$DEPLOY" shyfox/rogo --box box-b.invalid --sha abc123 2>&1)"; RC=$?
expect_rc 0
expect_out "SSH box-b.invalid env $remote_path ROGO_INSTANCE_ID=i-1 ROGO_INSTANCE_NAME=prod ROGO_API_IMAGE_REF=r/rogo-api@sha256:a ROGO_WEB_IMAGE_REF=r/rogo-web@sha256:b rogo-deploy deploy shyfox/rogo prod --sha abc123"
end

begin "the handed-over image IDs of a pushed build are forwarded over --box beside the refs"
stub_ssh
OUT="$(PATH="$T/bin:$PATH" SOURCE_ROOT="$T" \
  ROGO_API_IMAGE_REF=r/rogo-api@sha256:a ROGO_WEB_IMAGE_REF=r/rogo-web@sha256:b \
  ROGO_API_IMAGE_ID=sha256:c ROGO_WEB_IMAGE_ID=sha256:d \
  "$DEPLOY" shyfox/rogo --box box-b.invalid --sha abc123 2>&1)"; RC=$?
expect_rc 0
expect_out "SSH box-b.invalid env $remote_path ROGO_INSTANCE_ID=i-test ROGO_INSTANCE_NAME=test-instance ROGO_API_IMAGE_REF=r/rogo-api@sha256:a ROGO_WEB_IMAGE_REF=r/rogo-web@sha256:b ROGO_API_IMAGE_ID=sha256:c ROGO_WEB_IMAGE_ID=sha256:d rogo-deploy deploy shyfox/rogo prod --sha abc123"
end

begin "--rebuild is forwarded over --box, beside --no-check"
stub_ssh
run_deploy_stubbed shyfox/rogo --box box-b.invalid --sha abc123 --no-check --rebuild
expect_rc 0
expect_out "SSH box-b.invalid env $remote_path ROGO_INSTANCE_ID=i-test ROGO_INSTANCE_NAME=test-instance rogo-deploy deploy shyfox/rogo prod --sha abc123 --no-check --rebuild"
end

begin "--rebuild reaches the recipe as REBUILD=1"
cat >>"$T/shyfox/rogo/_repos/rogo-prod/_rogo/deploy.sh" <<'EOF'
build() { echo "recipe saw REBUILD=${REBUILD:-unset}"; }
EOF
git -C "$T/shyfox/rogo/_repos/rogo-prod" -c user.name=test -c user.email=test@example.invalid commit -q -am rebuild
SHA="$(git -C "$T/shyfox/rogo/_repos/rogo-prod" rev-parse HEAD)"
run_deploy --rebuild
expect_rc 0
expect_out "recipe saw REBUILD=1"
end

# ── prune ──

prune_sha() { printf '%040d' "$1" | tr '0-9' 'a-j' | sed 's/^./f/'; }  # a fixed fake SHA per n
begin_release prod "prune: every record's SHA (prod and develop) and the newest one kept, the rest removed by ID"
# The daemon, newest first: S1 S2 <prev> S3 S4 S5 S6 S7 S8, then a dangling
# local build. Develop (another checkout of this product) records S8 current.
for n in 1 2; do
  image_row "sha256:img-api-$n" "rogo-core-api:$(prune_sha "$n")"; image_row "sha256:img-web-$n" "rogo-core-web:$(prune_sha "$n")"
done
image_row sha256:img-api-prev "rogo-core-api:$PREV"; image_row sha256:img-web-prev "rogo-core-web:$PREV"
for n in 3 4 5 6 7 8; do
  image_row "sha256:img-api-$n" "rogo-core-api:$(prune_sha "$n")"; image_row "sha256:img-web-$n" "rogo-core-web:$(prune_sha "$n")"
done
# S6's api was pulled: two references, one ID.
image_row sha256:img-api-6 "$REG/rogo-core-api@$API_DIGEST" "$REG/rogo-core-api@$API_DIGEST"
image_row sha256:dangling "<none>:<none>"
mkdir -p "$T/shyfox/rogo-core/_repos/rogo-core-develop/.deploy"
printf 'SHA_CURRENT=%s\n' "$(prune_sha 8)" >"$T/shyfox/rogo-core/_repos/rogo-core-develop/.deploy/current"
run_release --no-check
expect_rc 0
expect_out "rogo: images: keep $(prune_sha 8) (_repos/rogo-core-develop/.deploy/current)"
expect_out "rogo: images: keep $PREV (_repos/rogo-core-prod/.deploy/previous)"
for id in img-api-2 img-web-2 img-api-5 img-web-5 img-api-6 img-web-6 img-api-7 img-web-7 dangling; do log_has "docker image rm -f sha256:$id"; done
for id in img-api-1 img-web-1 img-api-8 img-api-prev built-api-; do log_lacks "docker image rm -f sha256:$id"; done
expect_out "rogo: images: kept 8, removed 13 (every recorded SHA and the newest 1)"
# What is left: the new SHA, <prev>, S1 and S8 — both images each.
for sha in "$SHA" "$PREV" "$(prune_sha 1)" "$(prune_sha 8)"; do
  grep -qF "rogo-core-api:$sha" "$T/stub/images.tsv" || fail "rogo-core-api:$sha was removed"
done
grep -qF "rogo-core-api:$(prune_sha 6)" "$T/stub/images.tsv" && fail "rogo-core-api:S6 is still there"
expect_out "PASS"
end

begin "prune: called after the record when the recipe declares it, and its failure never fails the deploy"
cat >>"$T/shyfox/rogo/_repos/rogo-prod/_rogo/deploy.sh" <<'EOF'
prune() { cp "$RECORD_DIR/current" "$ENV_DIR/prune-saw"; return 1; }
EOF
git -C "$T/shyfox/rogo/_repos/rogo-prod" -c user.name=test -c user.email=test@example.invalid commit -q -am prune
SHA="$(git -C "$T/shyfox/rogo/_repos/rogo-prod" rev-parse HEAD)"
run_deploy
expect_rc 0
expect_out "── prune"
expect_out "PASS"
grep -qx "SHA_CURRENT=$SHA" "$T/shyfox/rogo/_prod/prune-saw" 2>/dev/null || fail "prune ran before this SHA was recorded"
end

begin "prune: a recipe without one (an older SHA, on a rollback) is never asked"
run_deploy
expect_rc 0
expect_not_out "── prune"
expect_out "PASS"
end

begin "prune: a failed verify records nothing and prunes nothing"
cat >>"$T/shyfox/rogo/_repos/rogo-prod/_rogo/deploy.sh" <<'EOF'
prune() { touch "$ENV_DIR/pruned"; }
EOF
git -C "$T/shyfox/rogo/_repos/rogo-prod" -c user.name=test -c user.email=test@example.invalid commit -q -am prune
SHA="$(git -C "$T/shyfox/rogo/_repos/rogo-prod" rev-parse HEAD)"
touch "$T/shyfox/rogo/_prod/verify-fails"
run_deploy
expect_rc 1
[ ! -e "$T/shyfox/rogo/_prod/pruned" ] || fail "prune ran after a failed verify"
end

# ── every refusal says REFUSED, once ──

begin_release prod "REFUSED: a key .env.prod.example requires is missing"
release_env_drop GRAFANA_ADMIN_PASSWORD
run_release --no-check
expect_rc 1
expect_refused "lacks GRAFANA_ADMIN_PASSWORD"
expect_not_out "── PASS"
end

begin_release prod "the deployer moves a clean checkout to the requested SHA"
git -C "$T/shyfox/rogo-core/_repos/rogo-core-prod" checkout -q --detach "$PREV"
run_release
expect_rc 0
[ "$(git -C "$T/shyfox/rogo-core/_repos/rogo-core-prod" rev-parse HEAD)" = "$SHA" ] || fail "checkout was not moved"
end

begin_release prod "REFUSED: the checkout is not clean"
touch "$T/shyfox/rogo-core/_repos/rogo-core-prod/stray.txt"
run_release
expect_rc 1
expect_refused "is not clean"
end

begin_release prod "REFUSED: the checkout is not clean, even when the admin's images would skip the check"
agent_pulled; handed_over
touch "$T/shyfox/rogo-core/_repos/rogo-core-prod/stray.txt"
run_release
expect_rc 1
expect_refused "is not clean"
expect_not_out "skipping pnpm check"
end

bump_workflow_version() {
  local f=apps/api/src/change-requests/infrastructure/temporal/workflows/version.ts n
  n="$(grep -oE 'WORKFLOW_VERSION = [0-9]+' "$f" | grep -oE '[0-9]+')"
  sed -i.bak "s/WORKFLOW_VERSION = $n/WORKFLOW_VERSION = $((n + 1))/" "$f" && rm -f "$f.bak"
}
begin_release prod "REFUSED: WORKFLOW_VERSION changes with CRs in flight" bump_workflow_version
STUB_INFLIGHT=2 run_release --no-check
expect_rc 1
expect_refused "WORKFLOW_VERSION"
end

touch_temporal() {
  mkdir -p apps/api/src/change-requests/infrastructure/temporal/activities
  printf 'export {};\n' >apps/api/src/change-requests/infrastructure/temporal/activities/stub.ts
}
begin_release prod "REFUSED: a temporal folder changes with CRs in flight" touch_temporal
STUB_INFLIGHT=1 run_release --no-check
expect_rc 1
expect_refused "temporal folder changed"
end

add_migration() {
  mkdir -p apps/api/prisma/migrations/20990101000000_stub
  printf -- '-- stub\n' >apps/api/prisma/migrations/20990101000000_stub/migration.sql
}
begin_release prod "REFUSED: a rollback across prisma migrations" add_migration
# The new SHA is deployed and recorded; rolling back goes to <prev>, which lacks its migration.
printf 'SHA_CURRENT=%s\n' "$SHA" >"$T/shyfox/rogo-core/_repos/rogo-core-prod/.deploy/current"
printf 'SHA_CURRENT=%s\n' "$PREV" >"$T/shyfox/rogo-core/_repos/rogo-core-prod/.deploy/previous"
on_box "$PREV"
run_rollback --no-check
expect_rc 1
expect_refused "rolling back across prisma migrations"
end

begin_release develop "REFUSED: develop's .env names no SHARED_COMPOSE_PROJECT"
release_env_drop SHARED_COMPOSE_PROJECT
run_release --no-check
expect_rc 1
expect_refused "no SHARED_COMPOSE_PROJECT"
end

begin_release develop "REFUSED: an unknown ROGO_ENV"
release_env_line ROGO_ENV=staging
run_release --no-check
expect_rc 1
expect_refused "unknown ROGO_ENV 'staging'"
end

begin_release develop "REFUSED: local has no postgres container for develop to run on"
touch "$T/stub/missing-postgres"
run_release --no-check
expect_rc 1
expect_refused "rogo-core-local has no postgres container"
end

begin_release develop "REFUSED: local's redis never gets healthy"
touch "$T/stub/unhealthy-redis"
printf '#!/bin/sh\nexit 0\n' >"$T/bin/sleep"; chmod +x "$T/bin/sleep"   # the 120 s wait, instantly
run_release --no-check
expect_rc 1
expect_refused "rogo-core-local's redis is not healthy"
end

begin "REFUSED: the secrets file is missing (preflight itself — the deployer checks .env first)"
# Through the deployer a missing .env never reaches preflight (it dies naming
# the file), so preflight is called directly, as the deployer would.
OUT="$(
  export PRODUCT=shyfox/rogo-core DEPLOY_ENV=prod DEPLOY_SHA=0000000 REPO_DIR="$T" BUILD_DIR="$T" ENV_DIR="$T" \
    ENV_FILE="$T/absent.env" SECRETS_FILE="$T/absent.env" DATA_ROOT="$T" RECORD_DIR="$T/.deploy" \
    PUBLIC_HOST=https://x.invalid SOURCE_ROOT="$T" PRODUCT_DIR="$T" NO_CHECK=1
  # shellcheck disable=SC1091
  . "$REPO_ROOT/_rogo/deploy.sh" && preflight 2>&1
)"
RC=$?
expect_rc 1
expect_refused "absent.env is missing"
end

# The deployer's own refusals, before any recipe runs: each keeps its message
# and adds the one REFUSED line, so the admin reads them as `refused`, not `failed`.

begin "REFUSED (deployer): _prod/.env is missing"
rm "$T/shyfox/rogo/_prod/.env"
run_deploy
expect_rc 1
expect_out "$T/shyfox/rogo/_prod/.env is missing — the environment's env and secrets live there, mode 600"
expect_refused "_prod/.env is missing"
expect_not_out "PASS"
end

begin "REFUSED (deployer): no deploy checkout for the environment"
rm -rf "$T/shyfox/rogo/_repos/rogo-prod"
run_deploy
expect_rc 1
expect_out "no deploy checkout at $T/shyfox/rogo/_repos/*-prod — clone one, detached, and try again"
expect_refused "no deploy checkout at"
end

begin "a service's running checkout beside the deploy checkout is skipped (R7)"
# rogo-admin's shape: `_repos/<svc>-prod` is the checkout a service the operator
# runs from, and `_prod/services/<svc>/` its runtime. That checkout is never the
# deployer's, so the deploy goes to the product's one other `*-prod`.
mkdir -p "$T/shyfox/rogo/_repos/svc-prod/.git" "$T/shyfox/rogo/_prod/services/svc"
run_deploy
expect_rc 0
expect_out "PASS"
expect_not_out "two deploy checkouts"
[ -e "$T/shyfox/rogo/_repos/rogo-prod/.deploy/current" ] || fail "rogo-prod has no .deploy/current"
[ ! -e "$T/shyfox/rogo/_repos/svc-prod/.deploy" ] || fail "svc-prod got a .deploy record"
end

begin "REFUSED (deployer): two deploy checkouts, neither a service's"
mkdir -p "$T/shyfox/rogo/_repos/svc-prod/.git"
run_deploy
expect_rc 1
expect_refused "two deploy checkouts for 'prod' in $T/shyfox/rogo/_repos — a product has exactly one"
end

begin "REFUSED (deployer): the SHA carries no recipe, in a deploy and in a dry run"
repo="$T/shyfox/rogo/_repos/rogo-prod"
git -C "$repo" rm -q _rogo/deploy.sh
git -C "$repo" -c user.name=test -c user.email=test@example.invalid commit -q -m "no recipe"
SHA="$(git -C "$repo" rev-parse HEAD)"
run_deploy
expect_rc 1
expect_refused "rogo-prod does not carry _rogo/deploy.sh at $SHA"
expect_not_out "PASS"
[ ! -e "$T/shyfox/rogo/_prod/.deploy/lock" ] || fail "the lock outlived the refusal"
run_deploy --dry-run
expect_rc 1
expect_refused "rogo-prod does not carry _rogo/deploy.sh at $SHA"
end

begin "REFUSED (deployer): the recipe at the SHA lacks a required hook"
repo="$T/shyfox/rogo/_repos/rogo-prod"
sed -i.bak '/^verify()/d' "$repo/_rogo/deploy.sh" && rm "$repo/_rogo/deploy.sh.bak"
git -C "$repo" -c user.name=test -c user.email=test@example.invalid commit -q -am "no verify"
SHA="$(git -C "$repo" rev-parse HEAD)"
run_deploy
expect_rc 1
expect_refused "_rogo/deploy.sh at $SHA defines no verify()"
end

begin "REFUSED (deployer): --sha names no commit"
SHA=0123456789abcdef0123456789abcdef01234567
run_deploy
expect_rc 1
expect_out "$SHA is not a commit in $T/shyfox/rogo/_repos/rogo-prod"
expect_refused "$SHA is not a commit in"
[ ! -e "$T/shyfox/rogo/_prod/.deploy/lock" ] || fail "the lock outlived the refusal"
end

begin "a --sha the checkout has not fetched is fetched from origin, and the checkout moved to it"
repo="$T/shyfox/rogo/_repos/rogo-prod"
git clone -q --bare "$repo" "$T/origin.git"
git -C "$repo" remote add origin "$T/origin.git"
upstream="$T/upstream"
git clone -q "$T/origin.git" "$upstream"
printf 'next\n' >"$upstream/next.txt"
git -C "$upstream" add next.txt
git -C "$upstream" -c user.name=test -c user.email=test@example.invalid commit -q -m next
git -C "$upstream" push -q origin HEAD:refs/heads/develop
SHA="$(git -C "$upstream" rev-parse HEAD)"
run_deploy
expect_rc 0
expect_out "fetching origin"
expect_out "moving $repo to ${SHA:0:7}"
expect_out "PASS"
[ "$(git -C "$repo" rev-parse HEAD)" = "$SHA" ] || fail "the checkout is not at $SHA"
end

begin "REFUSED (deployer): a dirty checkout is never moved"
repo="$T/shyfox/rogo/_repos/rogo-prod"
first="$SHA"
printf 'two\n' >"$repo/two.txt"
git -C "$repo" add two.txt
git -C "$repo" -c user.name=test -c user.email=test@example.invalid commit -q -m two
SHA="$first"
printf 'local edit\n' >"$repo/_rogo/deploy.sh.local"
run_deploy
expect_rc 1
expect_refused "$repo is not clean"
[ "$(git -C "$repo" rev-parse HEAD)" != "$first" ] || fail "the dirty checkout was moved"
end

begin "REFUSED (deployer): a rollback with no previous deploy recorded"
OUT="$(SOURCE_ROOT="$T" "$DEPLOY" rollback shyfox/rogo 2>&1)"; RC=$?
expect_rc 1
expect_refused "no previous deploy recorded in"
end

# ── the lock ──

begin "lock: a second deploy while one runs is refused, naming its pid; the lock is left alone"
sleep 30 & holder=$!
mkdir -p "$T/shyfox/rogo/_prod/.deploy/lock"
printf '%s\n' "$holder" >"$T/shyfox/rogo/_prod/.deploy/lock/pid"
run_deploy
expect_rc 1
expect_refused "shyfox/rogo prod is locked by pid $holder, still running"
expect_not_out "PASS"
[ "$(cat "$T/shyfox/rogo/_prod/.deploy/lock/pid" 2>/dev/null)" = "$holder" ] || fail "the held lock was taken or removed"
kill "$holder" 2>/dev/null; wait "$holder" 2>/dev/null
end

begin "lock: a stale lock (its pid is gone) is reported and refused, never taken"
sh -c 'exit 0' & dead=$!; wait "$dead"
mkdir -p "$T/shyfox/rogo/_prod/.deploy/lock"
printf '%s\n' "$dead" >"$T/shyfox/rogo/_prod/.deploy/lock/pid"
run_deploy
expect_rc 1
expect_refused "has a stale lock (pid $dead not running) — clear it: rogo-admin clear prod"
expect_out "then clear it: rogo-admin clear prod (or, with the admin down: rm -r $T/shyfox/rogo/_prod/.deploy/lock)"
[ -d "$T/shyfox/rogo/_prod/.deploy/lock" ] || fail "the stale lock was removed"
end

begin "lock: a rollback is refused by it too; status is not"
sleep 30 & holder=$!
mkdir -p "$T/shyfox/rogo/_prod/.deploy/lock"
printf '%s\n' "$holder" >"$T/shyfox/rogo/_prod/.deploy/lock/pid"
OUT="$(SOURCE_ROOT="$T" "$DEPLOY" rollback shyfox/rogo 2>&1)"; RC=$?
expect_rc 1
expect_refused "is locked by pid $holder"
OUT="$(SOURCE_ROOT="$T" "$DEPLOY" status shyfox/rogo 2>&1)"; RC=$?
expect_rc 0
expect_out "product:  shyfox/rogo"
kill "$holder" 2>/dev/null; wait "$holder" 2>/dev/null
end

begin "lock: released after a deploy, a failed one included"
run_deploy
expect_rc 0
[ ! -e "$T/shyfox/rogo/_prod/.deploy/lock" ] || fail "the lock outlived a passed deploy"
touch "$T/shyfox/rogo/_prod/verify-fails"
run_deploy
expect_rc 1
[ ! -e "$T/shyfox/rogo/_prod/.deploy/lock" ] || fail "the lock outlived a failed deploy"
end

begin "lock: prod and develop lock separately"
mkdir -p "$T/shyfox/rogo/_develop/.deploy/lock"
printf '%s\n' "$$" >"$T/shyfox/rogo/_develop/.deploy/lock/pid"
run_deploy
expect_rc 0
expect_out "PASS"
end

begin "lock: a dry run neither takes nor waits on it, and says what it found"
sleep 30 & holder=$!
mkdir -p "$T/shyfox/rogo/_prod/.deploy/lock"
printf '%s\n' "$holder" >"$T/shyfox/rogo/_prod/.deploy/lock/pid"
run_deploy --dry-run
expect_rc 0
expect_out "dry run: $T/shyfox/rogo/_prod/.deploy/lock is held (pid $holder) — a real deploy would be refused"
[ "$(cat "$T/shyfox/rogo/_prod/.deploy/lock/pid")" = "$holder" ] || fail "a dry run touched the lock"
kill "$holder" 2>/dev/null; wait "$holder" 2>/dev/null
end

# ── named instances: _prod-2 (_plans/deploy-instances.md 1.3) ─────────────────
#
# A second production instance is `_prod-2/` with ROGO_ENV=prod, its own
# ROGO_PROJECT and every PROD_*_PORT, beside its checkout `_repos/rogo-mvp-prod-2`.
# "Shared with prod" puts `_prod` (with its records) beside it and marks prod's
# host ports as taken (`bound-ports`, the docker stub's knob).

PROD_PORTS="8080 5436 6381 7233 8233 3501 3502 4318 4317 9595 3505"
instance_env() {  # instance_env <proxy port> [<port offset>] — prod-2's .env tail
  local p="$1" o="${2:-0}"
  INSTANCE_ENV="PUBLIC_HOST=https://box.test.invalid:5443
ROGO_DOCKER_GID=984
ROGO_ENV=prod
ROGO_PROJECT=rogo-core-prod-2
PROD_PROXY_PORT=$p
PROD_POSTGRES_PORT=$((5436 + o))
PROD_REDIS_PORT=$((6381 + o))
PROD_TEMPORAL_PORT=$((7233 + o))
PROD_TEMPORAL_UI_PORT=$((8233 + o))
PROD_LOKI_PORT=$((3501 + o))
PROD_TEMPO_PORT=$((3502 + o))
PROD_TEMPO_OTLP_HTTP_PORT=$((4318 + o))
PROD_TEMPO_OTLP_GRPC_PORT=$((4317 + o))
PROD_PROMETHEUS_PORT=$((9595 + o))
PROD_GRAFANA_PORT=$((3505 + o))"
}
# `_prod` beside it, deployed, its ports held by its running stack.
prod_beside() {
  local prod="$T/shyfox/rogo-core/_repos/rogo-core-prod"
  mkdir -p "$prod/.deploy" "$T/shyfox/rogo-core/_prod"
  printf 'SHA_CURRENT=%s\nAT=2026-10-01T00:00:00Z\n' "$OLD" >"$prod/.deploy/current"
  printf '%s\n' $PROD_PORTS >"$T/stub/bound-ports"
}
# Every compose call ran in <project>, and nothing addressed prod's project `rogo`.
expect_only_project() {
  local pins
  pins="$(normalised_log | sed -n 's/^  COMPOSE_PROJECT_NAME=//p' | sort -u | tr '\n' ' ')"
  [ "$pins" = "$1 " ] || fail "compose ran in project(s) '$pins', expected only '$1'"
  log_lacks "com.docker.compose.project=rogo-core-prod --filter"
  log_lacks " -p rogo-core-prod "
}
prod_untouched() {
  grep -qx "SHA_CURRENT=$OLD" "$T/shyfox/rogo-core/_repos/rogo-core-prod/.deploy/current" || fail "prod's record changed"
  [ ! -e "$T/shyfox/rogo-core/_repos/rogo-core-prod/.deploy/previous" ] || fail "prod's record rotated"
  [ ! -e "$T/shyfox/rogo-core/_prod/admin" ] || fail "the deploy wrote into _prod"
}

instance_env 18080 10000
begin_release prod-2 "named instance: its own project and ports beside prod, verified on them, the instance in its env"
prod_beside
RUN_ENV=(ROGO_INSTANCE_ID=i-20261025-prod2 ROGO_INSTANCE_NAME=prod-2)
run_release --no-check
expect_rc 0
expect_out "rogo: verify PASS"
expect_only_project rogo-core-prod-2
log_has "curl -fsS http://127.0.0.1:18080/livez"
log_has "curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:18080/api/change-requests"
log_has "docker ps -aq --filter label=com.docker.compose.project=rogo-core-prod-2 --filter label=com.docker.compose.service=janitor"
log_lacks "127.0.0.1:8080"
grep -qx "ROGO_INSTANCE_ID=i-20261025-prod2" "$T/shyfox/rogo-core/_repos/rogo-core-prod-2/.deploy/env" || fail ".deploy/env lacks the instance id"
grep -qx "ROGO_INSTANCE_NAME=prod-2" "$T/shyfox/rogo-core/_repos/rogo-core-prod-2/.deploy/env" || fail ".deploy/env lacks the instance name (the folder's)"
grep -qx "ROGO_ADMIN_DIR=$T/shyfox/rogo-core/_prod-2/admin" "$T/shyfox/rogo-core/_repos/rogo-core-prod-2/.deploy/env.rogo" || fail "env.rogo lacks prod-2's admin folder"
[ -d "$T/shyfox/rogo-core/_prod-2/admin" ] || fail "_prod-2/admin was not created"
grep -qx "SHA_CURRENT=$SHA" "$T/shyfox/rogo-core/_repos/rogo-core-prod-2/.deploy/current" || fail "prod-2 did not record the deploy"
prod_untouched
end

instance_env 8080
PREV_FROM=fixed-port
begin_release prod-2 "named instance on its own machine: rollback to a fixed-port SHA runs its old recipe in prod-2's project"
printf 'SHA_CURRENT=%s\n' "$SHA" >"$T/shyfox/rogo-core/_repos/rogo-core-prod-2/.deploy/current"
printf 'SHA_CURRENT=%s\n' "$PREV" >"$T/shyfox/rogo-core/_repos/rogo-core-prod-2/.deploy/previous"
[ "$(git -C "$T/shyfox/rogo-core/_repos/rogo-core-prod-2" show "$PREV:docker-compose.prod.yml" | grep -c '127.0.0.1:8080:8080')" -gt 0 ] || fail "previous proxy port is not fixed"
on_box "$PREV"
run_rollback --no-check
expect_rc 0
expect_out "rogo: verify PASS"
expect_only_project rogo-core-prod-2
log_has "curl -fsS http://127.0.0.1:8080/livez"
grep -qx "SHA_CURRENT=$PREV" "$T/shyfox/rogo-core/_repos/rogo-core-prod-2/.deploy/current" || fail "the rollback was not recorded"
end

instance_env 18080 10000
begin_release prod-2 "named instance sharing prod's machine: rollback to a fixed-port SHA fails at bind, loudly, never inside prod's project"
prod_beside
printf 'SHA_CURRENT=%s\n' "$SHA" >"$T/shyfox/rogo-core/_repos/rogo-core-prod-2/.deploy/current"
printf 'SHA_CURRENT=%s\n' "$PREV" >"$T/shyfox/rogo-core/_repos/rogo-core-prod-2/.deploy/previous"
on_box "$PREV"
run_rollback --no-check
expect_rc 1
expect_out "port is already allocated (stub, project rogo-core-prod-2)"
expect_not_out "── PASS"
expect_only_project rogo-core-prod-2
grep -qx "SHA_CURRENT=$SHA" "$T/shyfox/rogo-core/_repos/rogo-core-prod-2/.deploy/current" || fail "a failed rollback moved prod-2's record"
prod_untouched
end
PREV_FROM=""

instance_env 18080 10000
INSTANCE_ENV="$(printf '%s\n' "$INSTANCE_ENV" | grep -v -e '^ROGO_PROJECT=' -e '^PROD_REDIS_PORT=' -e '^PROD_GRAFANA_PORT=')"
begin_release prod-2 "REFUSED: a prod-role folder not named prod without ROGO_PROJECT and every port, naming each"
run_release --no-check
expect_rc 1
expect_refused "_prod-2 (ROGO_ENV=prod) lacks ROGO_PROJECT PROD_REDIS_PORT PROD_GRAFANA_PORT"
log_lacks "docker compose"
end

instance_env 18080 10000
INSTANCE_ENV="$(printf '%s\n' "$INSTANCE_ENV" | sed 's/^PROD_LOKI_PORT=.*/PROD_LOKI_PORT=loki/')"
begin_release prod-2 "REFUSED: a port that is not a number counts as missing"
run_release --no-check
expect_rc 1
expect_refused "_prod-2 (ROGO_ENV=prod) lacks PROD_LOKI_PORT"
end

instance_env 18080 10000
INSTANCE_ENV="$(printf '%s\n' "$INSTANCE_ENV" | sed 's/^ROGO_PROJECT=.*/ROGO_PROJECT=rogo/')"
begin_release prod-2 "REFUSED: a named instance in prod's own compose project"
run_release --no-check
expect_rc 1
expect_refused "_prod-2 uses prod's compose project 'rogo'"
end

INSTANCE_ENV="PUBLIC_HOST=https://box.test.invalid:7443
ROGO_ENV=develop
SHARED_COMPOSE_PROJECT=rogo-core-local
DEVELOP_ORIGIN=https://box.test.invalid:7443
DEV_GRAFANA_URL=https://box.test.invalid:13505
ROGO_CR_SEEDS=/seeds"
begin_release develop-2 "REFUSED: a develop-role folder not named develop"
run_release --no-check
expect_rc 1
expect_refused "_develop-2 is develop-role but not named develop"
log_lacks "docker compose"
end
INSTANCE_ENV=""

# The deployer's side: the branch follows the role, a longer instance name's
# checkout is never another's, and the name is held to its shape.

begin "deployer: a named instance's branch follows its role (ROGO_ENV=prod -> main)"
mkdir -p "$T/shyfox/rogo/_prod-2"
cp -R "$T/shyfox/rogo/_repos/rogo-prod" "$T/shyfox/rogo/_repos/rogo-prod-2"
printf 'PUBLIC_HOST=test.invalid\nROGO_ENV=prod\n' >"$T/shyfox/rogo/_prod-2/.env"; chmod 600 "$T/shyfox/rogo/_prod-2/.env"
OUT="$(SOURCE_ROOT="$T" "$DEPLOY" shyfox/rogo prod-2 --dry-run 2>&1)"; RC=$?
expect_out "would run: git -C $T/shyfox/rogo/_repos/rogo-prod-2 fetch -q origin main"
printf 'PUBLIC_HOST=test.invalid\n' >"$T/shyfox/rogo/_prod-2/.env"
OUT="$(SOURCE_ROOT="$T" "$DEPLOY" shyfox/rogo prod-2 --dry-run 2>&1)"; RC=$?
expect_out "would run: git -C $T/shyfox/rogo/_repos/rogo-prod-2 fetch -q origin prod-2"
end

begin "deployer: _repos/*-eu-prod is eu-prod's checkout, never prod's"
mkdir -p "$T/shyfox/rogo/_eu-prod"
cp -R "$T/shyfox/rogo/_repos/rogo-prod" "$T/shyfox/rogo/_repos/rogo-eu-prod"
printf 'PUBLIC_HOST=test.invalid\nROGO_ENV=prod\n' >"$T/shyfox/rogo/_eu-prod/.env"; chmod 600 "$T/shyfox/rogo/_eu-prod/.env"
run_deploy
expect_rc 0
expect_not_out "two deploy checkouts"
expect_out "repo=rogo-prod sha="
OUT="$(SOURCE_ROOT="$T" "$DEPLOY" shyfox/rogo eu-prod --sha "$SHA" --no-check 2>&1)"; RC=$?
expect_rc 0
expect_out "repo=rogo-eu-prod sha="
[ -e "$T/shyfox/rogo/_repos/rogo-eu-prod/.deploy/current" ] || fail "eu-prod's checkout has no record"
end

begin "deployer: an environment folder whose name is not an instance name is refused"
mkdir -p "$T/shyfox/rogo/_Prod_2"
OUT="$(SOURCE_ROOT="$T" "$DEPLOY" shyfox/rogo Prod_2 --sha "$SHA" 2>&1)"; RC=$?
expect_rc 1
expect_out "'Prod_2' is not an instance name"
end

begin "deployer preserves the admin instance and image references"
cat >>"$T/shyfox/rogo/_repos/rogo-prod/_rogo/deploy.sh" <<'EOF'
build() { echo "recipe saw instance '${ROGO_INSTANCE_ID:-}' '${ROGO_INSTANCE_NAME:-}' api='${ROGO_API_IMAGE_REF:-unset}' id='${ROGO_API_IMAGE_ID:-unset}'"; }
EOF
git -C "$T/shyfox/rogo/_repos/rogo-prod" -c user.name=test -c user.email=test@example.invalid commit -q -am instance
SHA="$(git -C "$T/shyfox/rogo/_repos/rogo-prod" rev-parse HEAD)"
run_deploy
expect_out "recipe saw instance 'i-test' 'test-instance' api='unset' id='unset'"
OUT="$(ROGO_INSTANCE_ID=i-1 ROGO_INSTANCE_NAME=prod-1 ROGO_API_IMAGE_REF=r/rogo-api@sha256:a ROGO_API_IMAGE_ID=sha256:c SOURCE_ROOT="$T" "$DEPLOY" shyfox/rogo --sha "$SHA" --no-check 2>&1)"; RC=$?
expect_rc 0
expect_out "recipe saw instance 'i-1' 'prod-1' api='r/rogo-api@sha256:a' id='sha256:c'"
end

begin "the deployer's own .deploy/ never makes the checkout dirty, even where .gitignore lacks it"
repo="$T/shyfox/rogo/_repos/rogo-prod"
rm -f "$repo/.gitignore"
if [ -n "$(git -C "$repo" ls-files .gitignore)" ]; then
  git -C "$repo" -c user.name=test -c user.email=test@example.invalid commit -qam "no .deploy rule"
fi
from="$(git -C "$repo" rev-parse HEAD)"
printf 'three\n' >"$repo/three.txt"
git -C "$repo" add three.txt
git -C "$repo" -c user.name=test -c user.email=test@example.invalid commit -qm three
SHA="$(git -C "$repo" rev-parse HEAD)"
git -C "$repo" checkout -q --detach "$from"
mkdir -p "$repo/.deploy"; printf 'SHA_CURRENT=%s\n' "$from" >"$repo/.deploy/current"
[ -n "$(git -C "$repo" status --porcelain)" ] || fail "the fixture's .deploy/ should show as untracked"
run_deploy
expect_not_out "is not clean"
expect_out "moving $repo to ${SHA:0:7}"
[ "$(git -C "$repo" rev-parse HEAD)" = "$SHA" ] || fail "the checkout was not moved to $SHA"
end

# ── result ─────────────────────────────────────────────────────────────────────

printf '\n%d passed, %d failed\n' "$PASS" "$FAIL"
if [ "$FAIL" -gt 0 ]; then
  printf 'failed: %s\n' "${FAILED[@]}"
  exit 1
fi
