#!/usr/bin/env bash
# A throwaway copy of a production instance on mac02 (_plans/prod-copy-to-local.md).
#
#   pnpm copy:from <instance> [--fresh] [--drive] [--route <ID>=<url>[,<key>]]... [--assign <activity>=<agentId>]...
#   pnpm copy:from --empty               # the copy's stack on an empty database
#   pnpm copy:drive [--route ...]... [--assign ...]...   # start the worker on an existing copy (Phase 4)
#   pnpm copy:down                       # scripts/prod-copy/down.sh
#
# <instance> is `prod` (Rogo's prod, mac03) or a named one (`prod-mac04`). The copy is its own
# compose project, `rogo-copy`, under `$SOURCE_ROOT/shyfox/rogo/_copy/`: the source's database
# and the repositories it governs, run on the editing clone's code with hot reload. Nothing is
# written on the source box, on GitHub, or in local's or develop's data; no model is called
# unless a `--route` is passed.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
. "$here/lib.sh"
ROOT="$(cd "$here/../.." && pwd)"

usage() { copy_die "usage: copy.sh {from <instance> [--fresh] [--drive] [--route ID=URL[,KEY]]... [--assign ACTIVITY=AGENT_ID]... | from --empty | drive [--route ...]... [--assign ...]... | up}"; }

# ── the env files (1.1, 1.4) ────────────────────────────────────────────────

# Removed by name from `.env` before anything of the copy reads it. Credentials, provider routes,
# harness switches, and every key the copy sets for itself.
COPY_STRIP_KEYS=(
  COMPOSE_PROJECT_NAME COMPOSE_FILE TEMPORAL_TASK_QUEUE DEVELOP_COMPOSE_PROJECT ADMIN_COMPOSE_PROJECT
  GITHUB_APP_ID GITHUB_APP_INSTALLATION_ID GITHUB_APP_PRIVATE_KEY GITHUB_WEBHOOK_SECRET
  CLAUDE_CODE_OAUTH_TOKEN ANTHROPIC_API_KEY OPENROUTER_API_KEY VOYAGE_API_KEY OPENAI_API_KEY CODEX_HOME
  ROGO_OPS_HOOK_SECRET ROGO_API_TOKEN 'ROGO_PROVIDER_[A-Z0-9_]+'
  ROGO_PROVIDER_OLLAMA_URL ROGO_PROVIDER_OLLAMA_KEY ROGO_PROVIDER_SPLASH_URL ROGO_PROVIDER_SPLASH_KEY
  ROGO_PROVIDER_OPENROUTER_URL ROGO_PROVIDER_OPENROUTER_KEY ROGO_PROVIDER_TYPESAFE_URL ROGO_PROVIDER_TYPESAFE_KEY
  ROGO_DEFAULT_HARNESS ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS ROGO_DEV_GRANTS_FILE ROGO_GRANTS ROGO_ALL_ACCESS_SUBJECTS
  AUDIT_INGEST_URL ADMIN_INGEST_TOKEN BOT_HOOKS_SECRET_KEY CONNECTOR_SECRET_KEY
  ROGO_DATA_DIR ROGO_GIT_DATA ROGO_SOURCE_ROOT ROGO_SOURCE_VOLUME ROGO_ADMIN_DIR
  ROGO_API_URL ROGO_SSH_HOST ROGO_SSH_USER ROGO_PREVIEW_URL_HOST
  APP_BASE_URL WEB_ORIGIN AUTH_BYPASS DISPATCH_SWEEP_MS BOT_HOOK_DISPATCH_MS CR_REAPER_INTERVAL_MS
  DISPATCH_JUDGE_MAX_PER_DAY BASE_CONFLICT_PROPOSE_MS FUNCTIONAL_AREA_REFRESH_INTERVAL_MS
)

strip_env() {
  local re; re="$(IFS='|'; echo "${COPY_STRIP_KEYS[*]}")"
  grep -v -E "^[[:space:]]*(export[[:space:]]+)?($re)=" "$1" || true
}

# The tailnet name the copy is served at (`tailscale serve`, as local's :5443 and develop's :6443).
copy_host() {
  if [ -n "${ROGO_COPY_HOST:-}" ]; then echo "$ROGO_COPY_HOST"; return; fi
  tailscale status --json 2>/dev/null | jq -r '.Self.DNSName' | sed 's/\.$//'
}

