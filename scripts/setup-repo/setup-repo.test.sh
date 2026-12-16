#!/usr/bin/env bash
# Tests for `setup-repo`'s named-instance support (_plans/deploy-instances.md 1.3):
# the tree check accepts `_<name>/` beside the four folders only as an instance,
# a deploy checkout's branch follows the instance's ROLE (`ROGO_ENV` in its
# `.env`), a checkout of a longer instance (`<repo>-eu-prod` beside `_eu-prod/`)
# is never `prod`'s — and today's three-environment layout is unchanged. And
# (_plans/central-admin/second-prod-instance-and-demo-repo.md, Phase 6) the
# governing stack is resolved from its folder's `.env`: a named prod instance
# (`--govern prod-mac04`) is `rogo-prod-mac04-api-1`, gets its binds in
# `_prod-mac04/mounts.yml` and is never recreated; local, develop and prod
# resolve as before.
#
#   scripts/setup-repo/setup-repo.test.sh
#
# Each case builds `$T/acme/widgets/` in a temp directory (SOURCE_ROOT=$T): a
# bare `origin.git` with `main` and `develop` (one commit apart), and an empty
# product folder. setup-repo runs with `--govern none` and a local origin, so no
# Rogo stack, no ports.md and no GitHub are involved; docker, ssh, curl and pnpm
# are stubs on PATH that record any call, and every case asserts there was none.
# Section (5) governs instead, against a Rogo product made in the same temp
# directory, with a docker stub that plays the stack (see there).
# Part of the post-deploy `tests` suite (`scripts/test-deploy.sh --post-deploy`); no Docker, no network.

set -uo pipefail
# Every case runs under the C locale, as the admin's build does (its ssh session carries no
# LANG): ports.md's en dash must still match there.
export LC_ALL=C
unset LANG

HERE="$(cd "$(dirname "$0")" && pwd)"
SETUP="$HERE/setup-repo"
# Physical and normalized (`pwd -P`): setup-repo finds Rogo's product from its own
# resolved path (`readlink -f`), so a SOURCE_ROOT spelled through a symlink
# (macOS's /var) or with a `//` in it would not be a prefix of it.
TMP_ROOT="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/setup-repo-test.XXXXXX")" && pwd -P)"
trap 'rm -rf "$TMP_ROOT"' EXIT

PASS=0
FAIL=0
FAILED=()
T=""      # the current case's SOURCE_ROOT
P=""      # its product folder
MAIN=""   # origin/main
DEV=""    # origin/develop
OUT=""
RC=0
CASE=""
CASE_OK=1

g() { git -c user.name=test -c user.email=test@example.invalid -c init.defaultBranch=main "$@"; }

begin() {
  CASE="$1"; CASE_OK=1
  T="$TMP_ROOT/case$((PASS + FAIL + 1))"
  P="$T/acme/widgets"
  mkdir -p "$P" "$T/bin"
  g init -q --bare "$T/origin.git"
  local w="$T/work"
  g clone -q "$T/origin.git" "$w" 2>/dev/null
  printf '.deploy/\n.env\n' >"$w/.gitignore"
  printf 'one\n' >"$w/file"
  g -C "$w" add .gitignore file
  g -C "$w" commit -q -m one
  g -C "$w" push -q origin HEAD:main
  MAIN="$(g -C "$w" rev-parse HEAD)"
  printf 'two\n' >>"$w/file"
  g -C "$w" commit -q -am two
  g -C "$w" push -q origin HEAD:develop
  DEV="$(g -C "$w" rev-parse HEAD)"
  local tool
  for tool in docker ssh curl pnpm; do
    printf '#!/usr/bin/env bash\nprintf "%%s %%s\\n" %s "$*" >>"%s/calls"\nexit 97\n' "$tool" "$T" >"$T/bin/$tool"
    chmod +x "$T/bin/$tool"
  done
}

instance_env() {  # instance_env <name> <role> — `_<name>/.env`, mode 600, before the run
  mkdir -p "$P/_$1"
  printf 'PUBLIC_HOST=box.example.invalid\nROGO_ENV=%s\n' "$2" >"$P/_$1/.env"
  chmod 600 "$P/_$1/.env"
}

run_setup() {  # run_setup [flags…] — always --govern none, local origin
  OUT="$(PATH="$T/bin:$PATH" SOURCE_ROOT="$T" "$SETUP" "$P" "$T/origin.git" widgets --govern none "$@" 2>&1)"
  RC=$?
}

