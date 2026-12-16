#!/usr/bin/env bash
# A production instance's data, in LOCAL itself (`rogo-core-local`, https://mac02…:5443) —
# _docs/environments.md, "A production instance's data in local".
#
#   pnpm copy:local <instance>              # prod (mac03) or prod-mac04; replaces local's data and runs
#   pnpm copy:local back <backup.dump>      # local's own data again
#
# Local's `rogo` database is backed up, then replaced by the instance's (develop's `rogo_develop`
# and the admin's databases on the same Postgres are not touched) and rewritten as the copy's is
# (scripts/prod-copy/rewrite.sql). Every repository it governs is rsynced FROM the source box to the
# same path here, whatever was at that path first moved aside into the backup folder; its `origin`
# and `repo_url` become a bare mirror under `_local/mirrors/`, so nothing the copy does reaches
# GitHub or any branch there (develop, main). Nothing is written on the source box.
#
# The runs come along (_plans/copy-local-runs-carry-on.md): the source's Temporal databases are
# restored whole into `temporal_copy` / `temporal_copy_visibility` on local's Postgres and served
# by their own Temporal, `temporal-copy` (`docker-compose.copy-local.yml`, added to COMPOSE_FILE in
# .env), which local's api and worker use while the copy is in place. Local's own Temporal — and
# develop's namespace on it — is not touched. So a copied change request carries on here: an open
# question is answered and its step goes on, a running step is retried on local's worker.
# `copy:local back` points local at its own Temporal again.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
. "$here/lib.sh"
ROOT="$(cd "$here/../.." && pwd)"

LOCAL_DIR="$COPY_PRODUCT_DIR/_local"
COPY_COMPOSE="docker-compose.copy-local.yml"
MIRRORS="$LOCAL_DIR/mirrors"
OVERRIDE="$ROOT/docker-compose.override.yml"
BEGIN_MARK='# >>> copy:local repos (scripts/prod-copy/to-local.sh) — managed, do not edit'
END_MARK='# <<< copy:local repos'

dcl() { ( cd "$ROOT" && docker compose -p rogo-core-local "$@" ); }
psql_local() { docker exec -i rogo-core-local-postgres-1 psql -v ON_ERROR_STOP=1 -U rogo "$@"; }
env_key() { sed -n "s/^$1=//p" "$ROOT/.env" | tail -1; }

[ "$(env_key COMPOSE_PROJECT_NAME)" = rogo-core-local ] || copy_die "REFUSED $ROOT/.env is not local's (COMPOSE_PROJECT_NAME=rogo-core-local)"
LOCAL_SOURCE_ROOT="$(env_key ROGO_SOURCE_ROOT)"; LOCAL_SOURCE_ROOT="${LOCAL_SOURCE_ROOT%/}"
LOCAL_DATA_DIR="$(env_key ROGO_DATA_DIR)"; LOCAL_DATA_DIR="${LOCAL_DATA_DIR%/}"
[ -n "$LOCAL_SOURCE_ROOT" ] && [ -n "$LOCAL_DATA_DIR" ] || copy_die "local's .env names no ROGO_SOURCE_ROOT / ROGO_DATA_DIR"

# The override's binds for the copied repos: one managed block under api's and worker's volumes,
# after the rig's `_repos` line. Never a whole `shyfox/rogo-core/_repos` (it holds rogo-admin-prod).
write_binds() {
  python3 -I - "$OVERRIDE" "$BEGIN_MARK" "$END_MARK" "$@" <<'PY'
import sys
path, begin, end, *binds = sys.argv[1:]
lines = open(path).read().split('\n')
out, skip = [], False
for l in lines:
    if l.strip() == begin: skip = True; continue
    if skip:
        if l.strip() == end: skip = False
        continue
    out.append(l)
anchor = '- ${ROGO_SOURCE_ROOT}/shyfox/rogo-core/_repos:${ROGO_SOURCE_ROOT}/shyfox/rogo-core/_repos'
res, n = [], 0
for l in out:
    res.append(l)
    if l.strip() == anchor and binds:
        ind = l[: len(l) - len(l.lstrip())]
        res.append(ind + begin)
        res += [ind + '- ' + b + ':' + b for b in binds]
        res.append(ind + end)
        n += 1
if binds and n != 2:
    sys.exit(f'copy: expected the rig _repos line under api and worker in {path}, found {n}')
open(path, 'w').write('\n'.join(res))
PY
}