# Routes from `--route ID=URL[,KEY]` only; anything else stays empty in the copy.
ROUTES=()
add_route() {
  local spec="$1" id rest url key
  id="${spec%%=*}"; rest="${spec#*=}"
  [ "$id" != "$spec" ] && [ -n "$rest" ] || copy_die "--route wants ID=URL[,KEY], got '$spec'"
  id="$(echo "$id" | tr '[:lower:]' '[:upper:]')"
  case "$id" in OLLAMA | SPLASH | OPENROUTER | TYPESAFE) ;; *) copy_die "--route: unknown provider '$id'" ;; esac
  url="${rest%%,*}"; key=""; [ "$rest" = "$url" ] || key="${rest#*,}"
  ROUTES+=("COPY_ROUTE_${id}_URL=$url")
  [ -z "$key" ] || ROUTES+=("COPY_ROUTE_${id}_KEY=$key")
}

# `--assign <activityType>=<agentId>`: the one step a `--route` is for. Every other step stays Null.
ASSIGNS=()
add_assign() {
  local spec="$1" act agent
  act="${spec%%=*}"; agent="${spec#*=}"
  [ "$act" != "$spec" ] && [ -n "$act" ] && [ -n "$agent" ] || copy_die "--assign wants ACTIVITY=AGENT_ID, got '$spec'"
  [[ "$act" =~ ^[a-z0-9_]+$ ]] || copy_die "--assign: '$act' is not an activity type"
  [[ "$agent" =~ ^[0-9a-f-]{36}$ ]] || copy_die "--assign: '$agent' is not an agent id"
  ASSIGNS+=("$act=$agent")
}

# 4.2 — before every up: no provider keeps a URL from an earlier run (the seed copies a route's
# URL into an empty row at boot, so only this run's `--route` refills it), every step is back on
# Null (System's own steps on System), then each `--assign` puts its one activity, at every scope,
# on the agent it names.
reset_runs() {
  local a act agent sql
  sql="update models.providers set base_url = null;
update agent_execution.activity_agents set agent_id = '00000000-0000-4000-8000-000000000010'
 where agent_id is not null and agent_id <> '00000000-0000-4000-8000-000000000012';"
  for a in ${ASSIGNS[@]+"${ASSIGNS[@]}"}; do
    act="${a%%=*}"; agent="${a#*=}"
    [ "$(psql_copy -d rogo -Atc "select count(*) from agent_execution.agents where id = '$agent'")" = 1 ] ||
      copy_die "--assign: no agent $agent in the copy"
    [ "$(psql_copy -d rogo -Atc "select count(*) from agent_execution.activity_agents where activity_type = '$act'")" -gt 0 ] ||
      copy_die "--assign: no assignment of '$act' in the copy"
    sql="$sql
update agent_execution.activity_agents set agent_id = '$agent' where activity_type = '$act';"
  done
  psql_copy -d rogo -q -c "begin; $sql commit;"
  [ "${#ASSIGNS[@]}" = 0 ] || copy_say "assigned: ${ASSIGNS[*]} (every other step on Null)"
}

write_env() {
  local o=$COPY_OFF host origin
  [ -f "$ROOT/.env" ] || copy_die "no $ROOT/.env"
  host="$(copy_host)"; [ -n "$host" ] || copy_die "cannot tell this box's tailnet name (set ROGO_COPY_HOST)"
  origin="https://$host:$COPY_HTTPS_PORT"
  mkdir -p "$COPY_DIR/ssh"
  # What api, worker and web load (the overlay's env_file).
  strip_env "$ROOT/.env" > "$COPY_DIR/app.env"
  # What compose interpolates with (--env-file), slot.sh's write_env shape.
  {
    strip_env "$ROOT/.env"
    echo
    echo "# --- the copy (generated by scripts/prod-copy/copy.sh) ---"
    echo "COMPOSE_PROJECT_NAME=$COPY_PROJECT"
    echo "COPY_DIR=$COPY_DIR"
    echo "COPY_ORIGIN=$origin"
    echo "ROGO_DATA_DIR=$COPY_DIR/data"
    echo "ROGO_GIT_DATA=$COPY_DIR/data"
    echo "ROGO_SOURCE_ROOT=$COPY_DIR/source"
    echo "ROGO_SOURCE_VOLUME=$COPY_DIR/source"
    echo "POSTGRES_PORT=$((5436 + o))"
    echo "REDIS_PORT=$((6381 + o))"
    echo "TEMPORAL_PORT=$((7233 + o))"
    echo "TEMPORAL_UI_PORT=$((8233 + o))"
    echo "API_PORT=$((4500 + o))"
    echo "INSPECT_PORT=$((9229 + o))"
    echo "WEB_PORT=$((3500 + o))"
    echo "LOKI_PORT=$((3501 + o))"
    echo "TEMPO_HTTP_PORT=$((3502 + o))"
    echo "TEMPO_OTLP_HTTP_PORT=$((4318 + o))"
    echo "TEMPO_OTLP_GRPC_PORT=$((4317 + o))"
    echo "PROMETHEUS_PORT=$((9595 + o))"
    echo "GRAFANA_PORT=$((3505 + o))"
    if [ "${#ROUTES[@]}" -gt 0 ]; then printf '%s\n' "${ROUTES[@]}"; fi
  } > "$COPY_DIR/copy.env"
  chmod 600 "$COPY_DIR/app.env" "$COPY_DIR/copy.env"
}

