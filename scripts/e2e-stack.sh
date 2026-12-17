#!/usr/bin/env bash
# The one isolated e2e stack, or one explicitly scoped verification stack.
#
# Ordinary gates use the compose project rogo-core-e2e-1 on its fixed ports (web 19400, api 19401,
# postgres 19403, redis 19404, temporal 19405), and it runs api, worker, web, postgres, redis and
# temporal, nothing else (docker-compose.e2e.yml). An explicit ROGO_E2E_PROJECT +
# ROGO_E2E_PORT_BASE + ROGO_E2E_STATE_DIR selects ONE owned stack instead. Managed browser checks
# also set ROGO_E2E_MANAGED=1 and their lease metadata; no stack env, host source, SSH or Docker
# socket reaches that api/worker.
#
#   scripts/e2e-stack.sh [--shards 1] up|seed|wait|rebuild|test [--smoke]
#   scripts/e2e-stack.sh env 1 | exec 1 <command...> | down | specs
# `test` runs the kept e2e set (apps/api `test:e2e:smoke`, apps/web `e2e:smoke`); `--smoke` says
# the same. `--shards 1` is accepted and changes nothing; any other count is refused.
# ROGO_E2E_SPECS_FILE (optional): a spec manifest, one repository-relative spec path per line, that
# `test` runs beside the kept set, each file on its own runner: api e2e and web e2e on the stack;
# api integration (apps/api/test/integration/**), api sim (apps/api/test/sim/**) and web unit
# (apps/web/{src,app,test}/**, not test/e2e) without it. `specs` validates it and prints the
# selection. A file not in the tree, or no runner selects, refuses the run.
# Managed state belongs outside the governed checkout. The runner owns its
# lease and cancellation cleanup; scoped down never enumerates other projects.
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/.." && pwd -P)
cd "$root" || exit 2
refuse() { printf 'e2e-stack: %s\n' "$*" >&2; exit 2; }

# One stack. `--shards 1` stays accepted, because verification-smoke.sh and the required
# verification facts (`PLACEMENT_OPTIONS`) pass it; any other count is a gate written for the
# sharded stacks, and is refused rather than quietly run on one.
if [ "${1:-}" = --shards ]; then
  [ "${2:-}" = 1 ] || refuse '--shards: the e2e stack is one stack; only --shards 1 is accepted'
  shift 2
