# shellcheck shell=bash
# How Rogo is deployed. Sourced by `~/bin/deploy` from the BUILD WORKTREE at the
# SHA being deployed — so this file ships with the commit that needs it, and a
# rollback gets the version of it that matched the code it is rolling back to.
#
# The deployer owns SHAs, worktrees, hook order, records, the pre-deploy dump
# and pruning. Everything below is Rogo's own: compose, its guards, its health.
#
#   preflight  refuse before anything changes
#   build      images
#   migrate    (a no-op here — see the hook)
#   up         start it
#   verify     prove it serves; non-zero and the deployer keeps the old record
#   prune      (optional) the images no record needs — after the record, and
#              only when this file declares it (an older one may not)
#
# Plus four the deployer delegates on demand: status, logs, smoke, browser_check.
#
# Handed in by the deployer, all exported:
#   PRODUCT DEPLOY_ENV DEPLOY_SHA DEPLOY_PREVIOUS_SHA REPO_DIR BUILD_DIR BUILD_ROOT
#   SOURCE_ROOT PRODUCT_DIR ENV_DIR ENV_FILE
#   DATA_ROOT PUBLIC_HOST BACKUP_DIR SECRETS_FILE RECORD_DIR
#   FORCE NO_CHECK DRY_RUN REBUILD
#   ROGO_INSTANCE_ID ROGO_INSTANCE_NAME     the instance, for the containers (may be empty)
#   ROGO_API_IMAGE_REF ROGO_WEB_IMAGE_REF   the admin's passed build, already pulled onto
#                                           this box by the admin's agent (may be unset)
#   ROGO_API_IMAGE_ID ROGO_WEB_IMAGE_ID     beside the refs when the admin pushed the build
#                                           into `docker load` instead (may be unset)
#
# Read by this recipe FROM the environment's own `.env` ($ENV_FILE), with
# `env_key` below — the deployer never sources that file, it only hands over its
# path (repo-managment D2). These are the box's facts, not the code's:
#   ROGO_ENV DEPLOY_GUARDS SHARED_COMPOSE_PROJECT DEVELOP_ORIGIN DEV_GRAFANA_URL
#   ROGO_CR_SEEDS ROGO_DOCKER_GID
# and, the deployer's shell first, then `.env`, then the default (`box_key`):
#   ROGO_PROJECT ROGO_API_ORIGIN ROGO_WEB_ORIGIN_LOCAL ROGO_LOKI_URL PROD_<X>_PORT
#
# This recipe never calls the admin — no URL of it is configured anywhere an
# instance reads (_plans/deploy-instances.md, "Security boundary"). What it needs
# of the admin arrives as the two image refs above.
#
# Every refusal prints exactly one `rogo: REFUSED <reason>` line, after the
# lines that explain it, so whatever runs a deploy (the admin, rogo-release, a
# person) can tell a refusal from a failure by that line alone.
#
# Plans: _plans/deploy-per-repo-recipes.md, _plans/local-and-dev-stack-split.md

set -euo pipefail

if [ "${PRODUCT:-}" != shyfox/rogo-core ]; then
  echo "rogo: REFUSED the Core recipe only serves shyfox/rogo-core" >&2
  return 1 2>/dev/null || exit 1
fi

# ── Rogo's own layout on a box ──────────────────────────────────────────────
#
# Runtime state lives under the ENVIRONMENT folder, never inside or beside a
# checkout: anything under a repo root gets walked by that repo's own tooling,
# and eslint has died on a build worktree before. `DATA_ROOT` is that folder
# (`_prod/`, `_develop/`); `data/` inside it is Rogo's, `builds/` and `backups/`
# are the deployer's. What a harness writes lives under it too
# (`$ROGO_DATA_DIR/harness/<id>/`), so no harness has a folder of its own.
ROGO_DATA_DIR="$DATA_ROOT/data"

# One key out of the environment's `.env`, by name. Read with sed rather than by
# sourcing it: that file is the product's env AND its secrets (mode 600), and a
# recipe has no business pulling every one of them into its own shell.
# `stat` has no portable spelling: GNU takes -c, BSD (macOS) takes -f. Both
# spellings ask for the same field, so try GNU first and fall back.
file_gid() { stat -c '%g' "$1" 2>/dev/null || stat -f '%g' "$1" 2>/dev/null; }

env_key() {  # env_key <NAME> [default]
  local v=""
  [ -f "${ENV_FILE:-}" ] && v="$(sed -n "s/^$1=//p" "$ENV_FILE" | tail -n1)"
  printf '%s' "${v:-${2:-}}"
}

# A box fact the deployer's shell may already carry: the shell first (the
# deployer exports these from `.env`, so an older recipe — which reads only its
# shell — honours them on a rollback), then `.env`, then the default.
box_key() {  # box_key <NAME> [default]
  local v="${!1:-}"
  [ -n "$v" ] || v="$(env_key "$1" "${2:-}")"
  printf '%s' "$v"
}

# The eleven host ports docker-compose.prod.yml publishes, each with the number
# `_prod` has always used: `127.0.0.1:${PROD_<X>_PORT:-<n>}:<port>` there.
PROD_PORT_DEFAULTS="PROD_PROXY_PORT=19500 PROD_POSTGRES_PORT=19501 PROD_REDIS_PORT=19502
  PROD_TEMPORAL_PORT=19503 PROD_TEMPORAL_UI_PORT=19504 PROD_LOKI_PORT=19505 PROD_TEMPO_PORT=19506
  PROD_TEMPO_OTLP_HTTP_PORT=19507 PROD_TEMPO_OTLP_GRPC_PORT=19508 PROD_PROMETHEUS_PORT=19509
  PROD_GRAFANA_PORT=19510"

# The one line a refusal ends with (header). The lines before it say why and
# what to do; this one is what a caller matches on.
refused() { echo "rogo: REFUSED $*" >&2; }

# ── which environment of this product ───────────────────────────────────────
#
# One recipe, two environments (_plans/local-and-dev-stack-split.md):
#
#   prod      the real thing — its own everything, Caddy in front, Auth0 on
#   develop   THREE containers (api/worker/web) on local's Postgres,
#             Redis, Temporal and observability, running a built image of
#             `origin/develop` so /cr-* exercises what is committed
#
# Each is a folder of its own inside the product — `_prod/`, `_develop/` — with
# its own `.env` and its own deploy checkout beside it (`_repos/*-<env>`), so
# adding one adds two folders and changes nothing else (R2.5).
#
# The deployer hands over the ENVIRONMENT FOLDER's name as DEPLOY_ENV, so the
# folder is the single place the environment is named. `ROGO_ENV` in that
# environment's `.env` overrides, for a folder called something else. Default
# `prod`: a deployer that sets neither keeps deploying production, and an
# unrecognised value refuses rather than guessing.
#
# A folder called something else is a NAMED INSTANCE (_plans/deploy-instances.md
# 1.3): `_prod-2/` with `ROGO_ENV=prod` is a second production instance, with its
# own compose project and its own host ports — never `_prod`'s defaults, which
# would compose it into prod's own project or onto prod's ports.
ROGO_ENV="$(env_key ROGO_ENV "${DEPLOY_ENV:-prod}")"
ROGO_FOLDER="${DEPLOY_ENV:-$ROGO_ENV}"