stop_app() { dcl stop api worker web >/dev/null 2>&1 || true; }
start_app() { dcl up -d --wait --wait-timeout 600 api worker web; }

replace_db() {
  local dump="$1"
  psql_local -d postgres -qAtc "select pg_terminate_backend(pid) from pg_stat_activity where datname = 'rogo' and pid <> pg_backend_pid()" >/dev/null
  psql_local -d postgres -qc 'drop database if exists rogo' -c 'create database rogo owner rogo'
  docker exec -i rogo-core-local-postgres-1 pg_restore -U rogo -d rogo --no-owner --no-privileges --exit-on-error < "$dump"
  [ "$(psql_local -d rogo -Atc "select to_regclass('organization.repositories') is not null")" = t ] ||
    copy_die "$(basename "$dump") holds no Rogo schema"
}

# A copied CR whose workflow did not come over (the source had none, e.g. a draft never started)
# still needs one for redo and restart (copy.sh's 4.3): a closed placeholder in the copy's Temporal.
placeholders() {
  local id gen memo
  while IFS='|' read -r id gen <&3; do
    [ -n "$id" ] || continue
    memo=""; [ "$gen" -gt 0 ] && memo="--memo rogoGeneration=$gen"
    dcl run --rm --no-deps -T temporal-bootstrap "
      temporal workflow describe --address temporal-copy:7233 -n default -w cr-$id >/dev/null 2>&1 && exit 0
      temporal workflow start --address temporal-copy:7233 -n default -w cr-$id \
        --type copiedFromSource -t rogo-copy-placeholder $memo >/dev/null &&
      temporal workflow terminate --address temporal-copy:7233 -n default -w cr-$id \
        --reason 'copied from $SRC_INSTANCE' >/dev/null" </dev/null >/dev/null 2>&1 || true
  done 3< <(psql_local -d rogo -Atc 'select cr_id, generation from change_requests.cr where doc ? '\''progress'\''')
}

# ── The source's Temporal ─────────────────────────────────────────────────────
compose_file_has() { case ":$(env_key COMPOSE_FILE):" in *":$COPY_COMPOSE:"*) return 0 ;; *) return 1 ;; esac; }

# COMPOSE_FILE in .env with the copy's file added or taken out.
set_compose_file() {
  local want="$1" cur next
  cur="$(env_key COMPOSE_FILE)"
  [ -n "$cur" ] || copy_die "local's .env names no COMPOSE_FILE"
  next="$(printf '%s' "$cur" | tr ':' '\n' | grep -vx "$COPY_COMPOSE" | paste -sd: -)"
  [ "$want" = on ] && next="$next:$COPY_COMPOSE"
  sed -i '' "s|^COMPOSE_FILE=.*|COMPOSE_FILE=$next|" "$ROOT/.env"
}

write_copy_compose() {
  local image="$1" shards="$2"
  cat > "$ROOT/$COPY_COMPOSE" <<YAML
# Written by scripts/prod-copy/to-local.sh (copy:local $SRC_INSTANCE) — removed by \`copy:local back\`.
# The source's Temporal, restored whole, served beside local's own; local's api and worker use it
# while the copy is in place (_plans/copy-local-runs-carry-on.md). Develop keeps local's Temporal.
services:
  temporal-copy:
    image: $image
    restart: unless-stopped
    environment:
      DB: postgres12
      DB_PORT: 5432
      POSTGRES_USER: rogo
      POSTGRES_PWD: rogo
      POSTGRES_SEEDS: postgres
      DBNAME: temporal_copy
      VISIBILITY_DBNAME: temporal_copy_visibility
      NUM_HISTORY_SHARDS: "$shards"
      BIND_ON_IP: 0.0.0.0
      DYNAMIC_CONFIG_FILE_PATH: config/dynamicconfig/docker.yaml
    depends_on:
      postgres: { condition: service_healthy }
    volumes:
      - ./docker/temporal/dynamicconfig.yaml:/etc/temporal/config/dynamicconfig/docker.yaml:ro
    networks: [rogo]
  api:
    environment:
      TEMPORAL_ADDRESS: temporal-copy:7233
  worker:
    environment:
      TEMPORAL_ADDRESS: temporal-copy:7233
YAML
}