fail() { CASE_OK=0; printf '    FAIL: %s\n' "$*"; }
expect_rc()      { [ "$RC" -eq "$1" ] || fail "exit $RC, expected $1"; }
expect_out()     { grep -qF -- "$1" <<<"$OUT" || fail "output lacks: $1"; }
expect_not_out() { ! grep -qF -- "$1" <<<"$OUT" || fail "output has: $1"; }
expect_ok()      { grep -qF -- "  ok    $1" <<<"$OUT" || fail "no ok line: $1"; }
expect_check_fail() { grep -qF -- "  FAIL  $1" <<<"$OUT" || fail "no FAIL line: $1"; }
expect_no_fails()   { ! grep -q '^  FAIL  ' <<<"$OUT" || fail "a check FAILed: $(grep '^  FAIL  ' <<<"$OUT" | head -n1)"; }
expect_at() {  # expect_at <env> <sha> — _repos/widgets-<env> is detached there
  local dir="$P/_repos/widgets-$1" head
  [ -d "$dir/.git" ] || { fail "no _repos/widgets-$1"; return; }
  head="$(git -C "$dir" rev-parse HEAD)"
  [ "$head" = "$2" ] || fail "widgets-$1 is at ${head:0:7}, expected ${2:0:7}"
  ! git -C "$dir" symbolic-ref -q HEAD >/dev/null || fail "widgets-$1 is on a branch, not detached"
}
expect_no_tool_calls() {
  [ ! -s "$T/calls" ] || fail "stubbed tools were called: $(tr '\n' ';' <"$T/calls")"
}

end() {
  if [ "$CASE_OK" -eq 1 ]; then
    PASS=$((PASS + 1)); printf 'ok   %s\n' "$CASE"
  else
    FAIL=$((FAIL + 1)); FAILED+=("$CASE"); printf 'FAIL %s\n' "$CASE"
    printf '%s\n' "$OUT" | sed 's/^/    | /'
  fi
}

TREE="the tree is _develop _local _prod _repos, plus named instance folders (R6)"

# ── (4) today's three-environment layout ─────────────────────────────────────

begin "three environments: folders, checkouts at main/develop, every check ok"
run_setup
expect_rc 0
expect_ok "$TREE"
expect_ok "exactly one _repos/*-prod (R7)"
expect_ok "exactly one _repos/*-develop (R7)"
expect_ok "no checkout or .env for an environment this repo does not deploy (§7.6)"
expect_no_fails
expect_at prod "$MAIN"
expect_at develop "$DEV"
[ "$(cd "$P" && ls -d _* | tr '\n' ' ')" = "_develop _local _prod _repos " ] || fail "tree is $(cd "$P" && ls -d _* | tr '\n' ' ')"
expect_no_tool_calls
end

begin "three environments, re-run: everything exists, nothing moves, still ok"
run_setup
run_setup
expect_rc 0
expect_out "exists  _repos/widgets-prod"
expect_out "_prod/.env — left untouched"
expect_ok "$TREE"
expect_no_fails
expect_at prod "$MAIN"
expect_at develop "$DEV"
expect_no_tool_calls
end

begin "three environments with _prod/.env ROGO_ENV=prod and _develop/.env ROGO_ENV=develop"
instance_env prod prod
instance_env develop develop
run_setup
expect_rc 0
expect_no_fails
expect_at prod "$MAIN"
expect_at develop "$DEV"
expect_no_tool_calls
end

# ── (1) the tree check ───────────────────────────────────────────────────────

begin "tree: a named instance this run deploys (_prod-2) is accepted"
instance_env prod-2 prod
run_setup --envs local,develop,prod,prod-2
expect_rc 0
expect_ok "$TREE"
expect_no_fails
expect_no_tool_calls
end

begin "tree: an instance folder holding its own .env, not deployed by this repo, is accepted"
# Another repo of the product deploys eu-prod (`_repos/other-eu-prod`), so its
# `.env` is not a stray either.
run_setup
instance_env eu-prod prod
g clone -q "$T/origin.git" "$P/_repos/other-eu-prod" 2>/dev/null
run_setup
expect_rc 0
expect_ok "$TREE"
expect_ok "no checkout or .env for an environment this repo does not deploy (§7.6)"
expect_no_fails
expect_no_tool_calls
end