# Everything below that differs between the two. Each is overridable from
# the environment's `.env`, because ports and origins belong to the box, not to the code —
# the defaults are what this box uses today.
case "$ROGO_ENV" in
  prod)
    # A prod-role folder not named `prod` names its project and every port
    # itself: a default would be `_prod`'s. Each missing key is named.
    if [ "$ROGO_FOLDER" != prod ]; then
      __missing=""
      [ -n "$(box_key ROGO_PROJECT)" ] || __missing="$__missing ROGO_PROJECT"
      for __kv in $PROD_PORT_DEFAULTS; do
        case "$(box_key "${__kv%%=*}")" in
          ''|*[!0-9]*) __missing="$__missing ${__kv%%=*}" ;;
        esac
      done
      if [ -n "$__missing" ]; then
        echo "rogo: _$ROGO_FOLDER is a production instance (ROGO_ENV=prod) not named prod, so $ENV_FILE names its own" >&2
        echo "rogo: compose project and every host port — it lacks (or has no number for):$__missing" >&2
        refused "_$ROGO_FOLDER (ROGO_ENV=prod) lacks$__missing"
        # shellcheck disable=SC2317
        return 1 2>/dev/null || exit 1
      fi
      if [ "$(box_key ROGO_PROJECT)" = rogo ]; then
        echo "rogo: _$ROGO_FOLDER sets ROGO_PROJECT=rogo — that is prod's own compose project" >&2
        refused "_$ROGO_FOLDER uses prod's compose project 'rogo'"
        # shellcheck disable=SC2317
        return 1 2>/dev/null || exit 1
      fi
    fi
    for __kv in $PROD_PORT_DEFAULTS; do
      printf -v "${__kv%%=*}" '%s' "$(box_key "${__kv%%=*}" "${__kv#*=}")"
    done
    unset __kv __missing
    ROGO_PROJECT="$(box_key ROGO_PROJECT rogo-core-prod)"
    ROGO_API_SERVICE=api
    ROGO_WORKER_SERVICE=worker
    ROGO_WEB_SERVICE=web
    ROGO_BUILD_SERVICES="api web proxy"
    ROGO_UP_SERVICES="api worker web proxy loki alloy tempo prometheus grafana temporal-ui backup"
    case ",$(env_key COMPOSE_PROFILES)," in *,site,*) ROGO_UP_SERVICES="$ROGO_UP_SERVICES site-tailnet" ;; esac
    # The origin Caddy serves web AND api on, inside the box. Every verify talks
    # to this rather than to PUBLIC_HOST: it proves the stack, not the tailnet in
    # front of it. 127.0.0.1 and not localhost — prod binds v4 loopback only, and
    # localhost resolves to ::1 first. One value twice here; develop needs two,
    # which is why they are separate variables at all. Derived from the ports
    # compose publishes, so a named instance is verified on its own.
    ROGO_API_ORIGIN="$(box_key ROGO_API_ORIGIN "http://127.0.0.1:$PROD_PROXY_PORT")"
    ROGO_WEB_ORIGIN_LOCAL="$(box_key ROGO_WEB_ORIGIN_LOCAL "http://127.0.0.1:$PROD_PROXY_PORT")"
    ROGO_LOKI_URL="$(box_key ROGO_LOKI_URL "http://127.0.0.1:$PROD_LOKI_PORT")"
    # `docker compose exec postgres` in THIS project.
    ROGO_PG_PROJECT=""
    ROGO_PG_DB=rogo
    # AUTH_BYPASS is force-set false in docker-compose.prod.yml; verify proves
    # it took effect on the stack actually running.
    ROGO_EXPECT_AUTH=401
    ROGO_WEBHOOK_PATH=/api/github/webhook
    ;;
  develop)
    # docker-compose.develop.yml fixes its two ports and the service names it
    # publishes on local's shared network, so a second develop-role instance
    # would collide with `_develop` on both. One develop, named develop.
    if [ "$ROGO_FOLDER" != develop ]; then
      echo "rogo: _$ROGO_FOLDER sets ROGO_ENV=develop, but a develop-role instance must be the folder _develop —" >&2
      echo "rogo: docker-compose.develop.yml fixes its ports and the service names it publishes on local's network" >&2
      refused "_$ROGO_FOLDER is develop-role but not named develop"
      # shellcheck disable=SC2317
      return 1 2>/dev/null || exit 1
    fi
    ROGO_PROJECT="$(box_key ROGO_PROJECT rogo-core-develop)"
    # The three services carry the suffix because this project joins the DEV
    # project's network, where compose publishes every service name as a DNS
    # alias — a second `api` there would round-robin with local's.
    ROGO_API_SERVICE=api-develop
    ROGO_WORKER_SERVICE=worker-develop
    ROGO_WEB_SERVICE=web-develop
    ROGO_BUILD_SERVICES="api-develop web-develop"
    ROGO_UP_SERVICES="api-develop worker-develop web-develop"
    # No Caddy: develop publishes web and api on two loopback ports, and web
    # does NOT proxy /api (no rewrites in next.config.mjs), so one origin
    # cannot serve both. Loopback and not the tailnet origin, for prod's
    # reason above: verify proves the stack, not the ingress in front of it.
    ROGO_API_ORIGIN="$(box_key ROGO_API_ORIGIN http://127.0.0.1:19321)"
    ROGO_WEB_ORIGIN_LOCAL="$(box_key ROGO_WEB_ORIGIN_LOCAL http://127.0.0.1:19320)"
    # The DEV stack's Loki — develop has none of its own, and local's Alloy is
    # what ships its lines (docker-compose.develop-logs.yml).
    ROGO_LOKI_URL="$(box_key ROGO_LOKI_URL http://127.0.0.1:19307)"
    # Postgres belongs to the shared (dev) project, and develop's rows are in
    # its OWN database there. Getting either wrong makes inflight_crs() read
    # zero silently — permissively — which is what the guards act on.
    ROGO_PG_PROJECT="$(env_key SHARED_COMPOSE_PROJECT)"
    [ -n "$ROGO_PG_PROJECT" ] || {
      echo "rogo: $ENV_FILE needs SHARED_COMPOSE_PROJECT — the local compose project develop borrows postgres from" >&2
      refused "no SHARED_COMPOSE_PROJECT in $ENV_FILE"
      return 1
    }
    ROGO_PG_DB=rogo_develop
    # A test environment that /cr-* drives through the same endpoints the UI
    # uses, so it runs AUTH_BYPASS=true and an unauthenticated route answers.
    ROGO_EXPECT_AUTH=200
    # A second funnel path on the same funneled port, straight to develop's
    # published api — prod's route is untouched (_docs/deploy.md, "Ingress").
    ROGO_WEBHOOK_PATH=/develop/api/github/webhook
    ;;
  *)
    echo "rogo: unknown ROGO_ENV '$ROGO_ENV' — $ENV_FILE sets it to prod or develop" >&2
    refused "unknown ROGO_ENV '$ROGO_ENV'"
    # `exit` only when this file is run rather than sourced.
    # shellcheck disable=SC2317
    return 1 2>/dev/null || exit 1
    ;;
esac