# The copy's Temporal down and its databases gone (a later copy or `back`).
drop_temporal_copy() {
  if compose_file_has && [ -f "$ROOT/$COPY_COMPOSE" ]; then dcl rm -sf temporal-copy >/dev/null 2>&1 || true; fi
  local db
  for db in temporal_copy temporal_copy_visibility; do
    psql_local -d postgres -qAtc "select pg_terminate_backend(pid) from pg_stat_activity where datname = '$db'" >/dev/null
    psql_local -d postgres -qc "drop database if exists $db"
  done
}

# Dumps the source's two Temporal databases and restores them here as the copy's, then starts the
# copy's Temporal. Refuses — naming both — when its Temporal or the task queue local's worker polls
# would not match.
copy_temporal() {
  local ts="$1" project image shards db dump
  project="${SRC_PG%-postgres-1}"
  image="$(copy_remote "docker inspect $project-temporal-1 --format '{{.Config.Image}}'")" ||
    copy_die "no Temporal ($project-temporal-1) on $SRC_BOX"
  for db in temporal temporal_visibility; do
    [ "$(copy_remote "docker exec $SRC_PG psql -U rogo -Atc \"select 1 from pg_database where datname = '$db'\"")" = 1 ] ||
      copy_die "$SRC_BOX's Postgres has no '$db' database — cannot copy its runs"
  done
  shards="$(copy_remote "docker exec $SRC_PG psql -U rogo -d temporal -Atc 'select count(*) from shards'")"
  [ "${shards:-0}" -gt 0 ] || copy_die "cannot read $SRC_BOX's Temporal shard count"
  copy_say "temporal: $image, $shards history shards"

  drop_temporal_copy
  for db in temporal temporal_visibility; do
    dump="$LOCAL_DIR/dumps/$SRC_INSTANCE-$db-$ts.dump"
    copy_remote "docker exec $SRC_PG pg_dump -U rogo -Fc -d $db" > "$dump.part" && mv "$dump.part" "$dump"
    psql_local -d postgres -qc "create database ${db/temporal/temporal_copy} owner rogo"
    docker exec -i rogo-core-local-postgres-1 pg_restore -U rogo -d "${db/temporal/temporal_copy}" --no-owner --no-privileges --exit-on-error < "$dump"
    # Temporal checks its schema under the database's own name: the source's rows say `$db`.
    psql_local -d "${db/temporal/temporal_copy}" -qc "update schema_version set db_name = '${db/temporal/temporal_copy}'"
  done
  # The source's hosts are not here: its membership rows would make the copy wait for them
  # ("Not enough hosts to serve the request").
  psql_local -d temporal_copy -qc 'delete from cluster_membership'

  write_copy_compose "$image" "$shards"
  compose_file_has || set_compose_file on
  dcl up -d temporal-copy
  dcl run --rm --no-deps -T temporal-bootstrap \
    "for i in \$(seq 120); do temporal operator cluster health --address temporal-copy:7233 >/dev/null 2>&1 && exit 0; sleep 1; done; exit 1" </dev/null >/dev/null ||
    copy_die "the copy's Temporal did not come up (docker logs rogo-core-local-temporal-copy-1)"

  # Local's worker polls rogo-v<WORKFLOW_VERSION> of the working tree; a copied run on another queue
  # would wait for a worker that never comes.
  local want queues
  want="rogo-v$(sed -n 's/^export const WORKFLOW_VERSION = \([0-9]*\);/\1/p' "$ROOT/apps/api/src/change-requests/infrastructure/temporal/workflows/version.ts")"
  queues="$(dcl run --rm --no-deps -T temporal-bootstrap \
    "temporal workflow list --address temporal-copy:7233 -n default --query \"ExecutionStatus='Running'\" -o json" </dev/null 2>/dev/null |
    python3 -I -c 'import json,sys; print(" ".join(sorted({w.get("taskQueue","?") for w in json.load(sys.stdin)})))' 2>/dev/null || true)"
  for q in $queues; do
    [ "$q" = "$want" ] || copy_say "WARNING running copied workflows on $q; local's worker polls $want — they will not move until the versions match"
  done
  copy_say "temporal: the source's runs restored ($(wc -w <<<"$queues" | tr -d ' ') task queue(s) running: ${queues:-none})"
}