begin "tree: a stray folder (no .env, not deployed) fails the check"
mkdir -p "$P/_stuff"
run_setup
expect_rc 1
expect_check_fail "$TREE — got: _develop _local _prod _repos _stuff — not an instance: _stuff"
expect_no_tool_calls
end

begin "tree: a folder not of the instance shape fails even with a .env"
mkdir -p "$P/_Bad_Name"
printf 'ROGO_ENV=prod\n' >"$P/_Bad_Name/.env"
run_setup
expect_rc 1
expect_check_fail "$TREE"
expect_out "not an instance: _Bad_Name"
expect_no_tool_calls
end

# ── (2) the branch follows the role ──────────────────────────────────────────

begin "branch: _prod-2/.env ROGO_ENV=prod clones widgets-prod-2 at main"
instance_env prod-2 prod
run_setup --envs local,develop,prod,prod-2
expect_rc 0
expect_out "detached at origin/main"
expect_at prod-2 "$MAIN"
expect_at prod "$MAIN"
expect_at develop "$DEV"
expect_ok "exactly one _repos/*-prod-2 (R7)"
expect_ok "exactly one _repos/*-prod (R7)"
expect_no_fails
expect_no_tool_calls
end

begin "branch: a develop-role environment follows develop, not main"
instance_env develop develop
run_setup --envs local,develop
expect_rc 0
expect_at develop "$DEV"
expect_no_fails
expect_no_tool_calls
end

begin "branch: prod-2 with no .env yet follows its name — no such branch, refused"
run_setup --envs local,develop,prod,prod-2
expect_rc 1
expect_out "origin has no branch 'prod-2' for environment 'prod-2'"
[ ! -e "$P/_repos/widgets-prod-2" ] || fail "widgets-prod-2 was made"
expect_no_tool_calls
end

begin "branch: --branch-for prod-2=main covers the first run, before its .env exists"
run_setup --envs local,develop,prod,prod-2 --branch-for prod-2=main
expect_rc 0
expect_at prod-2 "$MAIN"
expect_out "wrote   _prod-2/.env (600)"
expect_ok "$TREE"
expect_no_fails
expect_no_tool_calls
end

# ── (3) a longer instance's checkout is never prod's ─────────────────────────

begin "longer instance: _repos/widgets-eu-prod beside _eu-prod/ is not a second prod checkout"
instance_env eu-prod prod
run_setup --envs local,develop,prod,eu-prod
expect_rc 0
expect_at eu-prod "$MAIN"
expect_at prod "$MAIN"
expect_ok "exactly one _repos/*-prod (R7)"
expect_ok "exactly one _repos/*-eu-prod (R7)"
expect_not_out "found 2"
expect_no_fails
expect_no_tool_calls
end

begin "longer instance: another repo's _repos/other-eu-prod is neither prod's nor a stray"
run_setup
instance_env eu-prod prod
g clone -q "$T/origin.git" "$P/_repos/other-eu-prod" 2>/dev/null
run_setup
expect_rc 0
expect_ok "exactly one _repos/*-prod (R7)"
expect_ok "no checkout or .env for an environment this repo does not deploy (§7.6)"
expect_no_fails
expect_no_tool_calls
end

begin "longer instance: without _eu-prod/, _repos/other-eu-prod IS counted against prod"
# The rule keys on the folder: with no `_eu-prod/`, nothing makes the checkout
# another instance's, so prod has two — as before named instances existed.
run_setup
g clone -q "$T/origin.git" "$P/_repos/other-eu-prod" 2>/dev/null
run_setup
expect_rc 1
expect_check_fail "exactly one _repos/*-prod (R7) — found 2"
expect_no_tool_calls
end

# ── (5) the governing stack, resolved from its folder's .env ─────────────────
#
# `--govern <stack>` against a Rogo product on the case's own box: setup-repo is
# copied to `$T/shyfox/rogo/_repos/rogo-mvp/scripts/setup-repo/`, so the bind
# files it finds are `$T/shyfox/rogo/_<env>/mounts.yml` (and the clone's
# `docker-compose.override.yml` for local). docker is a stub that answers for
# the containers listed in `$T/running` — `local` for the edit clone's stack —
# as running, with nothing mounted, and plays register-repo.ts; every call is
# recorded. ssh, curl and pnpm still must not be called.

R=""        # the case's Rogo product folder
GSETUP=""   # setup-repo inside it