if [ "$ROGO_PROJECT" != "rogo-core-$ROGO_FOLDER" ] ||
  { [ "$ROGO_ENV" = develop ] && [ "$ROGO_PG_PROJECT" != rogo-core-local ]; }; then
  refused "Core needs its own compose project and infrastructure"
  return 1 2>/dev/null || exit 1
fi

# Where the GitHub App must be pointing. Derived from the box's public host so a
# box that moves needs no edit here: strip whatever port PUBLIC_HOST carries and
# put the funnel's own on. 8443 is the ONE publicly funneled port — the app
# origin is tailnet-only, and the webhook is the only thing the internet reaches.
# Each environment has its own App (a GitHub App has one webhook URL), telling
# them apart by path.
webhook_host="${PUBLIC_HOST%/}"          # https://host[:port]
webhook_host="${webhook_host%:*[0-9]}"   # drop a trailing :port, keep https://
WEBHOOK_URL="$webhook_host:8443$ROGO_WEBHOOK_PATH"

# Compose, pinned. From here every `docker compose` in this file is the prod
# project whatever the cwd, and so is the one inside `scripts/stack-verify.sh`,
# which is why that script needs no flags.
#
# The compose files come from the BUILD WORKTREE by absolute path, so the box
# checkout's branch is irrelevant. `docker-compose.override.yml` is the DEV
# overlay: naming COMPOSE_FILE explicitly is what stops compose auto-loading it.
compose_pin() {
  COMPOSE_PROJECT_NAME="$ROGO_PROJECT"
  if [ "$ROGO_ENV" = develop ]; then
    # A STANDALONE file, not an overlay: it `extends` the base to rename the
    # three services and declares nothing else, so naming the base here as
    # well would pull all nine infrastructure services into this project.
    COMPOSE_FILE="$BUILD_DIR/docker-compose.develop.yml"
  else
    COMPOSE_FILE="$BUILD_DIR/docker-compose.yml:$BUILD_DIR/docker-compose.prod.yml"
  fi
  # The per-GOVERNED-PRODUCT `_repos` binds, if this box has any. One file per
  # environment, `_<env>/mounts.yml`, holding one bind line per product that
  # this stack's agents may check out — never a bind of SOURCE_ROOT itself (D9),
  # which would hand a container every product on the box and every `_<env>/`
  # folder beside them, including their mode-600 `.env` files.
  #
  # It is the box's file, not the repo's: which products a box governs is that
  # box's fact. A box with none composes fine and clones `file://` fixtures into
  # the default volume.
  if [ -f "$ENV_DIR/mounts.yml" ]; then
    COMPOSE_FILE="$COMPOSE_FILE:$ENV_DIR/mounts.yml"
  fi
  compose_env_file
  # Order matters: later files win. The box's secrets first, then the
  # deployer's generated values, then the recipe's own.
  COMPOSE_ENV_FILES="$SECRETS_FILE,$RECORD_DIR/env,$RECIPE_ENV_FILE"
  export COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_ENV_FILES
}

# `.deploy/env` is the DEPLOYER's file and it rewrites it on every command.
# Compose also needs Rogo's own paths — `docker-compose.prod.yml` guards each
# with `:?` — so the recipe writes its own file beside it rather than appending
# to one it does not own. Appending looked fine until `deploy status rogo` ran:
# that rewrote `.deploy/env` from scratch and silently dropped the recipe's
# half, leaving the next compose call without `PROD_ENV_FILE`.
#
# Written on every pin, so it is correct whichever command is running, not only
# after a build.
RECIPE_ENV_FILE=""
compose_env_file() {
  RECIPE_ENV_FILE="$RECORD_DIR/env.rogo"
  mkdir -p "$RECORD_DIR"
  {
    printf 'PUBLIC_URL=%s\n' "$PUBLIC_HOST"
    printf 'ROGO_GIT_DATA=%s\n' "$ROGO_DATA_DIR"
    printf 'ROGO_DATA_DIR=%s\n' "$ROGO_DATA_DIR"
    # Where CODE lives — clones and worktrees, the axis DATA_DIR is not. One
    # value for the whole box, so every environment on it shares the clones and
    # each works its own CRs' worktrees inside them. Host path == container
    # path; the per-product binds are `mounts.yml` below, never this root.
    printf 'ROGO_SOURCE_ROOT=%s\n' "$SOURCE_ROOT"
    printf 'PROD_ENV_FILE=%s\n' "$SECRETS_FILE"
    # docker-compose.develop.yml guards each of these with `:?`, so a missing
    # one fails `config` loudly before anything is built. They are read out of
    # the environment's own `.env` by name (`env_key`) and written here, rather
    # than being taken from this shell — the deployer never sources that file.
    if [ "$ROGO_ENV" = develop ]; then
      printf 'ROGO_ENV_FILE=%s\n' "$SECRETS_FILE"
      printf 'SHARED_COMPOSE_PROJECT=%s\n' "$ROGO_PG_PROJECT"
      printf 'DEVELOP_ORIGIN=%s\n' "$(env_key DEVELOP_ORIGIN)"
      printf 'DEV_GRAFANA_URL=%s\n' "$(env_key DEV_GRAFANA_URL)"
      printf 'ROGO_CR_SEEDS=%s\n' "$(env_key ROGO_CR_SEEDS)"
    fi
    # The box's `docker` group id. Every environment's worker joins it to open
    # /var/run/docker.sock, which the leftover reaper reads (and a governed
    # repo's preview on this box, `deploy-local.sh`, would use).
    printf 'ROGO_DOCKER_GID=%s\n' "$(env_key ROGO_DOCKER_GID "$(file_gid /var/run/docker.sock)")"
    # The folder the admin's agent writes this instance's deployment snapshot
    # into (`admin/deployment.json`, _plans/deploy-instances.md 3.2), bound
    # read-only into the api at /run/rogo/admin — a directory, because the
    # admin replaces the file atomically and a single-file bind would pin the old one.
    printf 'ROGO_ADMIN_DIR=%s\n' "$ENV_DIR/admin"
  } > "$RECIPE_ENV_FILE"
  # Made here, before any compose call can bind it: a bind source Docker has to
  # create itself comes out root-owned on Linux, and the admin's agent could not
  # write into it. Empty until the admin's first snapshot; Rogo says so.
  mkdir -p "$ENV_DIR/admin"
}

# The in-flight work this deploy would interrupt. A down database reads as zero
# on purpose: if nothing is running, nothing is in flight.
#
# The PROJECT matters before the database does. develop's own project has no
# `postgres` service at all — it shares local's — so an unqualified
# exec there fails, `|| echo 0` swallows it, and every guard below reads zero
# silently and in the permissive direction.
INFLIGHT_WHERE="status not in ('completed','failed','cancelled')"

# The queries name `change_requests` bare, on purpose: this recipe runs from the
# new SHA against a database `up` has not migrated yet, so it reads the table in
# either layout — `public.change_requests` before tables moved to their domain
# schema, `change_requests.change_requests` after (migration 20261019235000_schemas_by_domain).
# PGOPTIONS' search path finds it in both; a schema named in the query would fail
# on one of them, and `|| echo 0` would read that error as "nothing in flight".
# The schema-reference scanner (apps/api/scripts/schema-refs.ts) allow-lists this
# one bare name.
inflight_psql() {  # inflight_psql <sql>
  local -a pin=()
  [ -n "$ROGO_PG_PROJECT" ] && pin=(-p "$ROGO_PG_PROJECT" -f "$BUILD_DIR/docker-compose.yml")
  docker compose "${pin[@]}" exec -T -e PGOPTIONS='-c search_path=change_requests,public' \
    postgres psql -U rogo -d "$ROGO_PG_DB" -tAc "$1" 2>/dev/null
}