cmd_copy() {
  local inst="" ts backup aside dump src_root src_data clone binds=() n=0 env_line
  while [ $# -gt 0 ]; do
    # --fresh is accepted and changes nothing: every copy:local dump is fresh now.
    case "$1" in --fresh) ;; -*) copy_die "unknown flag $1" ;; *) inst="$1" ;; esac
    shift
  done
  [ -n "$inst" ] || copy_die "usage: copy:local <instance> | copy:local back <backup.dump>"
  copy_resolve "$inst"
  ts="$(date +%Y%m%dT%H%M%S)"
  backup="$LOCAL_DIR/backups/pre-$inst-copy-$ts.dump"
  aside="$LOCAL_DIR/backups/pre-$inst-copy-$ts.repos"
  mkdir -p "$LOCAL_DIR/backups" "$LOCAL_DIR/dumps" "$MIRRORS"

  # The source's paths, read from its running api (one docker inspect).
  env_line="$(copy_remote "docker inspect $SRC_API --format '{{range .Config.Env}}{{println .}}{{end}}'")"
  src_root="$(sed -n 's/^SOURCE_ROOT=//p' <<<"$env_line")"; src_root="${src_root%/}"
  src_data="$(sed -n 's/^DATA_DIR=//p' <<<"$env_line")"; src_data="${src_data%/}"
  [ -n "$src_root" ] && [ -n "$src_data" ] || copy_die "cannot read SOURCE_ROOT / DATA_DIR of $SRC_API on $SRC_BOX"

  # The dump: always pg_dump streamed from the box, never the hourly backup — the runs are dumped
  # right after it, and data an hour older than its runs would not match them.
  dump="$LOCAL_DIR/dumps/$inst-$ts.dump"
  copy_say "dump: pg_dump on $SRC_BOX ($SRC_PG)"
  copy_remote "docker exec $SRC_PG pg_dump -U rogo -Fc -d rogo" > "$dump.part" && mv "$dump.part" "$dump"
  copy_say "dump: $dump"

  # Local's own data first: the way back.
  docker exec rogo-core-local-postgres-1 pg_dump -U rogo -Fc -d rogo > "$backup"
  [ "$(docker exec -i rogo-core-local-postgres-1 pg_restore -l < "$backup" | grep -c 'TABLE DATA')" -gt 0 ] ||
    copy_die "local's backup $backup is empty — nothing was changed"
  cp "$OVERRIDE" "$backup.override.yml"
  copy_say "local backed up: $backup"

  stop_app
  replace_db "$dump"
  psql_local -d rogo -q -v keep_runs=1 -v src_root="$src_root" -v src_data="$src_data" \
    -v copy_root="$LOCAL_SOURCE_ROOT" -v copy_data="$LOCAL_DATA_DIR" < "$here/rewrite.sql"
  # Local runs agents: the rewrite's Null rows (made for the inert `copy:from`) are dropped, so the
  # seed at the api's boot fills every global gap from local's own policy (ROGO_DEFAULT_HARNESS) and
  # every repository falls through to it. Change-request rows are the copied runs' own; kept.
  psql_local -d rogo -qc "delete from agent_execution.activity_agents
    where agent_id = '00000000-0000-4000-8000-000000000010' and scope_level <> 'change_request'"
  copy_transcripts "$src_data" "$src_root" "$LOCAL_DATA_DIR" "$LOCAL_SOURCE_ROOT"

  while IFS= read -r clone <&3; do
    [ -n "$clone" ] || continue
    case "$clone" in /* | *..*) copy_die "REFUSED clone_path '$clone' is not relative" ;; esac
    copy_remote "test -d '$src_root/$clone.git'" || { copy_say "repo $clone: none on $SRC_BOX — skipped"; continue; }
    local bare="$LOCAL_SOURCE_ROOT/$clone.git" wts="$LOCAL_SOURCE_ROOT/$clone-worktrees" mirror="$MIRRORS/$clone.git" p w
    # An earlier copy:local's own copy (its origin is one of our mirrors) is replaced; anything else
    # at these paths is moved aside into the backup folder, never deleted. A worktrees folder whose
    # bare is not ours (or is missing — a run stopped between the two) counts as not ours.
    local ours=0
    case "$(git -C "$bare" config --get remote.origin.url 2>/dev/null || true)" in "file://$MIRRORS/"*) ours=1 ;; esac
    for p in "$bare" "$wts"; do
      [ -e "$p" ] || continue
      if [ "$ours" = 1 ]; then rm -rf "$p"
      else mkdir -p "$aside/$(dirname "$clone")"; mv "$p" "$aside/$(dirname "$clone")/"; copy_say "moved aside: $p"; fi
    done
    mkdir -p "$(dirname "$bare")"
    copy_pull "$src_root/$clone.git/" "$bare/"
    if copy_remote "test -d '$src_root/$clone-worktrees'"; then
      copy_pull "$src_root/$clone-worktrees/" "$wts/"
      for w in "$wts"/*/; do [ -e "$w/.git" ] && git -C "$bare" worktree repair "${w%/}" >/dev/null 2>&1 || true; done
    fi
    rm -rf "$mirror"; mkdir -p "$(dirname "$mirror")"
    git clone -q --mirror "$bare" "$mirror"
    git -C "$bare" remote set-url origin "file://$mirror" 2>/dev/null || git -C "$bare" remote add origin "file://$mirror"
    git -C "$bare" remote set-url --push origin "file://$mirror"
    psql_local -d rogo -qc "update organization.repositories set repo_url = 'file://$mirror' where clone_path = '$clone'"
    binds+=("\${ROGO_SOURCE_ROOT}/$clone.git")
    # Always bound, made here when the source had none: only the bare is bound otherwise, and the
    # api (uid 1000) cannot make a sibling folder in the root-owned parent the bind leaves it.
    mkdir -p "$wts"
    binds+=("\${ROGO_SOURCE_ROOT}/$clone-worktrees")
    n=$((n + 1))
    copy_say "repo $clone: copied, origin -> file://$mirror"
  done 3< <(psql_local -d rogo -Atc 'select clone_path from organization.repositories order by clone_path')
  binds+=("$MIRRORS")
  # The rogo-demo line from the first, by-hand copy (2026-11-03) is the block's job now.
  sed -i '' '/prod-mac04.s data restored into local (2026-11-03)/d; \#- ${ROGO_SOURCE_ROOT}/shyfox/rogo-demo/_repos:${ROGO_SOURCE_ROOT}/shyfox/rogo-demo/_repos#d' "$OVERRIDE"
  write_binds "${binds[@]}"

  copy_temporal "$ts"
  placeholders
  start_app
  copy_say "local now holds $inst ($n repositories). Back: pnpm copy:local back $backup"
  [ ! -d "$aside" ] || copy_say "what was at those paths before: $aside"
}

cmd_back() {
  local backup="${1:-}"
  [ -f "$backup" ] || copy_die "usage: copy:local back <backup.dump> (in $LOCAL_DIR/backups/)"
  stop_app
  drop_temporal_copy
  if compose_file_has; then set_compose_file off; fi
  rm -f "$ROOT/$COPY_COMPOSE"
  replace_db "$backup"
  if [ -f "$backup.override.yml" ]; then cp "$backup.override.yml" "$OVERRIDE"; else write_binds; fi
  start_app
  copy_say "local's own data back from $backup. Copied repos, mirrors and Claude transcripts are left in place."
}

case "${1:-}" in
  back) shift; cmd_back "$@" ;;
  *) cmd_copy "$@" ;;
esac