fi
cmd=${1:-}; shift || true
managed=${ROGO_E2E_MANAGED:-0}
[[ "$managed" =~ ^[01]$ ]] || refuse 'ROGO_E2E_MANAGED must be 0 or 1'
scoped_project=${ROGO_E2E_PROJECT:-}
port_base=${ROGO_E2E_PORT_BASE:-}
state_dir=${ROGO_E2E_STATE_DIR:-}
client_host=${ROGO_E2E_CLIENT_HOST:-localhost}
[[ "$client_host" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || refuse 'client host must be a hostname or IPv4 address, without a scheme or port'
scoped=0
if [ -n "$scoped_project$port_base$state_dir" ] || [ "$managed" -eq 1 ]; then
  scoped=1
  [ -n "$scoped_project" ] && [ -n "$port_base" ] && [ -n "$state_dir" ] || refuse 'explicit scope needs project, port base and state directory together'
  [[ "$port_base" =~ ^[1-9][0-9]{3,4}$ ]] && [ "$port_base" -ge 1024 ] && [ "$port_base" -le 65504 ] || refuse 'port base must leave a 32-port block between 1024 and 65535'
  [[ "$state_dir" = /* ]] && [[ "$state_dir" != *//* ]] && [[ "$state_dir" != *\\* ]] && [[ ! "$state_dir" =~ (^|/)\.\.?(/|$) ]] && [[ "$state_dir" != *$'\n'* ]] && [[ "$state_dir" != *$'\r'* ]] || refuse 'state directory must be an absolute normalized path'
  if [ "$managed" -eq 1 ]; then
    [[ "$scoped_project" =~ ^rogo-v-[0-9a-f]{32}$ ]] || refuse 'managed project must be rogo-v- followed by a UUID without dashes'
    [[ "${ROGO_E2E_RUN_ID:-}" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || refuse 'managed run id must be a UUID'
    [ "$scoped_project" = "rogo-v-${ROGO_E2E_RUN_ID//-/}" ] || refuse 'managed project and run id disagree'
    for key in ROGO_E2E_REPOSITORY_ID ROGO_E2E_CR_ID ROGO_E2E_ACTIVITY_RECORD_ID; do
      [[ "${!key:-}" =~ ^[A-Za-z0-9_-]{1,128}$ ]] || refuse "managed $key is missing or invalid"
    done
    [[ "${ROGO_E2E_STACK:-}" =~ ^[a-z0-9-]{1,40}$ ]] || refuse 'managed owning stack is missing or invalid'
    checks_env=${ROGO_E2E_CHECKS_ENV_FILE:-}
    [ -n "$checks_env" ] && [[ "$checks_env" = /* ]] && [ -f "$checks_env" ] && [ -r "$checks_env" ] || refuse 'managed checks env must be an absolute readable file'
    # Resolve existing parents before comparing: an outside symlink must not
    # redirect secret state back into the checkout.
    resolved_state=$(node -e 'const f=require("node:fs"),p=require("node:path"); let a=p.resolve(process.argv[1]),tail=[]; while(!f.existsSync(a)){tail.unshift(p.basename(a));a=p.dirname(a)} console.log(p.join(f.realpathSync(a),...tail))' "$state_dir") || refuse 'state directory cannot be resolved'
    case "$resolved_state/" in "$root/"*) refuse 'managed state must be outside the governed checkout' ;; esac
    state_dir=$resolved_state
    checks_env=$(node -e 'console.log(require("node:fs").realpathSync(process.argv[1]))' "$checks_env") || refuse 'checks env cannot be resolved'
    case "$checks_env" in "$state_dir/"*) ;; *) refuse 'managed checks env must be the private copy inside its state directory' ;; esac
    node -e 'const f=require("node:fs");process.exit((f.statSync(process.argv[1]).mode&511)===384?0:1)' "$checks_env" || refuse 'managed checks env must be mode 600'
    # Prepare outside the checkout BEFORE any Docker call. Even a nested
    # placement such as apps/api/src/.env must not enter a COPYed build context.
    node "$here/e2e-build-context.mjs" "$root" "$state_dir" "${ROGO_E2E_ENV_PATH:-.env}" || refuse 'managed build inputs could not be protected'
    export ROGO_E2E_API_DOCKERFILE="$state_dir/build/api.Dockerfile"
    export ROGO_E2E_WEB_DOCKERFILE="$state_dir/build/web.Dockerfile"
  else
    [[ "$scoped_project" =~ ^rogo-core-e2e-[a-z][a-z0-9-]*$ ]] && [ ${#scoped_project} -le 40 ] || refuse 'explicit host project must be an owned rogo-core-e2e-<slug> (at most 40 characters)'
  fi
fi

# The stack's published ports: the fixed ones, or a scoped stack's offsets from its port base.
PORTS="E2E_WEB_PORT=19400 E2E_API_PORT=19401 E2E_INSPECT_PORT=19402 E2E_POSTGRES_PORT=19403
E2E_REDIS_PORT=19404 E2E_TEMPORAL_PORT=19405"
# A lease reserves 32 ports. Offsets 6-31 are reserved for future services (6-12 were the
# observability services, which the e2e stack no longer runs).
OFFSETS="E2E_WEB_PORT=0 E2E_API_PORT=1 E2E_INSPECT_PORT=2 E2E_POSTGRES_PORT=3
E2E_REDIS_PORT=4 E2E_TEMPORAL_PORT=5"
port() {
  if [ "$scoped" -eq 1 ]; then
    echo $((port_base + $(printf '%s\n' "$OFFSETS" | tr ' ' '\n' | awk -F= -v k="$1" '$1==k {print $2}')))
  else
    printf '%s\n' "$PORTS" | tr ' ' '\n' | awk -F= -v k="$1" '$1==k {print $2}'
  fi
}
project() { if [ "$scoped" -eq 1 ]; then echo "$scoped_project"; else echo rogo-core-e2e-1; fi; }
envfile() { if [ "$scoped" -eq 1 ]; then echo "$state_dir/compose.env"; else echo "$root/.check-all/e2e/1.env"; fi; }

write_envfile() {
  local file v
  file=$(envfile)
  [ ! -L "$file" ] || refuse 'compose env must not be a symlink'
  (umask 077; mkdir -p "$(dirname "$file")"; : > "$file") || return 1
  chmod 600 "$file" || return 1
  [ "$managed" -eq 0 ] || chmod 700 "$(dirname "$file")" || return 1
  {
    if [ "$managed" -eq 0 ]; then
      # Existing host gates keep their local configuration, never its data bind
      # nor its admin snapshot folder (ROGO_ADMIN_DIR: the stack reads no snapshot).
      [ ! -f .env ] || grep -vE '^[[:space:]]*(export[[:space:]]+)?(COMPOSE_PROJECT_NAME|COMPOSE_FILE|ROGO_GIT_DATA|ROGO_DATA_DIR|ROGO_ADMIN_DIR|ROGO_GRANTS|ROGO_ALL_ACCESS_SUBJECTS|SITE_TLS_CERT_FILE|SITE_TLS_KEY_FILE|SITE_TLS_CA_FILE|SITE_ACCESS_KEYS_FILE)=' .env
    else
      # Metadata and paths only. Checks values remain in the runner's private
      # file, read by compose env_file; no stack configuration is copied here.
      for v in ROGO_E2E_RUN_ID ROGO_E2E_REPOSITORY_ID ROGO_E2E_CR_ID ROGO_E2E_ACTIVITY_RECORD_ID ROGO_E2E_STACK; do printf '%s=%s\n' "$v" "${!v}"; done
      printf "ROGO_E2E_CHECKS_ENV_FILE='%s'\n" "${checks_env//\'/\\\'}"
      printf "ROGO_E2E_API_DOCKERFILE='%s'\n" "${ROGO_E2E_API_DOCKERFILE//\'/\\\'}"
      printf "ROGO_E2E_WEB_DOCKERFILE='%s'\n" "${ROGO_E2E_WEB_DOCKERFILE//\'/\\\'}"
      echo 'ROGO_SOURCE_ROOT=/data/rogo/source'
    fi
    echo "COMPOSE_PROJECT_NAME=$(project)"
    echo 'ROGO_DATA_DIR=/data/rogo'
    echo "ROGO_E2E_CLIENT_HOST=$client_host"
    for v in $PORTS; do echo "${v%%=*}=$(port "${v%%=*}")"; done
  } > "$file"
}

print_env() {
  local p
  p=$(project)
  # Bash quoting keeps the state path safe even when a source root has spaces.
  printf 'export %s=%q\n' ROGO_E2E_PROJECT "$p" ROGO_E2E_ENV_FILE "$(envfile)" \
    E2E_API_CONTAINER "$p-api-1" E2E_PG_CONTAINER "$p-postgres-1" E2E_REDIS_CONTAINER "$p-redis-1" \
    API_E2E_URL "http://$client_host:$(port E2E_API_PORT)" E2E_API_URL "http://$client_host:$(port E2E_API_PORT)" \
    E2E_BASE_URL "http://$client_host:$(port E2E_WEB_PORT)" E2E_REDIS_URL "redis://$client_host:$(port E2E_REDIS_PORT)" \
    E2E_DATABASE_URL "postgresql://rogo:rogo@$client_host:$(port E2E_POSTGRES_PORT)/rogo?schema=public"
}

# The spec manifest (developer-loop-speed-and-judge-convergence 5.5/5.6): a
# managed run's is written by the verification runner into its private state
# dir; the runner, not this script, proves from the reports that each ran.
# On the stack: api e2e and web e2e. Without it: api integration, api sim, web unit.
api_specs=()
web_specs=()
int_specs=()
sim_specs=()
web_unit_specs=()
load_specs() {
  local file=${ROGO_E2E_SPECS_FILE:-} line resolved
  [ -n "$file" ] || return 0
  [[ "$file" = /* ]] && [ -f "$file" ] && [ -r "$file" ] || refuse 'spec manifest must be an absolute readable file'
  if [ "$managed" -eq 1 ]; then
    resolved=$(node -e 'console.log(require("node:fs").realpathSync(process.argv[1]))' "$file") || refuse 'spec manifest cannot be resolved'
    case "$resolved" in "$state_dir/"*) ;; *) refuse 'managed spec manifest must be inside its state directory' ;; esac
  fi
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    [ -n "$line" ] || continue
    if [[ ! "$line" =~ ^[A-Za-z0-9._@+-]+(/[A-Za-z0-9._@+-]+)*$ ]] || [[ "$line" =~ (^|/)\.\.?(/|$) ]]; then
      refuse "spec manifest entry is not a repository-relative path: $(printf '%q' "$line")"
    fi
    [ -f "$root/$line" ] || refuse "spec manifest file is not in the tree: $line"
    case "$line" in
      apps/api/test/e2e/*.e2e.spec.ts) api_specs+=("${line#apps/api/}") ;;
      apps/api/test/integration/*.spec.ts) int_specs+=("${line#apps/api/}") ;;
      apps/api/test/sim/*.sim.spec.ts) sim_specs+=("${line#apps/api/}") ;;
      apps/web/test/e2e/*.spec.ts) web_specs+=("${line#apps/web/test/e2e/}") ;;
      apps/web/test/e2e/*) refuse "spec manifest file is not selected by any runner: $line" ;;
      apps/web/src/*.spec.ts|apps/web/src/*.spec.tsx|apps/web/app/*.spec.ts|apps/web/app/*.spec.tsx|apps/web/test/*.spec.ts|apps/web/test/*.spec.tsx)
        web_unit_specs+=("${line#apps/web/}") ;;
      *) refuse "spec manifest file is not selected by any runner (api e2e: apps/api/test/e2e/**/*.e2e.spec.ts, api integration: apps/api/test/integration/**/*.spec.ts, api sim: apps/api/test/sim/**/*.sim.spec.ts, web e2e: apps/web/test/e2e/**/*.spec.ts, web unit: apps/web/{src,app,test}/**/*.spec.{ts,tsx}): $line" ;;
    esac
  done < "$file"
}
print_specs() {
  local f
  for f in ${api_specs[@]+"${api_specs[@]}"}; do printf 'e2e-stack: manifest selects api apps/api/%s\n' "$f"; done
  for f in ${web_specs[@]+"${web_specs[@]}"}; do printf 'e2e-stack: manifest selects web apps/web/test/e2e/%s\n' "$f"; done
  for f in ${int_specs[@]+"${int_specs[@]}"}; do printf 'e2e-stack: manifest selects api-integration apps/api/%s\n' "$f"; done
  for f in ${sim_specs[@]+"${sim_specs[@]}"}; do printf 'e2e-stack: manifest selects api-sim apps/api/%s\n' "$f"; done
  for f in ${web_unit_specs[@]+"${web_unit_specs[@]}"}; do printf 'e2e-stack: manifest selects web-unit apps/web/%s\n' "$f"; done
}
# Playwright reads each positional argument as a regular expression over the file's path, so a
# manifest's web file is handed over with its `.` and `+` escaped, after the kept five that
# `e2e:smoke` names.
web_smoke() {
  local files=() f
  for f in ${web_specs[@]+"${web_specs[@]}"}; do f=${f//./\\.}; f=${f//+/\\+}; files+=("$f"); done
  pnpm --filter @rogo/web e2e:smoke "$@" ${files[@]+"${files[@]}"}
}

# The manifest's specs that need no stack, each on its own runner, outside the stack's env. Each
# runner's package script writes its JSON report under ROGO_REPORT_DIR when that is set: api.json
# (integration: `test:specs`, the `default`, `isolated` and `real` projects — a moved real-process
# spec is still found), sim.json, web.json — where the runner's
# spec-manifest report reads them.
local_specs() {
  local vitest_flags=()
  [ "$scoped" -eq 0 ] || vitest_flags=(--bail=1)
  if [ "${#int_specs[@]}" -gt 0 ]; then
    pnpm --filter @rogo/api test:specs ${vitest_flags[@]+"${vitest_flags[@]}"} "${int_specs[@]}" || return 1
  fi
  if [ "${#sim_specs[@]}" -gt 0 ]; then
    pnpm --filter @rogo/api test:sim ${vitest_flags[@]+"${vitest_flags[@]}"} "${sim_specs[@]}" || return 1
  fi
  if [ "${#web_unit_specs[@]}" -gt 0 ]; then
    pnpm --filter @rogo/web test ${vitest_flags[@]+"${vitest_flags[@]}"} "${web_unit_specs[@]}" || return 1
  fi
}

dc() {
  local extra=()
  [ "$managed" -eq 0 ] || extra=(-f docker-compose.verification.yml)
  docker compose -p "$(project)" --env-file "$(envfile)" \
    -f docker-compose.yml -f docker-compose.e2e.yml "${extra[@]}" "$@"
}

# A same-named object without the expected ownership labels is never touched.
# Include names as well as Compose labels so a foreign pre-existing volume or
# network cannot be silently attached by Compose's default name convention.
assert_scoped_ownership() {
  [ "$scoped" -eq 1 ] || return 0
  ROGO_E2E_PROJECT="$scoped_project" ROGO_E2E_MANAGED="$managed" node "$here/e2e-ownership.mjs"
}

boot_failed() {
  local source_file states service
  source_file="$root/.env"
  [ "$managed" -eq 0 ] || source_file=$checks_env
  states=$(node "$here/e2e-boot-diagnostics.mjs" --services "$(project)")
  diagnostics() {
    printf '%s\n' "$states"
    for service in api worker web; do
      # A healthy API's request logs must not bury a crashed worker's reason.
      if printf '%s\n' "$states" | grep -qF "service=$service status=running health=healthy"; then continue; fi
      printf 'ROGO_E2E_BOOT_LOG service=%s\n' "$service"
      dc logs --no-color --tail 80 "$service" 2>&1 | node "$here/e2e-boot-diagnostics.mjs" "$source_file"
    done
  }
  # Redaction precedes each 16 KiB bound, including stream chunk boundaries.
  # Only failed/unavailable services get logs (at most three fixed services).
  if [ "$scoped" -eq 1 ]; then
    [ ! -L "$state_dir/boot.log" ] || refuse 'boot log must not be a symlink'
    (umask 077; diagnostics | tee "$state_dir/boot.log")
    [ ! -e "$state_dir/boot.log" ] || chmod 600 "$state_dir/boot.log"
  else diagnostics; fi
  printf 'ROGO_E2E_BOOT_FAILED\n'
  return 1
}

# Compose v5 delegates builds to Bake, which requires an explicit read grant for
# the protected Dockerfiles outside the checkout. Grant only this run's private
# build directory; never disable the filesystem boundary or expose checks env.
stack_build() {
  if [ "$managed" -eq 0 ]; then dc build api web; return; fi
  local bake="$state_dir/build/compose-bake.json"
  [ ! -L "$bake" ] || refuse 'private bake definition must not be a symlink'
  (umask 077; dc build --print api web > "$bake") || return 1
  chmod 600 "$bake" || return 1
  docker buildx bake -f "$bake" --allow "fs.read=$state_dir/build" --load api web
}
stack_up() {
  if [ "$managed" -eq 1 ]; then
    if dc up -d temporal-bootstrap && stack_build &&
      dc up -d --no-build --pull never --wait --wait-timeout 600 api worker web; then return 0; fi
  elif dc up -d temporal-bootstrap && dc up -d --build --wait --wait-timeout 600 api worker web; then return 0; fi
  boot_failed
}
stack_seed() {
  local p; p=$(project)
  docker exec "$p-api-1" bash -lc 'cd /app/apps/api && bash scripts/make-fixture-repo.sh' &&
    docker exec "$p-api-1" pnpm --filter @rogo/api db:reset &&
    docker exec "$p-redis-1" redis-cli FLUSHALL && dc restart api worker
}
stack_wait() {
  if dc up -d --wait --wait-timeout 600 api worker web; then return 0; fi
  boot_failed
}
stack_rebuild() { stack_build; }

stack_step() {
  assert_scoped_ownership || return 1
  write_envfile || return 1
  "stack_$1"
}

# The kept e2e set plus the manifest's files. A scoped run stops at its first failed test
# (`--bail=1`, `--max-failures=1`); every run stops at its first red runner.
run_tests() {
  [ "${1:-}" != --smoke ] || shift
  [ "$#" -eq 0 ] || refuse "test takes no arguments but --smoke: $*"
  load_specs
  assert_scoped_ownership || return 1
  write_envfile || return 1
  print_specs
  local_specs || return 1
  (
    eval "$(print_env)"
    api_flags=() web_flags=()
    if [ "$scoped" -eq 1 ]; then api_flags=(--bail=1); web_flags=(--max-failures=1); fi
    pnpm --filter @rogo/api test:e2e:smoke ${api_flags[@]+"${api_flags[@]}"} ${api_specs[@]+"${api_specs[@]}"} || exit 1
    web_smoke ${web_flags[@]+"${web_flags[@]}"}
  )
}

down_stack() {
  assert_scoped_ownership || return 1
  write_envfile && dc --profile e2e-off down -v
}

case "$cmd" in
  up|seed|wait|rebuild) stack_step "$cmd" ;;
  test) run_tests "$@" ;;
  down) down_stack ;;
  specs) load_specs; print_specs ;;
  env|exec)
    [ "${1:-}" = 1 ] || refuse 'the e2e stack is stack 1: env 1 | exec 1 <command...>'
    shift
    write_envfile || exit 1
    if [ "$cmd" = env ]; then print_env
    else eval "$(print_env)"; exec "$@"; fi
    ;;
  *) sed -n '2,21p' "$0"; exit 2 ;;
esac