# develop has no postgres, redis or temporal of its own: it runs on local's
# (SHARED_COMPOSE_PROJECT). Local's have no restart policy, so when Docker itself
# restarts they stay down — and then create-db waits on pg_isready for ever,
# every webhook delivery to develop 502s (which fails verify), and the in-flight
# guard reads zero. Start the ones that exist with `docker start` — never
# `compose up`, which would read and apply local's config from this build — wait
# for each to be healthy, and refuse when one is missing or never gets there.
shared_infra_up() {
  [ "$ROGO_ENV" = develop ] || return 0
  local svc id health
  for svc in postgres redis temporal; do
    id="$(docker ps -aq --filter "label=com.docker.compose.project=$ROGO_PG_PROJECT" \
      --filter "label=com.docker.compose.service=$svc" | head -n 1)"
    if [ -z "$id" ]; then
      echo "rogo: REFUSING — $ROGO_PG_PROJECT has no $svc container, and develop runs on local's." >&2
      echo "rogo: bring local up first — docker compose up -d --wait, in the edit clone." >&2
      refused "$ROGO_PG_PROJECT has no $svc container"
      return 1
    fi
    if [ "$(docker inspect -f '{{.State.Running}}' "$id")" != true ]; then
      echo "rogo: $ROGO_PG_PROJECT's $svc is stopped — starting it (develop runs on it)"
      docker start "$id" >/dev/null
    fi
    for _ in $(seq 1 120); do
      health="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id")"
      case "$health" in healthy|running) break ;; esac
      sleep 1
    done
    case "$health" in
      healthy|running) echo "rogo: $ROGO_PG_PROJECT's $svc is $health" ;;
      *) echo "rogo: REFUSING — $ROGO_PG_PROJECT's $svc is still $health after 120 s; develop cannot run without it (docker logs $id)." >&2
         refused "$ROGO_PG_PROJECT's $svc is not healthy"
         return 1 ;;
    esac
  done
}

inflight_crs() {
  local n
  n="$(inflight_psql "select count(*) from change_requests where $INFLIGHT_WHERE" || echo 0)"
  n="$(printf '%s' "$n" | tr -d '[:space:]')"
  printf '%s' "${n:-0}"
}

# One line per in-flight CR — id, status, title — for a refusal to name them.
inflight_cr_list() {
  inflight_psql "select '  ' || id || '  ' || status || '  ' || left(coalesce(title, ''), 60) from change_requests where $INFLIGHT_WHERE order by created_at" || true
}

# Read from `git show <sha>:<path>`, never from a checkout — the point is to
# compare two commits, one of which is not checked out anywhere.
# version.ts moved in the domain refactor; a rollback deploys a SHA from before it, so both places.
workflow_version_at() {
  { git -C "$REPO_DIR" show "$1:apps/api/src/change-requests/infrastructure/temporal/workflows/version.ts" 2>/dev/null ||
    git -C "$REPO_DIR" show "$1:apps/api/src/infrastructure/temporal/workflows/version.ts" 2>/dev/null; } |
    grep -oE 'WORKFLOW_VERSION = [0-9]+' | grep -oE '[0-9]+' || echo unknown
}

# ── images: one per commit, the admin's checked build when it has one ─────
#
# The api and web images are named after the commit, on this box only:
# `rogo-core-api:<sha>` (the worker runs it too) and `rogo-core-web:<sha>` — the names
# docker-compose.prod.yml and docker-compose.develop.yml give them, with
# `pull_policy: never`, so compose runs exactly what is on this box.
# _plans/central-admin/image-registry-and-builder.md, Phase 6.
#
# The central admin builds every pushed `develop` commit on a build box, runs
# `pnpm check` there, pushes both images to its registry and records each
# push's digest. When it deploys a SHA with a passed build, its agent on this
# box pulls both images by those digests and tags them `rogo-core-api:<sha>` /
# `rogo-core-web:<sha>` BEFORE this recipe runs, and hands the two references over:
#
#   ROGO_API_IMAGE_REF=<registry>/rogo-core-api@sha256:<digest>
#   ROGO_WEB_IMAGE_REF=<registry>/rogo-core-web@sha256:<digest>
#
# This recipe never pulls, resolves or asks the admin anything
# (_plans/deploy-instances.md 1.4, "Security boundary"). Trust is the handed-over
# digest — never a tag, never a label: `pnpm check` is skipped only when both
# local images carry exactly those digests. A local build has no RepoDigests, so
# it never skips anything.
#
# A box that may open no connection to the admin (mac04) gets the build pushed
# instead: the admin reads both images from its registry by those digests,
# streams them over the deploy's ssh into this box's `docker load` and tags them.
# A loaded image carries no registry RepoDigests, so the admin also hands over
# each image's ID as the box reported it after the load (`docker image inspect
# -f '{{.Id}}'`): the config digest on the classic store, the platform manifest's
# digest on the containerd store — the admin checks it is one of the two, both
# chained from the recorded digest. Compared exactly, never assumed to be either:
#
#   ROGO_API_IMAGE_ID=sha256:<64 hex>
#   ROGO_WEB_IMAGE_ID=sha256:<64 hex>
#
# Each image is then proven by the digest, or else by its local ID being exactly
# the handed-over one. The ref stays the build's identity: an ID without its ref
# proves nothing. _plans/central-admin/second-prod-instance-and-demo-repo.md 9.3.
#
# Every way this can fall short — no refs handed over (a hand-typed deploy, no
# passed build), a ref or an ID that is not one, an ID without its ref, local
# images that carry neither proof — is one warning line and today's path: check
# here, build here. Never a refusal.
ROGO_API_IMAGE="rogo-core-api:$DEPLOY_SHA"
ROGO_WEB_IMAGE="rogo-core-web:$DEPLOY_SHA"
# 1 once both local images are the admin's passed build (images_resolve).
IMAGES_CHECKED=0

# Does this local image carry that exact registry digest?
image_has_digest() {  # image_has_digest <local image> <registry>/<repo>@<digest>
  docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$1" 2>/dev/null |
    grep -qxF -- "$2"
}

image_present() { docker image inspect -f '{{.Id}}' "$1" >/dev/null 2>&1; }

# Which proof makes this local image the handed-over build — the registry
# digest it was pulled by, else (a pushed image, loaded with no RepoDigests) its
# ID being exactly the handed-over one. Prints the proof; fails on neither.
image_proof() {  # image_proof <local image> <ref> [<image id>]
  if image_has_digest "$1" "$2"; then
    echo "registry digest"
  elif [ -n "${3:-}" ] && [ "$(docker image inspect -f '{{.Id}}' "$1" 2>/dev/null)" = "$3" ]; then
    echo "image id $3"
  else
    return 1
  fi
}