dc() {
  copy_guard
  ( cd "$ROOT" && docker compose -p "$COPY_PROJECT" --env-file "$COPY_DIR/copy.env" \
      -f docker-compose.yml -f docker-compose.copy.yml "$@" )
}

# One key of copy.env; the file is never sourced (it carries .env's values as written).
copy_env_key() { sed -n "s/^$1=//p" "$COPY_DIR/copy.env" | tail -1; }

psql_copy() { dc exec -T postgres psql -v ON_ERROR_STOP=1 -U rogo "$@"; }

# ── the source's dump (2.2) ─────────────────────────────────────────────────

# Prints the path of the dump to restore. Default: the newest hourly/daily dump on this box's
# drive (the admin's `backups` service), no ssh. `--fresh`, or no backup here: `pg_dump` on the
# source streamed to stdout, so nothing is written there.
get_dump() {
  local fresh="$1" newest out="$COPY_DIR/dumps/$SRC_INSTANCE.dump"
  mkdir -p "$COPY_DIR/dumps"
  # Only prod's hourly copies are kept fresh on the drive (the admin's `backups` service); a named
  # instance's folder there may hold nothing but an empty first dump, so it is always pg_dump'd.
  if [ "$fresh" = 0 ] && [ "$SRC_INSTANCE" = prod ] && [ -d "$SRC_BACKUPS" ]; then
    newest="$(ls -t "$SRC_BACKUPS"/rogo-*.dump 2>/dev/null | head -1 || true)"
    if [ -n "$newest" ]; then
      copy_say "dump: $newest (the drive's copy, $(date -r "$newest" '+%F %T'))" >&2
      echo "$newest"; return
    fi
  fi
  copy_say "dump: pg_dump on $SRC_BOX ($SRC_PG) -> $out" >&2
  copy_remote "docker exec $SRC_PG pg_dump -U rogo -Fc -d rogo" > "$out.part"
  mv "$out.part" "$out"
  echo "$out"
}

# ── restore (2.3) ───────────────────────────────────────────────────────────

restore() {
  local dump="$1"
  dc up -d --wait postgres
  # api and web may be up from an earlier copy: down first, so nothing reads mid-restore.
  dc stop api web worker >/dev/null 2>&1 || true
  psql_copy -d postgres -qc "select pg_terminate_backend(pid) from pg_stat_activity where datname = 'rogo' and pid <> pg_backend_pid()" >/dev/null
  psql_copy -d postgres -qc 'drop database if exists rogo' -c 'create database rogo owner rogo'
  # The container reads the dump on stdin; nothing is copied into it.
  dc exec -T postgres pg_restore -U rogo -d rogo --no-owner --no-privileges --exit-on-error < "$dump"
  # A dump of an empty or half-made database restores cleanly and copies nothing.
  [ "$(psql_copy -d rogo -Atc "select to_regclass('organization.repositories') is not null")" = t ] ||
    copy_die "$(basename "$dump") holds no Rogo schema (organization.repositories) — try --fresh"
  copy_say "restored $(basename "$dump") into $COPY_PROJECT's rogo"
}

# ── rewrite (2.4) ───────────────────────────────────────────────────────────