rogo_box() {  # rogo_box — Rogo's product and checkout on the case's box, and the smarter docker stub
  R="$T/shyfox/rogo"
  mkdir -p "$R/_repos/rogo-mvp/scripts/setup-repo"
  cp "$SETUP" "$R/_repos/rogo-mvp/scripts/setup-repo/setup-repo"
  GSETUP="$R/_repos/rogo-mvp/scripts/setup-repo/setup-repo"
  : >"$T/running"
  cat >"$T/bin/docker" <<'STUB'
#!/usr/bin/env bash
T="$(cd "$(dirname "$0")/.." && pwd)"
printf 'docker %s\n' "${*//$'\n'/ }" >>"$T/calls"   # one line per call: tsx -e scripts span several
running() { grep -qxF "$1" "$T/running"; }
row() {
  printf 'acme/acme/widgets/widgets/widgets\tdefaultBranch=develop\tclonePath=acme/widgets/_repos/widgets\trepoUrl=%s\tallowDirectMerge=true\tenvPath=(default)\trequiredScripts=[]\tverificationScripts={}\tchangeRequests=0\n' "$T/origin.git"
}
case "$1 $2" in
  "inspect -f")
    running "$4" && { echo true; exit 0; }
    echo "Error: No such object: $4" >&2; exit 1 ;;
  "compose ps")
    running local && printf 'local-%s\n' "${*: -1}"
    exit 0 ;;
esac
case "$*" in
  inspect*'.Config.Labels'*)
    case "$*" in
      *'compose.project.working_dir'*)      echo /wd ;;
      *'compose.project.config_files'*)     echo /wd/docker-compose.yml ;;
      *'compose.project.environment_file'*) echo ;;
      *'compose.project"'*)                 echo "${2%-api*}" ;;
    esac ;;
  inspect*) : ;;                                    # nothing mounted
  *'register-repo.ts show'*|*'register-repo.ts register'*) row ;;
  *"owners"*) printf 'owners\t0\n' ;;
  compose*' up '*) : ;;
  *) exit 97 ;;
esac
exit 0
STUB
  chmod +x "$T/bin/docker"
}