images_resolve() {
  IMAGES_CHECKED=0
  if [ "${REBUILD:-0}" -eq 1 ]; then
    echo "rogo: --rebuild — no handed-over images are used; both images are built here and pnpm check runs"
    return 0
  fi
  local api_ref="${ROGO_API_IMAGE_REF:-}" web_ref="${ROGO_WEB_IMAGE_REF:-}"
  local api_id="${ROGO_API_IMAGE_ID:-}" web_id="${ROGO_WEB_IMAGE_ID:-}"
  # An ID proves a ref, never stands in for one.
  local orphan=""
  [ -z "$api_id" ] || [ -n "$api_ref" ] || orphan="ROGO_API_IMAGE_ID"
  [ -z "$web_id" ] || [ -n "$web_ref" ] || orphan="${orphan:+$orphan / }ROGO_WEB_IMAGE_ID"
  if [ -n "$orphan" ]; then
    echo "rogo: WARNING $orphan was handed over without its image reference — an image ID is not a build; pnpm check and the build run here" >&2
    return 0
  fi
  if [ -z "$api_ref" ] && [ -z "$web_ref" ]; then
    echo "rogo: WARNING no passed build of $DEPLOY_SHA was handed over (ROGO_API_IMAGE_REF / ROGO_WEB_IMAGE_REF) — pnpm check and the build run here" >&2
    return 0
  fi
  if ! printf '%s' "$api_ref" | grep -qE '^[A-Za-z0-9.-]+(:[0-9]+)?/rogo-core-api@sha256:[0-9a-f]{64}$' ||
     ! printf '%s' "$web_ref" | grep -qE '^[A-Za-z0-9.-]+(:[0-9]+)?/rogo-core-web@sha256:[0-9a-f]{64}$'; then
    echo "rogo: WARNING the handed-over images for $DEPLOY_SHA are not two <registry>/rogo-core-{api,web}@sha256:<digest> references — pnpm check and the build run here" >&2
    return 0
  fi
  local id
  for id in "$api_id" "$web_id"; do
    [ -z "$id" ] || printf '%s' "$id" | grep -qxE 'sha256:[0-9a-f]{64}' || {
      echo "rogo: WARNING the handed-over image IDs for $DEPLOY_SHA are not sha256:<64 hex> (ROGO_API_IMAGE_ID / ROGO_WEB_IMAGE_ID) — pnpm check and the build run here" >&2
      return 0
    }
  done
  # Proven on the images as they are on this box, not on what was handed over.
  local api_proof web_proof
  if ! api_proof="$(image_proof "$ROGO_API_IMAGE" "$api_ref" "$api_id")" ||
     ! web_proof="$(image_proof "$ROGO_WEB_IMAGE" "$web_ref" "$web_id")"; then
    local also=""; [ -z "$api_id$web_id" ] || also=" or image IDs"
    echo "rogo: WARNING $ROGO_API_IMAGE / $ROGO_WEB_IMAGE do not carry the handed-over digests$also — pnpm check and the build run here" >&2
    return 0
  fi
  IMAGES_CHECKED=1
  echo "rogo: $ROGO_API_IMAGE is $api_ref ($api_proof)"
  echo "rogo: $ROGO_WEB_IMAGE is $web_ref ($web_proof)"
}

# ── preflight ───────────────────────────────────────────────────────────────