rewrite() {
  local src_root src_data
  src_root="$(copy_remote "docker inspect $SRC_API --format '{{range .Config.Env}}{{println .}}{{end}}'" | sed -n 's/^SOURCE_ROOT=//p')"
  src_data="$(copy_remote "docker inspect $SRC_API --format '{{range .Config.Env}}{{println .}}{{end}}'" | sed -n 's/^DATA_DIR=//p')"
  [ -n "$src_root" ] && [ -n "$src_data" ] || copy_die "cannot read SOURCE_ROOT / DATA_DIR of $SRC_API on $SRC_BOX"
  printf 'SRC_SOURCE_ROOT=%s\nSRC_DATA_DIR=%s\n' "$src_root" "$src_data" > "$COPY_DIR/source.env"
  psql_copy -d rogo -q \
    -v src_root="${src_root%/}" -v src_data="${src_data%/}" \
    -v copy_root="$COPY_DIR/source" -v copy_data="$COPY_DIR/data" \
    < "$here/rewrite.sql"
  copy_say "rewritten: paths $src_root -> $COPY_DIR/source, $src_data -> $COPY_DIR/data; providers, assignments, run state"
  copy_transcripts "${src_data%/}" "${src_root%/}" "$COPY_DIR/data" "$COPY_DIR/source"
}

# ── the governed repos (Phase 3) ────────────────────────────────────────────