stack_folder() {  # stack_folder <env> <api service> [.env line…] — `_<env>/mounts.yml` (+ .env)
  local env="$1" api="$2" worker="${2/api/worker}"; shift 2
  mkdir -p "$R/_$env"
  printf 'services:\n  %s:\n    environment: {}\n  %s:\n    environment: {}\n' "$api" "$worker" >"$R/_$env/mounts.yml"
  if [ $# -gt 0 ]; then
    printf '%s\n' "$@" >"$R/_$env/.env"
    chmod 600 "$R/_$env/.env"
  fi
}

run_govern() {  # run_govern <stacks> [flags…] — Rogo's setup-repo on the case's box, local origin
  OUT="$(PATH="$T/bin:$PATH" SOURCE_ROOT="$T" "$GSETUP" "$P" "$T/origin.git" widgets --envs local --govern "$@" 2>&1)"
  RC=$?
}

# shellcheck disable=SC2016  # the line as the bind file spells it, unexpanded
BIND='      - ${ROGO_SOURCE_ROOT}/acme/widgets/_repos:${ROGO_SOURCE_ROOT}/acme/widgets/_repos'

expect_called()     { grep -qF -- "$1" "$T/calls" 2>/dev/null || fail "no call: $1"; }
expect_not_called() { ! grep -qF -- "$1" "$T/calls" 2>/dev/null || fail "called: $(grep -F -- "$1" "$T/calls" | head -n1)"; }
expect_only_docker_calls() {
  ! grep -qvE '^docker ' "$T/calls" 2>/dev/null || fail "non-docker tools were called: $(grep -vE '^docker ' "$T/calls" | tr '\n' ';')"
}
expect_bind_in() {  # expect_bind_in <file> <service…> — the _repos bind under each
  local svc
  for svc in "${@:2}"; do
    awk -v svc="$svc" -v bind="$BIND" '
      $0 == "  " svc ":" { inblk = 1; next }
      inblk && $0 !~ /^    / { inblk = 0 }
      inblk && $0 == bind { found = 1 }
      END { exit found ? 0 : 1 }' "$1" || fail "no _repos bind under $svc in ${1#"$T"/}"
  done
}

begin "govern prod-mac04: a named prod instance resolves rogo-prod-mac04-api-1, reads its mounts.yml, is not recreated"
rogo_box
stack_folder prod api
cp "$R/_prod/mounts.yml" "$T/prod-mounts.before"
stack_folder prod-mac04 api ROGO_ENV=prod ROGO_PROJECT=rogo-prod-mac04 PROD_PROXY_PORT=8080
printf 'rogo-prod-mac04-api-1\nrogo-prod-mac04-worker-1\n' >"$T/running"
run_govern prod-mac04
expect_rc 0
expect_called "docker inspect -f {{.State.Running}} rogo-prod-mac04-api-1"
expect_called "docker inspect -f {{.State.Running}} rogo-prod-mac04-worker-1"
expect_not_called "rogo-prod-mac04-api-prod-mac04-1"
expect_called "docker exec -i -u node -e NODE_OPTIONS= rogo-prod-mac04-api-1 pnpm --filter @rogo/api exec tsx scripts/register-repo.ts register"
expect_out "added   shyfox/rogo/_prod-mac04/mounts.yml  api  _repos"
expect_out "added   shyfox/rogo/_prod-mac04/mounts.yml  worker  _repos"
expect_bind_in "$R/_prod-mac04/mounts.yml" api worker
cmp -s "$T/prod-mounts.before" "$R/_prod/mounts.yml" || fail "_prod/mounts.yml changed"
expect_out "pending prod-mac04: not recreated here — rogo-deploy shyfox/rogo prod-mac04 makes the bind take"
expect_not_out "recreate prod-mac04"
expect_not_called "docker compose"
expect_out "set     prod-mac04: acme/acme/widgets/widgets/widgets"
expect_ok "prod-mac04: repository row — defaultBranch=develop clonePath=acme/widgets/_repos/widgets (§7.2)"
expect_out "prod-mac04 takes it on its next deploy: rogo-deploy shyfox/rogo prod-mac04"
expect_not_out "its api container is not running"
expect_no_fails
expect_only_docker_calls
end

begin "govern prod-mac04, stopped: reported down under its own name, the row FAILs, still not recreated"
rogo_box
stack_folder prod-mac04 api ROGO_ENV=prod ROGO_PROJECT=rogo-prod-mac04
run_govern prod-mac04
expect_rc 1
expect_called "docker inspect -f {{.State.Running}} rogo-prod-mac04-api-1"
expect_out "skip    prod-mac04: api/worker not running"
expect_out "FAIL    prod-mac04: its api container is not running"
expect_bind_in "$R/_prod-mac04/mounts.yml" api worker
expect_not_called "docker compose"
expect_only_docker_calls
end

begin "govern prod-mac04 without its .env: refused before anything is written"
rogo_box
mkdir -p "$R/_prod-mac04"
printf 'services:\n  api:\n    environment: {}\n' >"$R/_prod-mac04/mounts.yml"
run_govern prod-mac04
expect_rc 1
expect_out "shyfox/rogo/_prod-mac04/.env does not exist"
[ ! -e "$P/_repos/widgets" ] || fail "_repos/widgets was cloned"
[ ! -e "$T/ports.md" ] || fail "ports.md was written"
expect_not_called "docker"
end

begin "govern prod-mac04 with ROGO_ENV=prod but no ROGO_PROJECT: refused (the recipe's rule)"
rogo_box
stack_folder prod-mac04 api ROGO_ENV=prod
run_govern prod-mac04
expect_rc 1
expect_out "names no ROGO_PROJECT"
[ ! -e "$T/ports.md" ] || fail "ports.md was written"
expect_not_called "docker"
end

begin "govern prod-mac04 with ROGO_PROJECT=rogo: refused — that is prod's project"
rogo_box
stack_folder prod-mac04 api ROGO_ENV=prod ROGO_PROJECT=rogo
run_govern prod-mac04
expect_rc 1
expect_out "sets ROGO_PROJECT=rogo — that is prod's own compose project"
expect_not_called "docker"
end

begin "govern prod: rogo-api-1, _prod/mounts.yml, not recreated — as before"
rogo_box
stack_folder prod api
printf 'rogo-api-1\nrogo-worker-1\n' >"$T/running"
run_govern prod
expect_rc 0
expect_called "docker inspect -f {{.State.Running}} rogo-api-1"
expect_called "docker exec -i -u node -e NODE_OPTIONS= rogo-api-1 pnpm --filter @rogo/api exec tsx scripts/register-repo.ts register"
expect_bind_in "$R/_prod/mounts.yml" api worker
expect_out "pending prod: not recreated here — rogo-deploy shyfox/rogo makes the bind take"
expect_out "prod takes it on its next deploy: rogo-deploy shyfox/rogo"
expect_not_called "docker compose"
expect_no_fails
expect_only_docker_calls
end

begin "govern prod with _prod/.env ROGO_ENV=prod and no ROGO_PROJECT: still rogo-api-1"
rogo_box
stack_folder prod api ROGO_ENV=prod
printf 'rogo-api-1\nrogo-worker-1\n' >"$T/running"
run_govern prod
expect_rc 0
expect_called "docker exec -i -u node -e NODE_OPTIONS= rogo-api-1 "
expect_not_called "docker compose"
expect_no_fails
end

begin "govern develop: rogo-develop-api-develop-1, _develop/mounts.yml, recreated — as before"
rogo_box
stack_folder develop api-develop ROGO_ENV=develop SHARED_COMPOSE_PROJECT=rogo-local
printf 'rogo-develop-api-develop-1\nrogo-develop-worker-develop-1\n' >"$T/running"
run_govern develop
expect_rc 0
expect_called "docker inspect -f {{.State.Running}} rogo-develop-api-develop-1"
expect_called "docker exec -i -u node -e NODE_OPTIONS= rogo-develop-api-develop-1 pnpm --filter @rogo/api exec tsx scripts/register-repo.ts register"
expect_bind_in "$R/_develop/mounts.yml" api-develop worker-develop
expect_out "recreate develop: api and worker"
expect_out "done    develop"
expect_called "docker compose -p rogo-develop --project-directory /wd -f /wd/docker-compose.yml -f $R/_develop/mounts.yml up -d --no-deps --no-build --wait --wait-timeout 300 api-develop worker-develop"
expect_no_fails
expect_only_docker_calls
end

begin "govern local: the edit clone's compose, its override file, recreated — as before"
rogo_box
printf 'services:\n  api:\n    environment: {}\n  worker:\n    environment: {}\n' >"$R/_repos/rogo-mvp/docker-compose.override.yml"
printf 'local\n' >"$T/running"
run_govern local
expect_rc 0
expect_called "docker compose ps -q --status running api"
expect_called "docker compose exec -T -e NODE_OPTIONS= api pnpm --filter @rogo/api exec tsx scripts/register-repo.ts register"
expect_bind_in "$R/_repos/rogo-mvp/docker-compose.override.yml" api worker
expect_out "recreate local: api and worker"
expect_called "docker compose up -d --no-deps --wait --wait-timeout 300 api worker"
expect_not_called "docker exec "
expect_no_fails
expect_only_docker_calls
end

begin "preview-only: allocate on the receiver host without cloning or registering"
printf '| 5180–5199 | other/product/repo | PREVIEW_PORT_BASE=5180 |\n' >"$T/ports.md"
cp "$T/ports.md" "$T/ports.before"
run_setup --preview-only --dry-run
expect_rc 0
expect_out 'PREVIEW_PORT_BASE=5200'
cmp -s "$T/ports.before" "$T/ports.md" || fail "preview dry run wrote to the registry"
run_setup --preview-only --preview-base 5180
expect_rc 1
expect_out 'collides with 5180–5199'
run_setup --preview-only
expect_rc 0
expect_out 'PREVIEW_PORT_BASE=5200'
cp "$T/ports.md" "$T/ports.after"
run_setup --preview-only
expect_rc 0
cmp -s "$T/ports.after" "$T/ports.md" || fail "repeat changed the reservation"
printf '\n## Other services\n' >>"$T/ports.md"
SOURCE_ROOT="$T" "$SETUP" "$P" "$T/origin.git" reader --govern none --preview-only >/dev/null 2>&1 || fail "second allocation failed"
awk '/^## Other services/ { later = 1 } /acme\/widgets\/reader/ { found = !later } END { exit !found }' "$T/ports.md" || fail "allocator appended to the wrong table"
[ ! -e "$P/_repos" ] || fail "preview-only created a checkout"
[ ! -e "$T/ports.md.lock" ] || fail "preview-only left the registry locked"
expect_no_tool_calls
end

# ── summary ──────────────────────────────────────────────────────────────────

printf '\n%d passed, %d failed\n' "$PASS" "$FAIL"
if [ "$FAIL" -gt 0 ]; then
  printf 'failed:\n'; printf '  %s\n' "${FAILED[@]}"
  exit 1
fi