preflight() {
  # First, so the skip below can fire. Never a refusal: anything it cannot do
  # leaves today's check and build.
  images_resolve || { IMAGES_CHECKED=0; echo "rogo: WARNING reading the handed-over images failed — pnpm check and the build run here" >&2; }

  # The box's own state, before anything is touched: prod's secrets.
  [ -f "$SECRETS_FILE" ] || {
    echo "rogo: $SECRETS_FILE is missing — prod's env lives there" >&2
    refused "$SECRETS_FILE is missing"
    return 1
  }

  # Every key `.env.prod.example` declares AT THE DEPLOYED SHA must exist in the
  # secrets file. Missing-only: extra keys are the operator's business. Checked
  # against the new SHA because that is the code about to run.
  echo "rogo: checking $SECRETS_FILE against .env.prod.example@$DEPLOY_SHA"
  local want have missing
  want="$(git -C "$REPO_DIR" show "$DEPLOY_SHA:.env.prod.example" | grep -oE '^[A-Z][A-Z0-9_]*=' | sed 's/=$//' | sort -u)"
  have="$(grep -oE '^[A-Z][A-Z0-9_]*=' "$SECRETS_FILE" 2>/dev/null | sed 's/=$//' | sort -u || true)"
  missing="$(comm -23 <(printf '%s\n' "$want") <(printf '%s\n' "$have"))"
  if [ -n "$missing" ]; then
    echo "rogo: $SECRETS_FILE is missing keys .env.prod.example requires:" >&2
    printf '%s\n' "$missing" >&2
    refused "$SECRETS_FILE lacks $(printf '%s' "$missing" | tr '\n' ' ')"
    return 1
  fi

  # The test gate. It runs against the BOX's checkout, which must be at exactly
  # the SHA being deployed and clean — otherwise `pnpm check` tests something
  # else and says nothing about this deploy. Both stay when the admin's images
  # let `pnpm check` itself be skipped: they are what the box's checkout is,
  # and `browser_check` runs from it.
  if [ "${NO_CHECK:-0}" -eq 0 ]; then
    local head; head="$(git -C "$REPO_DIR" rev-parse HEAD)"
    if [ "$head" != "$DEPLOY_SHA" ]; then
      echo "rogo: deploying $DEPLOY_SHA but $REPO_DIR is at $head ($(git -C "$REPO_DIR" rev-parse --abbrev-ref HEAD))." >&2
      echo "rogo: pnpm check would test that tree, not this deploy — check out the deployed commit, or pass --no-check." >&2
      refused "$REPO_DIR is at $head, not $DEPLOY_SHA"
      return 1
    fi
    if [ -n "$(git -C "$REPO_DIR" status --porcelain -- . ':(exclude).deploy')" ]; then
      echo "rogo: $REPO_DIR is not clean — commit or stash first:" >&2
      git -C "$REPO_DIR" status --short -- . ':(exclude).deploy' >&2
      refused "$REPO_DIR is not clean"
      return 1
    fi
    if [ "$IMAGES_CHECKED" -eq 1 ]; then
      # The admin ran this very gate on this commit before it pushed these
      # digests, and nothing else can carry them.
      echo "rogo: images for $DEPLOY_SHA are the admin's passed build — skipping pnpm check"
    else
      echo "rogo: pnpm check"
      # Every stage runs (no pass reused from an earlier run on these inputs, scripts/check.sh)
      # and eslint lints cold (a cached pass can be stale on type-aware rules, scripts/lint.sh).
      # With no admin address in its environment: the gate's `GET /gate-passes/<key>`
      # lookup is a dev machine's (scripts/check.sh), never a deploy's. No e2e stack on the box it
      # deploys to (ROGO_GATE_NO_E2E=1): the deploy's own verify and smoke check the stack it brings up.
      ( cd "$REPO_DIR" && unset ROGO_ADMIN_URL ROGO_ADMIN_TOKEN &&
        ROGO_GATE_NO_SKIP=1 ROGO_LINT_NO_CACHE=1 ROGO_GATE_NO_E2E=1 pnpm check )
    fi
  else
    echo "rogo: --no-check — skipping the test gate"
  fi

  compose_pin
  # Before the in-flight guard below: with local's postgres down it reads zero.
  shared_infra_up

  # Nothing deployed yet means no old stack to interrogate and nothing in
  # flight by definition; the two guards below have no previous SHA to compare.
  [ -n "${DEPLOY_PREVIOUS_SHA:-}" ] || { echo "rogo: first deploy — no in-flight work by definition"; return 0; }

  local inflight; inflight="$(inflight_crs)"
  echo "rogo: in-flight change requests: $inflight"

  [ "$DEPLOY_PREVIOUS_SHA" = "$DEPLOY_SHA" ] && { echo "rogo: same SHA already deployed — version guards do not apply"; return 0; }

  # The three guards below protect real production DATA, and develop has none:
  # its CRs are throwaway, its database is recreatable from the seed, and its
  # entire job is to run whatever `develop` currently is. A WORKFLOW_VERSION
  # guard with no --force would block exactly the deploy the environment exists
  # for. Explicit in the environment's `.env` rather than inferred from its name
  # name, so production can never acquire it by accident. A wedged CR on
  # develop costs a `docker compose restart` — the trade CLAUDE.md already
  # makes for the e2e stack.
  if [ "$(env_key DEPLOY_GUARDS on)" = off ]; then
    echo "rogo: DEPLOY_GUARDS=off ($ROGO_ENV) — skipping the version, temporal and migration guards"
    return 0
  fi

  # Temporal replays a running workflow's history against the code the worker
  # booted with. A version bump moves the task queue to rogo-v<N>, and every CR
  # in flight is pinned to the old one — after this deploy no worker polls it,
  # so those CRs never move again. Nothing in flight, nothing stranded: the
  # bump goes through. Otherwise finish or cancel them first, or --force and
  # accept they are stranded (the warning says how to close them out). The
  # version bump itself never blocks — only the CRs it would strand do.
  local old new
  old="$(workflow_version_at "$DEPLOY_PREVIOUS_SHA")"
  new="$(workflow_version_at "$DEPLOY_SHA")"
  if [ "$old" != "$new" ]; then
    if [ "$inflight" -eq 0 ]; then
      echo "rogo: WORKFLOW_VERSION $old -> $new, nothing in flight on rogo-v$old — the new worker serves rogo-v$new"
    elif [ "${FORCE:-0}" -ne 1 ]; then
      echo "rogo: REFUSING — WORKFLOW_VERSION changed ($old -> $new) with $inflight CR(s) in flight on rogo-v$old:" >&2
      inflight_cr_list >&2
      echo "rogo: after this deploy no worker serves rogo-v$old, so they would never move again." >&2
      echo "rogo: let them finish or cancel them, then deploy — or --force to strand them." >&2
      refused "WORKFLOW_VERSION $old -> $new with $inflight CR(s) in flight"
      return 1
    else
      echo "rogo: WARNING — WORKFLOW_VERSION changed ($old -> $new); --force strands $inflight CR(s) on rogo-v$old:" >&2
      inflight_cr_list >&2
      echo "rogo: close each one out after the deploy — terminate workflow cr-<id>, set the row cancelled (CLAUDE.md, 'Workflow code edits')." >&2
    fi
  fi

  # A non-version-bumping change under the temporal tree is meant to be
  # replay-safe (guarded by `wf.patched`), but "meant to be" is what --force is
  # for. No CR in flight, no risk, no refusal.
  local touched
  # Every domain's temporal folder (apps/api/src/<domain>/infrastructure/temporal/) and the
  # pre-refactor apps/api/src/infrastructure/temporal/: `**/` also matches no folder at all.
  touched="$(git -C "$REPO_DIR" diff --name-only "$DEPLOY_PREVIOUS_SHA" "$DEPLOY_SHA" -- ':(glob)apps/api/src/**/infrastructure/temporal/**' | head -1)"
  if [ -n "$touched" ] && [ "$inflight" -gt 0 ] && [ "${FORCE:-0}" -ne 1 ]; then
    echo "rogo: REFUSING — $inflight CR(s) in flight and this deploy touches a temporal folder ($touched)." >&2
    echo "rogo: re-run with --force once you have confirmed the change is replay-safe (pnpm test:replay is part of pnpm check)." >&2
    refused "$inflight CR(s) in flight and a temporal folder changed"
    return 1
  fi

  # Going back across a migration is not a rollback: prisma migrations are
  # forward-only, so the old code would meet a newer schema. Compared by file
  # NAME, in either direction — an added or a removed migration both count.
  # The pre-deploy dump the deployer took is the real undo.
  if [ -n "${DEPLOY_ROLLBACK:-}" ]; then
    local cur_mig prev_mig
    cur_mig="$(git -C "$REPO_DIR" ls-tree -r --name-only "$DEPLOY_PREVIOUS_SHA" -- apps/api/prisma/migrations | sort)"
    prev_mig="$(git -C "$REPO_DIR" ls-tree -r --name-only "$DEPLOY_SHA" -- apps/api/prisma/migrations | sort)"
    if [ "$cur_mig" != "$prev_mig" ] && [ "${FORCE:-0}" -ne 1 ]; then
      echo "rogo: REFUSING — prisma/migrations differ between $DEPLOY_PREVIOUS_SHA and $DEPLOY_SHA (migrations are forward-only)." >&2
      echo "rogo: re-run with --force if you accept the schema will not match $DEPLOY_SHA. The pre-deploy dump is the real undo." >&2
      refused "rolling back across prisma migrations"
      return 1
    fi
  fi
}

# ── build ───────────────────────────────────────────────────────────────────

build() {
  compose_pin
  # Both images already here — the admin's, pulled by its agent before this
  # deploy, or an earlier build of this same commit — are reused: an image is named after its commit,
  # so there is nothing a second build could change. `--rebuild` builds anyway.
  if [ "${REBUILD:-0}" -ne 1 ] && image_present "$ROGO_API_IMAGE" && image_present "$ROGO_WEB_IMAGE"; then
    echo "rogo: $ROGO_API_IMAGE and $ROGO_WEB_IMAGE are on this box — reusing them, nothing to build"
    return 0
  fi
  # Nothing environment-specific is a build input: `web` reads its
  # browser-facing URLs (BROWSER_API_URL, BROWSER_GRAFANA_URL) at run time, so
  # changing one is a restart, not a rebuild. develop has no `proxy` to build.
  # shellcheck disable=SC2086 # a deliberate word split: the service list.
  docker compose build $ROGO_BUILD_SERVICES
}

# ── migrate ─────────────────────────────────────────────────────────────────

migrate() {
  # Deliberately nothing. Rogo migrates in the api image's own entrypoint
  # (`apps/api/docker-entrypoint.sh`: migrate deploy, generate, seed) on every
  # container start, so `up` performs it and a second `migrate deploy` here
  # would only run it twice.
  #
  # The deployer has already taken its dump by the time this is called, so the
  # ordering the hook exists to guarantee still holds — the dump precedes `up`.
  #
  # A failed migration therefore kills the api container, which surfaces as a
  # `--wait` timeout in `up`, not as an error here.
  echo "rogo: migrations run in the api entrypoint on start — nothing to do here"
}

# ── up ──────────────────────────────────────────────────────────────────────