repos() {
  local src_root clone bare wts mirror wt n=0
  src_root="$(sed -n 's/^SRC_SOURCE_ROOT=//p' "$COPY_DIR/source.env")"; src_root="${src_root%/}"
  while IFS= read -r clone <&3; do
    [ -n "$clone" ] || continue
    case "$clone" in /* | *..*) copy_die "REFUSED clone_path '$clone' is not relative" ;; esac
    bare="$COPY_DIR/source/$clone.git"; wts="$COPY_DIR/source/$clone-worktrees"
    mkdir -p "$(dirname "$bare")"
    # 3.1 — read from the source: rsync pulls, it never writes there.
    if ! copy_remote "test -d '$src_root/$clone.git'"; then
      copy_say "repo $clone: no $clone.git on $SRC_BOX — skipped" ; continue
    fi
    copy_pull "$src_root/$clone.git/" "$bare/"
    if copy_remote "test -d '$src_root/$clone-worktrees'"; then
      copy_pull "$src_root/$clone-worktrees/" "$wts/"
    fi
    # 3.2 — every worktree's two absolute pointers onto the copy's paths.
    if [ -d "$wts" ]; then
      for wt in "$wts"/*/; do
        [ -e "$wt/.git" ] || continue
        git -C "$bare" worktree repair "${wt%/}" >/dev/null 2>&1 || true
      done
      for wt in "$wts"/*/; do
        [ -e "$wt/.git" ] || continue
        git -C "${wt%/}" status --porcelain >/dev/null || copy_die "worktree ${wt%/} still broken after repair"
      done
    fi
    # 3.3 — a local bare mirror is the only remote the copy can reach.
    mirror="$COPY_DIR/source/_mirrors/$clone.git"
    rm -rf "$mirror"; mkdir -p "$(dirname "$mirror")"
    git clone -q --mirror "$bare" "$mirror"
    git -C "$bare" remote set-url origin "file://$mirror" 2>/dev/null || git -C "$bare" remote add origin "file://$mirror"
    git -C "$bare" remote set-url --push origin "file://$mirror"
    psql_copy -d rogo -qc "update organization.repositories set repo_url = 'file://$mirror' where clone_path = '$clone'"
    n=$((n + 1))
    copy_say "repo $clone: copied, worktrees repaired, origin -> file://$mirror"
  done 3< <(psql_copy -d rogo -Atc 'select clone_path from organization.repositories order by clone_path')
  copy_say "$n repositories copied"
}

# ── up (3.4), with the seed's additions removed after every boot ──────────────

serve() {
  command -v tailscale >/dev/null || { copy_say "no tailscale: open http://127.0.0.1:$((3500 + COPY_OFF))"; return; }
  tailscale serve --bg --https="$COPY_HTTPS_PORT" --set-path=/ "http://127.0.0.1:$((3500 + COPY_OFF))" >/dev/null
  tailscale serve --bg --https="$COPY_HTTPS_PORT" --set-path=/api "http://127.0.0.1:$((4500 + COPY_OFF))/api" >/dev/null
  tailscale serve --bg --https="$COPY_HTTPS_PORT" --set-path=/socket.io "http://127.0.0.1:$((4500 + COPY_OFF))/socket.io" >/dev/null
}

up() {
  local drive="$1" services=(api web)
  [ "$drive" = 1 ] && services+=(worker)
  local profile=(); [ "$drive" = 1 ] && profile=(--profile drive)
  dc ${profile[@]+"${profile[@]}"} up -d temporal-bootstrap
  dc ${profile[@]+"${profile[@]}"} up -d --wait --wait-timeout 600 "${services[@]}"
  after_boot
  serve
  copy_say "up: $(copy_env_key COPY_ORIGIN)  (web 127.0.0.1:$((3500 + COPY_OFF)), api 127.0.0.1:$((4500 + COPY_OFF)))$([ "$drive" = 1 ] && echo ', worker on')"
}

after_boot() {
  psql_copy -d rogo -q < "$here/after-boot.sql"
  placeholders
}

# 4.3 — the source's Temporal history is not copied, and redo and restart refuse a change request
# Temporal has no workflow for. So each started copied CR gets one in the copy's own Temporal:
# `cr-<id>`, started on a queue no worker polls and terminated at once, its memo carrying the
# CR's generation. A redo then finds a closed run and starts the next generation the way it does
# on any terminated CR (`CrRecovery.redoFrom`). One that already has a workflow is left alone.
placeholders() {
  local id gen memo n=0
  while IFS='|' read -r id gen <&3; do
    [ -n "$id" ] || continue
    memo=""; [ "$gen" -gt 0 ] && memo="--memo rogoGeneration=$gen"
    dc run --rm --no-deps -T temporal-bootstrap "
      temporal workflow describe --address temporal:7233 -n default -w cr-$id >/dev/null 2>&1 && exit 0
      temporal workflow start --address temporal:7233 -n default -w cr-$id \
        --type copiedFromSource -t rogo-copy-placeholder $memo >/dev/null &&
      temporal workflow terminate --address temporal:7233 -n default -w cr-$id \
        --reason 'copied from ${SRC_INSTANCE:-its source}; its history stays on the source' >/dev/null && echo made
    " </dev/null 2>/dev/null | grep -q made && n=$((n + 1))
  done 3< <(psql_copy -d rogo -Atc 'select cr_id, generation from change_requests.cr where doc ? '\''progress'\''')
  [ "$n" = 0 ] || copy_say "$n copied change requests given a closed placeholder workflow (redo/restart work)"
}

# ── commands ────────────────────────────────────────────────────────────────

cmd_from() {
  local inst="" fresh=0 drive=0 empty=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --fresh) fresh=1 ;;
      --drive) drive=1 ;;
      --empty) empty=1 ;;
      --route) [ $# -ge 2 ] || usage; add_route "$2"; shift ;;
      --route=*) add_route "${1#--route=}" ;;
      --assign) [ $# -ge 2 ] || usage; add_assign "$2"; shift ;;
      --assign=*) add_assign "${1#--assign=}" ;;
      -*) usage ;;
      *) [ -z "$inst" ] || usage; inst="$1" ;;
    esac
    shift
  done
  copy_guard
  if [ "$empty" = 1 ]; then
    [ -z "$inst" ] || usage
    mkdir -p "$COPY_DIR"/{data,source,dumps}
    write_env
    up "$drive"
    return
  fi
  [ -n "$inst" ] || usage
  copy_resolve "$inst"
  check_source
  mkdir -p "$COPY_DIR"/{data,source,dumps}
  write_env
  restore "$(get_dump "$fresh")"
  rewrite
  repos
  reset_runs
  up "$drive"
}

# 2.1 — the operator's own ssh to the source works without a prompt, docker is there, and the
# repositories' folder is readable.
check_source() {
  copy_remote "docker inspect $SRC_PG --format '{{.State.Running}}'" >/dev/null 2>&1 ||
    copy_die "cannot reach $SRC_PG on $SRC_BOX non-interactively (ssh -o BatchMode=yes $SRC_BOX)"
  copy_remote "ls '$COPY_BOX_SOURCE_ROOT/shyfox' >/dev/null" ||
    copy_die "cannot read $COPY_BOX_SOURCE_ROOT/shyfox on $SRC_BOX"
  copy_say "source: $SRC_INSTANCE on $SRC_BOX, project $SRC_PROJECT"
}

cmd_drive() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --route) [ $# -ge 2 ] || usage; add_route "$2"; shift ;;
      --route=*) add_route "${1#--route=}" ;;
      --assign) [ $# -ge 2 ] || usage; add_assign "$2"; shift ;;
      --assign=*) add_assign "${1#--assign=}" ;;
      *) usage ;;
    esac
    shift
  done
  copy_guard
  [ -f "$COPY_DIR/copy.env" ] || copy_die "no copy at $COPY_DIR — pnpm copy:from <instance> first"
  write_env
  reset_runs
  up 1
}

case "${1:-}" in
  from) shift; cmd_from "$@" ;;
  drive) shift; cmd_drive "$@" ;;
  up) shift; copy_guard; [ -f "$COPY_DIR/copy.env" ] || copy_die "no copy at $COPY_DIR"; up 0 ;;
  *) usage ;;
esac