up() {
  compose_pin

  if [ "$ROGO_ENV" = develop ]; then
    # `run --rm`, not `up -d`: both one-shots must have FINISHED, and `up -d`
    # returns when a container starts. The api's entrypoint is `set -euo
    # pipefail` with `prisma migrate deploy` first, so a database that does not
    # exist yet is P1003 and a dead container, not a wait. `run --rm` blocks
    # and propagates the exit code, which `set -e` above turns into a stop.
    # Again here: the build in between takes minutes.
    shared_infra_up
    echo "rogo: create-db"
    docker compose run --rm create-db
    echo "rogo: temporal-namespace"
    docker compose run --rm temporal-namespace
  else
    # A one-shot that registers the Temporal namespace. It must finish before the
    # stack, and it exits, so it is brought up WITHOUT --wait (which would wait
    # for a health state it never reports). Prod gets away with not blocking
    # because the Temporal client retries until the namespace appears.
    echo "rogo: temporal-bootstrap"
    docker compose up -d temporal-bootstrap
  fi

  # Compose's own healthchecks are the gate — ten minutes, no hand-rolled poll.
  # On prod, postgres, redis and temporal come up as dependencies rather than
  # being named; on develop they are local's and already running.
  # `--no-build`: build() made or kept the images; an `up` that found one
  # missing would otherwise build it behind that decision. (The one-shots above
  # have no build, and neither has anything they depend on.)
  echo "rogo: the stack"
  # shellcheck disable=SC2086 # a deliberate word split: the service list.
  docker compose up -d --wait --wait-timeout 600 --no-build $ROGO_UP_SERVICES

  box_janitor
}

# The janitor is the box's, not prod's: it runs in the `rogo-box` project
# (docker-compose.box.yml), which no deploy starts. A stack deployed before the
# move still has its own `janitor`, an orphan `up` never removes — taken out here
# by its compose labels (this project, service `janitor`), never by a name. Then
# a box with no `rogo-box` janitor is said, loudly, without failing the deploy.
box_janitor() {
  local stale
  stale="$(docker ps -aq --filter "label=com.docker.compose.project=$ROGO_PROJECT" \
    --filter label=com.docker.compose.service=janitor)"
  if [ -n "$stale" ]; then
    echo "rogo: removing $ROGO_PROJECT's old janitor — it is rogo-box's now"
    # shellcheck disable=SC2086 # container ids, one per word.
    docker rm -f $stale >/dev/null
  fi
  if [ -z "$(docker ps -q --filter label=com.docker.compose.project=rogo-box \
    --filter label=com.docker.compose.service=janitor)" ] &&
    [ -z "$(docker ps -q --filter label=com.docker.compose.project=rogo-core-box \
    --filter label=com.docker.compose.service=janitor)" ]; then
    echo "rogo: WARNING no rogo-box janitor runs on this box — from the prod checkout:" >&2
    echo "rogo:   docker compose -f docker-compose.box.yml up -d" >&2
  fi
}

# ── verify ──────────────────────────────────────────────────────────────────

verify() {
  compose_pin
  # Every check keeps a one-line reason, and the end prints all three: a bare
  # "webhook=FAIL" under a screen of output said something failed, not what,
  # nor what makes it pass.
  local stack=ok webhook=ok auth=ok models=ok
  local stack_why="api, worker and web are healthy and answer requests"
  local webhook_why auth_why models_why out

  # Container health plus a real request to api, worker and web. Run from the
  # BUILD worktree so it is this SHA's idea of healthy.
  if API_URL="$ROGO_API_ORIGIN" WEB_URL="$ROGO_WEB_ORIGIN_LOCAL" \
     API_SERVICE="$ROGO_API_SERVICE" WORKER_SERVICE="$ROGO_WORKER_SERVICE" WEB_SERVICE="$ROGO_WEB_SERVICE" \
     "$BUILD_DIR/scripts/stack-verify.sh"; then :; else
    stack=FAIL
    stack_why="stack-verify failed — its lines above name the service"
  fi

  # The GitHub App must point at this box. Runs inside the api container because
  # that is where the App credentials are; `-e NODE_OPTIONS=` clears the dev
  # `--inspect` so the one-shot does not collide with the server's port. Its
  # JSON (stdout) and pnpm's noise stay captured; its `webhook: <reason>` line
  # (stderr) is what gets shown.
  # `--redeliver`: a delivery that failed while this very deploy had the api
  # down is a 502 that says nothing about the App. The check redelivers it once
  # and judges the redelivery (a duplicate push is a no-op in the handler).
  if [ "$(env_key ROGO_WEBHOOK)" = off ]; then
    webhook=off
    webhook_why="ROGO_WEBHOOK=off: this environment receives no webhooks; the reconciler reads GitHub"
  else
    if out="$(docker compose exec -T -u node -e NODE_OPTIONS= "$ROGO_API_SERVICE" \
        pnpm --filter @rogo/api exec tsx scripts/check-github-webhook.ts --expect-url "$WEBHOOK_URL" --redeliver 2>&1)"; then :; else webhook=FAIL; fi
    webhook_why="$(printf '%s\n' "$out" | sed -n 's/^webhook: //p' | tail -n 1)"
    [ -n "$webhook_why" ] || webhook_why="the check gave no reason; its last lines: $(printf '%s\n' "$out" | tail -n 3 | tr '\n' ' ')"
  fi

  # What an authed route answers with no token, which is a statement about the
  # stack actually running rather than about the config: 401 on prod, where
  # docker-compose.prod.yml force-sets AUTH_BYPASS=false, and 200 on develop,
  # which runs with bypass on so /cr-* can drive it. Per environment and never
  # a wildcard — on prod, 200 is the failure this check exists to catch, and
  # 000 (nothing listening) fails on both.
  local status
  status="$(curl -sS -o /dev/null -w '%{http_code}' "$ROGO_API_ORIGIN/api/change-requests" || echo 000)"
  if [ "$status" = "$ROGO_EXPECT_AUTH" ]; then
    auth_why="/api/change-requests with no token answers $status, as it must here"
  else
    auth=FAIL
    auth_why="/api/change-requests with no token answered $status, expected $ROGO_EXPECT_AUTH"
  fi

  # Every REQUIRED model use reaches a model on this box (_plans/dispatcher-keeps-work-moving.md
  # 1.6): the running api's own `model_uses` readiness check, read from its system-status report
  # inside the api container (`/health`, behind the machine secret the container holds) and judged
  # by the words the check writes — no resolver here. Only a required use that resolves to nothing
  # fails: the rest of the system status (a first bring-up is `down` by design, stack-verify.sh)
  # and a use whose recent calls failed are corrected afterwards, from the pages this keeps up.
  # A production box fails on it; develop shows it as WARN and goes on (the plan names production:
  # develop's own deploys are what a fix is tried on).
  if out="$(docker compose exec -T -u node -e NODE_OPTIONS= "$ROGO_API_SERVICE" \
      pnpm --filter @rogo/api exec tsx scripts/check-model-uses.ts 2>&1)"; then :
  elif [ "$ROGO_ENV" = prod ]; then models=FAIL
  else models=WARN
  fi
  models_why="$(printf '%s\n' "$out" | sed -n 's/^model-uses: //p' | tail -n 1)"
  [ -n "$models_why" ] || models_why="the check gave no reason; its last lines: $(printf '%s\n' "$out" | tail -n 3 | tr '\n' ' ')"

  local verdict=PASS
  if [ "$stack" != ok ] || { [ "$webhook" != ok ] && [ "$webhook" != off ]; } || [ "$auth" != ok ] || [ "$models" = FAIL ]; then verdict=FAIL; fi
  echo "rogo: verify $verdict" >&2
  printf 'rogo:   %-8s %-4s  %s\n' \
    stack "$stack" "$stack_why" \
    webhook "$webhook" "$webhook_why" \
    auth "$auth" "$auth_why" \
    models "$models" "$models_why" >&2
  [ "$verdict" = PASS ] || return 1

  docker compose ps --format '{{.Service}} {{.State}} {{.Health}}'
  echo "rogo: in-flight change requests: $(inflight_crs)"
}

# ── prune: the images no record needs ───────────────────────────────────────
#
# Called by the deployer after it has recorded a passed deploy, and only when
# this recipe declares it (a rollback runs an older recipe that may not), with
# `|| true` — a prune that fails never fails a deploy that passed.
#
# Images are named after commits, so they pile up one pair per deploy. This
# removes, on this daemon, the images labelled `rogo.image=rogo` — what
# compose builds here (docker-compose.prod.yml / .develop.yml `build.labels`)
# and what the admin's build box builds and its agent pulls here — by image ID,
# never by name (_docs/environments.md, "Ownership — labels and locks, never
# names"). It keeps every image that carries the SHA of:
#   - any record of this product: every environment's `.deploy/current` and
#     `previous` (each checkout's `_repos/<repo>-<env>/.deploy/`, and
#     `_<env>/.deploy/` should records ever move there) — develop and prod can
#     share a daemon (so can named instances), and a rollback must find its images;
#   - the newest $ROGO_IMAGE_KEEP SHAs on the daemon, by image creation time.
# An image with no SHA tag left (a local build a pull or rebuild replaced) is
# removed. `-f` because a pulled image is referenced twice — `rogo-core-api:<sha>`
# and `<registry>/rogo-core-api@<digest>` — and the daemon refuses an unforced
# removal of either by ID; it still refuses, `-f` or not, an image a running
# container uses, and that refusal is left standing (`|| true`).
ROGO_IMAGE_KEEP=5

prune() {
  local keep=" " f sha n=0 id refs ref tag line kept=0 removed=0
  for f in "$PRODUCT_DIR"/_repos/*/.deploy/current "$PRODUCT_DIR"/_repos/*/.deploy/previous \
           "$PRODUCT_DIR"/_*/.deploy/current "$PRODUCT_DIR"/_*/.deploy/previous; do
    [ -f "$f" ] || continue
    sha="$(sed -n 's/^SHA_CURRENT=//p' "$f" | tail -n1)"
    [ -n "$sha" ] || continue
    case "$keep" in *" $sha "*) ;; *) keep="$keep$sha "; echo "rogo: images: keep $sha (${f#"$PRODUCT_DIR"/})" ;; esac
  done

  # One line per image ID, newest first (the daemon lists by creation time):
  # `<id> <repo>:<tag> <repo>:<tag> …`. A pulled image appears twice in
  # `docker images` (local name, registry name), as does a re-tag; one ID.
  local listing
  listing="$(docker images --no-trunc --filter label=rogo.image=rogo-core --format '{{.ID}} {{.Repository}}:{{.Tag}}' 2>/dev/null |
    awk '{ if (!($1 in refs)) { order[++n] = $1; refs[$1] = $2 } else refs[$1] = refs[$1] " " $2 }
         END { for (i = 1; i <= n; i++) print order[i], refs[order[i]] }')" || true

  # The newest N SHAs, after the recorded ones.
  while read -r id refs; do
    [ -n "$id" ] || continue
    for ref in $refs; do
      tag="${ref##*:}"
      printf '%s' "$tag" | grep -qE '^[0-9a-f]{7,40}$' || continue
      case "$keep" in *" $tag "*) continue ;; esac
      [ "$n" -lt "$ROGO_IMAGE_KEEP" ] || continue
      n=$((n + 1)); keep="$keep$tag "
      echo "rogo: images: keep $tag (newest $ROGO_IMAGE_KEEP)"
    done
  done <<<"$listing"

  while read -r id refs; do
    [ -n "$id" ] || continue
    line=remove
    for ref in $refs; do
      tag="${ref##*:}"
      case "$keep" in *" $tag "*) line=keep ;; esac
    done
    if [ "$line" = keep ]; then
      kept=$((kept + 1))
      continue
    fi
    echo "rogo: images: remove $id ($refs)"
    docker image rm -f "$id" >/dev/null || true
    removed=$((removed + 1))
  done <<<"$listing"
  echo "rogo: images: kept $kept, removed $removed (every recorded SHA and the newest $ROGO_IMAGE_KEEP)"
}

# ── delegated: status, logs, smoke, browser_check ───────────────────────────

status() {
  compose_pin
  docker compose ps --format '{{.Service}} {{.State}} {{.Health}}'
  echo "in-flight change requests: $(inflight_crs)"
}

logs() {
  compose_pin
  # The build worktree's script, not `pnpm logs`: the box's login shell has an
  # old Node, and pnpm 11 needs >= 22 and dies on `node:sqlite`.
  # `--project` is what separates the environments that share one Loki:
  # develop's lines land in local's Loki (docker-compose.develop-logs.yml)
  # beside local's own, and `stack` is the same `rogo` on every stack by design.
  LOKI_URL="$ROGO_LOKI_URL" API_URL="$ROGO_API_ORIGIN" \
    "$BUILD_DIR/scripts/logs.sh" "$@" "--project=$ROGO_PROJECT"
}

smoke() {
  # Unauthenticated, against the REAL public origin — this is the one check that
  # exercises the tailnet ingress and the Auth0 redirect rather than the stack.
  # Both assertions are production's: develop is tailnet-only behind its own
  # `tailscale serve` and runs AUTH_BYPASS=true, so every one of them would be
  # wrong there rather than merely unnecessary.
  [ "$ROGO_ENV" = prod ] || { echo "rogo: smoke is production's (Auth0 + the public origin) — nothing to run for $ROGO_ENV"; return 0; }
  PUBLIC_URL="$PUBLIC_HOST" "$BUILD_DIR/scripts/prod-smoke.sh"
}

browser_check() {
  # A real browser signing in and rendering the pages. Exit 2 means "no
  # credentials to sign in with", which is a gap in the box's secrets rather
  # than a broken deploy — the caller decides what to make of it.
  # The CHECKOUT's copy of the script, not the build worktree's: it imports
  # @playwright/test, which only the checkout has installed (a build worktree
  # carries no node_modules), and preflight pins the checkout at the deployed
  # SHA anyway.
  [ "$ROGO_ENV" = prod ] || { echo "rogo: browser-check signs in through Auth0 — nothing to run for $ROGO_ENV"; return 0; }
  set -a
  # shellcheck disable=SC1090
  . "$SECRETS_FILE"
  set +a
  PUBLIC_URL="$PUBLIC_HOST" \
  PROFILE_DIR="$RECORD_DIR/browser-profile" \
  SHOT_DIR="$RECORD_DIR/browser-check" \
  SMOKE_ENV_FILE="$SECRETS_FILE" \
    node "$REPO_DIR/scripts/prod-browser-check.mjs"
}
