#!/usr/bin/env bash
# Tests for the copy of prod (_plans/prod-copy-to-local.md 5.2): the real scripts, copied into a
# temp checkout, with ssh, docker, rsync, git and tailscale stubbed on PATH to record each call —
# never a Docker daemon, never a source box, never the network.
#
#   scripts/prod-copy/copy.test.sh
#
# Cases:
#   1. the guard refuses every project but rogo-core-copy and every folder but the copy's `_copy/`;
#   2. source resolution: `prod` restores the drive's newest backup with no pg_dump, `--fresh`
#      pg_dumps over ssh, `prod-mac04` reads ROGO_PROJECT with one grep and always pg_dumps, an
#      unknown instance refuses;
#   3. nothing writes on a source box: every ssh command is on a read-only allowlist, every rsync
#      pulls from the box (copy:from, copy:down, baseline record/compare);
#   4. every inert key is empty in the real `docker compose config` of the copy (the docker CLI,
#      no daemon), and `--route` opens only the route it names;
#   5. rewrite.sql leaves no source path and no provider URL (scan.sql reports before it, prints
#      nothing after), on PGlite — Postgres in WASM, no Docker; after-boot.sql removes the rig repo;
#   6. api starts only after every remote and repo_url has moved to the mirror (3.3);
#   7. after-boot.sql runs after every `up` (from, from --empty, up, drive), then each copied
#      change request gets a closed placeholder workflow (4.3);
#   8. Claude Code's transcripts come over under the slug of their rewritten cwd, paths inside
#      rewritten, the copy's own sessions kept (transcripts.mjs).
# Part of the post-deploy `tests` suite (`scripts/test-deploy.sh --post-deploy`). Exit 0 when every case passes.

set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
src=$(cd "$here/../.." && pwd)
T=$(mktemp -d "${TMPDIR:-/tmp}/rogo-copy-test.XXXXXX")
trap 'rm -rf "$T"' EXIT
fails=0
pass() { printf 'ok   %s\n' "$1"; }
fail() { printf 'FAIL %s\n' "$1"; [ -z "${2:-}" ] || printf '%s\n' "$2" | sed 's/^/     /'; fails=$((fails + 1)); }
check() { local name=$1; shift; if "$@"; then pass "$name"; else fail "$name" "${detail:-}"; fi; detail=; }
detail=

# The docker CLI for case 4, found before the stubs shadow it.
REAL_DOCKER=$(command -v docker || true)

# ── the fake checkout, box and drive ────────────────────────────────────────

repo="$T/repo"; box="$T/box"; storage="$T/storage"; bin="$T/bin"
mkdir -p "$repo/scripts/prod-copy" "$bin" \
  "$box/shyfox/rogo-core/_prod" "$box/shyfox/rogo-core/_prod-mac04" "$box/shyfox/rogo-core/_prod-nobox" \
  "$box/shyfox/rogo-core/_repos/rogo-mvp" "$box/shyfox/rogo-mvp-test/_repos/rogo-mvp-test" \
  "$storage/rogo/shyfox/rogo-core/_prod/backups" "$storage/rogo/shyfox/rogo-core/_prod-mac04/backups"
cp "$here"/{lib.sh,copy.sh,down.sh,baseline.sh,rewrite.sql,after-boot.sql,scan.sql,transcripts.mjs} "$repo/scripts/prod-copy/"
slug_ts=apps/api/src/agent-execution/infrastructure/agents/harnesses/claude-code/claude-project-slug.ts
mkdir -p "$repo/$(dirname "$slug_ts")" && cp "$src/$slug_ts" "$repo/$slug_ts"
cp "$src/docker-compose.yml" "$src/docker-compose.copy.yml" "$repo/"
echo mac03 > "$box/shyfox/rogo-core/_prod/box"
echo mac04 > "$box/shyfox/rogo-core/_prod-mac04/box"
COPY_DIR="$box/shyfox/rogo-core/_copy"
B="$storage/rogo/shyfox/rogo-core/_prod/backups"
echo 'DUMP rogo-20261103T090000' > "$B/rogo-20261103T090000.dump"
echo 'DUMP rogo-20261103T100000' > "$B/rogo-20261103T100000.dump"
echo 'DUMP pre-deploy-abc' > "$B/pre-deploy-abc.dump"
touch -t 202611030900 "$B/rogo-20261103T090000.dump"
touch -t 202611031000 "$B/rogo-20261103T100000.dump"
touch -t 202611031100 "$B/pre-deploy-abc.dump"
echo 'DUMP mac04-empty' > "$storage/rogo/shyfox/rogo-core/_prod-mac04/backups/rogo-20261103T100000.dump"

# The developer's .env: every key copy.sh strips and every key the overlay sets, holding a value
# that must never reach the copy.
strip_keys=$(sed -n '/^COPY_STRIP_KEYS=(/,/^)/p' "$here/copy.sh" | sed '1d;$d' | tr -s ' \n' '\n\n' |
  tr -d "'" | grep -v '^$')
overlay_keys=$(sed -n '/^x-copy-env:/,/^services:/p' "$src/docker-compose.copy.yml" |
  sed -n 's/^  \([A-Z][A-Z0-9_]*\): .*/\1/p')
# Fixed, so a key dropped from copy.sh's list is caught, not followed: 1.4's credentials, routes
# and harness switches, and every provider key .env.example names.
required_inert="GITHUB_APP_ID GITHUB_APP_INSTALLATION_ID GITHUB_APP_PRIVATE_KEY CLAUDE_CODE_OAUTH_TOKEN
  ANTHROPIC_API_KEY OPENROUTER_API_KEY VOYAGE_API_KEY OPENAI_API_KEY CODEX_HOME ROGO_OPS_HOOK_SECRET
  ROGO_API_TOKEN ROGO_DEFAULT_HARNESS ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS ROGO_DEV_GRANTS_FILE AUDIT_INGEST_URL
  ADMIN_INGEST_TOKEN BOT_HOOKS_SECRET_KEY CONNECTOR_SECRET_KEY ROGO_PROVIDER_FAKE_URL
  $(grep -o -E 'ROGO_PROVIDER_[A-Z0-9_]+' "$src/.env.example" | sort -u | tr '\n' ' ')"
{
  for k in $strip_keys $overlay_keys $required_inert; do
    case "$k" in *'['*) k=ROGO_PROVIDER_FAKE_URL ;; esac
    echo "$k=SECRET-$k"
  done
  echo 'LOG_LEVEL=info'
} | sort -u > "$repo/.env"

# ── stubs: one log, every call one line, arguments joined by the unit separator ──

cat > "$bin/docker" <<'STUB'
#!/usr/bin/env bash
line=$(IFS=$'\037'; printf '%s' "$*")
# A multi-line argument (a `sh -c` script) stays one log line.
line=${line//$'\n'/ }
psql=0; restore=0; cmd=0; q=""
for a in "$@"; do
  case "$a" in
    psql) psql=1 ;;
    pg_restore) restore=1 ;;
    -c | -qc | -Atc) cmd=1 ;;
  esac
done
if [ "$psql" = 1 ] && [ "$cmd" = 0 ]; then
  body=$(cat)
  case "$body" in
    *'Run after every `up`'*) line="$line"$'\037'STDIN=after-boot ;;
    *'Run once on a copy'*) line="$line"$'\037'STDIN=rewrite ;;
    *) line="$line"$'\037'STDIN=sql ;;
  esac
elif [ "$restore" = 1 ]; then
  line="$line"$'\037'"STDIN=$(head -1)"
elif [[ "$line" == *$'\037'run$'\037'*temporal-bootstrap* ]]; then
  # As `docker compose run` does: it reads stdin, so a caller in a read loop must not hand it one.
  cat >/dev/null
fi
printf 'docker\037%s\n' "$line" >> "$CALL_LOG"
case "$line" in
  *to_regclass*) echo t ;;
  *'select clone_path'*) printf '%s\n' $FAKE_CLONES ;;
  *'select cr_id, generation'*) printf '%s\n' ${FAKE_CR_STATES:-} ;;
  *temporal-bootstrap*'workflow start'*) echo made ;;
  *'compose'$'\037''ls'*) echo '[]' ;;
  *'count(*) from agent_execution.'*) echo 1 ;;
  *'count(*)'*) echo 0 ;;
esac
exit 0
STUB
cat > "$bin/ssh" <<'STUB'
#!/usr/bin/env bash
(IFS=$'\037'; printf 'ssh\037%s\n' "$*") >> "$CALL_LOG"
# As real ssh does: without -n it reads stdin, so a caller in a `while read` loop loses its input.
[ "${1:-}" = -n ] || cat >/dev/null
remote="${*: -1}"
case "$remote" in
  *"grep '^ROGO_PROJECT='"*) echo "ROGO_PROJECT=${FAKE_PROJECT:-rogo-core-prod-mac04}" ;;
  *'.State.Running'*) echo true ;;
  *'docker inspect'*'.Config.Env'*) printf 'NODE_ENV=production\nSOURCE_ROOT=/Users/x/_source\nDATA_DIR=/Users/x/_source/shyfox/rogo-core/_prod/data\n' ;;
  *pg_dump*) echo 'DUMP fresh' ;;
  *pg_stat_database*) echo 42 ;;
  *"ls '"*backups"'") echo rogo-20261103T100000.dump ;;
esac
exit 0
STUB
cat > "$bin/rsync" <<'STUB'
#!/usr/bin/env bash
(IFS=$'\037'; printf 'rsync\037%s\n' "$*") >> "$CALL_LOG"
dst="${*: -1}"; mkdir -p "$dst"
case "${*: -2:1}" in
  *-worktrees/) mkdir -p "$dst/cr-2"; echo 'gitdir: /Users/x/elsewhere' > "$dst/cr-2/.git" ;;
  # One prod session, as Claude Code writes it: the project folder is the slug of its cwd.
  */harness/claude_code/projects/)
    p="$dst/-Users-x--source-shyfox-rogo-demo--repos-rogo-demo-worktrees-cr-2"; mkdir -p "$p/s1/subagents"
    printf '%s\n' '{"type":"summary"}' '{"cwd":"/Users/x/_source/shyfox/rogo-demo/_repos/rogo-demo-worktrees/cr-2","note":"/Users/x/_source/shyfox/rogo-core/_prod/data/sessions/ar1"}' > "$p/s1.jsonl"
    echo '{"cwd":"/Users/x/_source/shyfox/rogo-demo/_repos/rogo-demo-worktrees/cr-2"}' > "$p/s1/subagents/a.jsonl" ;;
esac
exit 0
STUB
for c in git tailscale; do
  printf '#!/usr/bin/env bash\n(IFS=$'"'"'\\037'"'"'; printf '"'"'%s\\037%%s\\n'"'"' "$*") >> "$CALL_LOG"\nexit 0\n' "$c" > "$bin/$c"
done
chmod +x "$bin"/*

# run <script> <args...>: the copied script, the stubs first on PATH, a fresh call log.
run() {
  local script=$1; shift
  : > "$T/calls.log"
  out=$(env -u ROGO_COPY_HOST PATH="$bin:$PATH" CALL_LOG="$T/calls.log" \
    ROGO_COPY_BOX_SOURCE_ROOT="$box" ROGO_COPY_STORAGE_ROOT="$storage" ROGO_COPY_HOST=copy.test.ts.net \
    FAKE_CLONES="${FAKE_CLONES:-shyfox/rogo-core/_repos/rogo-mvp shyfox/rogo-admin/_repos/rogo-admin}" \
    DOCKER_HOST=unix:///nonexistent/docker.sock \
    "$repo/scripts/prod-copy/$script" "$@" </dev/null 2>&1)
  rc=$?
  calls=$(cat "$T/calls.log")
  cp "$T/calls.log" "$T/calls.$((++runs)).log"
}
runs=0
has() { printf '%s\n' "$1" | grep -qF -- "$2"; }
# The ssh lines' remote commands (the last argument), one per line.
remotes() { printf '%s\n' "$calls" | awk -F'\037' '$1 == "ssh" {print $NF}'; }

# ── 1. the guard ────────────────────────────────────────────────────────────

guard() {
  ( export ROGO_COPY_BOX_SOURCE_ROOT="$box"
    . "$repo/scripts/prod-copy/lib.sh"
    "$@" ) >"$T/guard.out" 2>&1
}
for p in rogo rogo-local rogo-develop rogo-e2e-1 rogo-core-prod-mac04 random ''; do
  guard copy_guard_project "$p"; g=$?
  detail="rc=$g $(cat "$T/guard.out")"
  check "the guard refuses project '$p'" eval '[ "$g" -ne 0 ] && grep -q REFUSED "$T/guard.out"'
done
guard copy_guard_project rogo-core-copy; g=$?
check 'the guard accepts project rogo-core-copy' [ "$g" -eq 0 ]
for d in "$box/shyfox/rogo-core/_prod" "$box/shyfox/rogo-core" "$T/elsewhere/_copy" "$COPY_DIR/data" "$box/shyfox/rogo-core/_copy2" /; do
  guard copy_guard_dir "$d"; g=$?
  detail="rc=$g $(cat "$T/guard.out")"
  check "the guard refuses folder '${d#"$T"/}'" eval '[ "$g" -ne 0 ] && grep -q REFUSED "$T/guard.out"'
done
guard copy_guard_dir "$COPY_DIR"; g=$?
guard copy_guard_dir "$COPY_DIR/"; g2=$?
check "the guard accepts the copy's _copy/ folder" eval '[ "$g" -eq 0 ] && [ "$g2" -eq 0 ]'
guard copy_guard; g=$?
check 'copy_guard passes for the copy itself' [ "$g" -eq 0 ]

# ── 2. source resolution, 6 and 7 for `from` ────────────────────────────────

# order_ok: api's `up` comes after the last remote move and repo_url update, and after-boot.sql
# runs after every `up -d --wait` of api.
up_after_mirror() {
  local up last
  up=$(printf '%s\n' "$calls" | grep -n -E '^docker.*'$'\037''up'$'\037''.*'$'\037''api('$'\037''|$)' | head -1 | cut -d: -f1)
  last=$(printf '%s\n' "$calls" | grep -n -E "^git.*remote"$'\037'"set-url|update organization.repositories set repo_url" | tail -1 | cut -d: -f1)
  detail="up api at line ${up:-none}, last remote move at line ${last:-none}"$'\n'"$(tr '\037' ' ' <<<"$calls")"
  [ -n "$up" ] && [ -n "$last" ] && [ "$up" -gt "$last" ]
}
after_boot_follows_up() {
  local ups n=0 i next
  ups=$(printf '%s\n' "$calls" | grep -n -E '^docker.*'$'\037''up'$'\037''-d'$'\037''--wait'$'\037' | grep $'\037''api' | cut -d: -f1)
  detail="$(tr '\037' ' ' <<<"$calls")"
  [ -n "$ups" ] || return 1
  for i in $ups; do
    next=$(printf '%s\n' "$calls" | sed -n "$((i + 1)),\$p" | grep '^docker' | head -1)
    has "$next" STDIN=after-boot || return 1
    n=$((n + 1))
  done
  [ "$n" -ge 1 ]
}

# The copy's own session from an earlier run, which the transcripts' merge must keep.
mkdir -p "$COPY_DIR/data/harness/claude_code/projects/-own" && touch "$COPY_DIR/data/harness/claude_code/projects/-own/own.jsonl"
run copy.sh from prod
restored=$(printf '%s\n' "$calls" | grep $'\037''pg_restore'$'\037' | awk -F'\037' '{print $NF}')
detail="rc=$rc restored=$restored"$'\n'"$out"$'\n'"$(remotes)"
check 'prod: box mac03, project rogo-core-prod' eval '[ "$rc" -eq 0 ] && has "$out" "source: prod on mac03, project rogo-core-prod"'
detail="restored=$restored"$'\n'"$(remotes)"
check 'prod: the newest rogo-*.dump on the drive is restored, with no pg_dump over ssh' \
  eval '[ "$restored" = "STDIN=DUMP rogo-20261103T100000" ] && ! remotes | grep -q pg_dump'
detail="$(printf '%s\n' "$calls" | awk -F'\037' '$1 == "ssh" {print $2, $3, $4}' | sort -u)"
check 'prod: every ssh goes to mac03, non-interactively, never reading stdin' \
  eval '[ "$(printf "%s\n" "$calls" | awk -F"\037" "\$1 == \"ssh\" {print \$2 \$3 \$4 \$5}" | sort -u)" = "-n-oBatchMode=yesmac03" ]'
check 'prod: the dump is restored into the copy'"'"'s project only' \
  eval '! printf "%s\n" "$calls" | grep "^docker" | grep -v -q -- "-p"$'"'"'\037'"'"'"rogo-core-copy"'
check 'prod: rewrite.sql runs once, before api starts' \
  eval '[ "$(printf "%s\n" "$calls" | grep -c STDIN=rewrite)" = 1 ]'
check 'from prod: api starts only after every remote and repo_url moved to the mirror (3.3)' up_after_mirror
check 'from prod: after-boot.sql runs after the up' after_boot_follows_up
mirror_ok=$(printf '%s\n' "$calls" | grep -c -E "remote"$'\037'"set-url("$'\037'"--push)?"$'\037'"origin"$'\037'"file://$COPY_DIR/source/_mirrors/")
detail="$(tr '\037' ' ' <<<"$calls" | grep 'remote set-url')"
check 'from prod: origin (fetch and push) of each repo names its file:// mirror' [ "$mirror_ok" -eq 4 ]

# ── 8. Claude Code's transcripts ────────────────────────────────────────────
tp="$COPY_DIR/data/harness/claude_code/projects"
tslug=$(printf '%s' "$COPY_DIR/source/shyfox/rogo-demo/_repos/rogo-demo-worktrees/cr-2" | sed 's/[^a-zA-Z0-9]/-/g')
detail="rc=$rc"$'\n'"$out"$'\n'"$(cd "$tp" 2>/dev/null && find . -type f)"
check 'from prod: a prod session lands under the slug of its rewritten cwd, staging gone' \
  eval '[ -f "$tp/$tslug/s1.jsonl" ] && [ -f "$tp/$tslug/s1/subagents/a.jsonl" ] && [ ! -e "$tp/-Users-x--source-shyfox-rogo-demo--repos-rogo-demo-worktrees-cr-2" ] && ! ls -a "$COPY_DIR/data/harness/claude_code" | grep -q "^\.projects-from"'
detail="$(cat "$tp/$tslug/s1.jsonl" 2>/dev/null)"
check 'from prod: no source path is left inside the transcript; the copy'"'"'s own session is kept' \
  eval '! grep -rqF /Users/x/ "$tp/$tslug" && grep -qF "\"cwd\":\"$COPY_DIR/source/shyfox/rogo-demo/" "$tp/$tslug/s1.jsonl" && grep -qF "$COPY_DIR/data/sessions/ar1" "$tp/$tslug/s1.jsonl" && [ -f "$tp/-own/own.jsonl" ]'

run copy.sh from prod --fresh
detail="rc=$rc"$'\n'"$(remotes)"
check 'prod --fresh: pg_dump -U rogo -Fc of rogo-core-prod-postgres-1 over ssh to mac03' \
  eval '[ "$rc" -eq 0 ] && printf "%s\n" "$calls" | grep "^ssh" | grep "mac03" | grep -qF "docker exec rogo-core-prod-postgres-1 pg_dump -U rogo -Fc -d rogo"'
restored=$(printf '%s\n' "$calls" | grep $'\037''pg_restore'$'\037' | awk -F'\037' '{print $NF}')
detail="restored=$restored"
check 'prod --fresh: the streamed dump is what is restored' \
  eval '[ "$restored" = "STDIN=DUMP fresh" ] && [ -f "$COPY_DIR/dumps/prod.dump" ] && [ ! -e "$COPY_DIR/dumps/prod.dump.part" ]'

run copy.sh from prod-mac04
greps=$(remotes | grep -c "ROGO_PROJECT" || true)
detail="rc=$rc greps=$greps"$'\n'"$out"$'\n'"$(remotes)"
check 'prod-mac04: ROGO_PROJECT read on mac04 with exactly one grep of its .env' \
  eval '[ "$rc" -eq 0 ] && [ "$greps" = 1 ] && remotes | grep -qxF "grep '"'"'^ROGO_PROJECT='"'"' '"'"'$box/shyfox/rogo-core/_prod-mac04/.env'"'"'" && has "$out" "source: prod-mac04 on mac04, project rogo-core-prod-mac04"'
restored=$(printf '%s\n' "$calls" | grep $'\037''pg_restore'$'\037' | awk -F'\037' '{print $NF}')
detail="restored=$restored"$'\n'"$(remotes)"
check 'prod-mac04: always pg_dump (rogo-core-prod-mac04-postgres-1), never the drive'"'"'s backup' \
  eval '[ "$restored" = "STDIN=DUMP fresh" ] && printf "%s\n" "$calls" | grep "^ssh" | grep mac04 | grep -qF "docker exec rogo-core-prod-mac04-postgres-1 pg_dump -U rogo -Fc -d rogo"'
check 'from prod-mac04: api starts only after 3.3' up_after_mirror
check 'from prod-mac04: after-boot.sql runs after the up' after_boot_follows_up

FAKE_PROJECT=rogo run copy.sh from prod-mac04
detail="rc=$rc"$'\n'"$out"
check 'prod-mac04 naming ROGO_PROJECT=rogo refuses before any docker call' \
  eval '[ "$rc" -ne 0 ] && has "$out" REFUSED && ! printf "%s\n" "$calls" | grep -q "^docker"'

for inst in staging prod-nobox local rogo-core-copy; do
  run copy.sh from "$inst"
  detail="rc=$rc"$'\n'"$out"$'\n'"$(tr '\037' ' ' <<<"$calls")"
  check "unknown instance '$inst' refuses before any ssh or docker call" \
    eval '[ "$rc" -ne 0 ] && has "$out" "REFUSED unknown instance" && [ -z "$calls" ]'
done

# ── 7. after-boot.sql after every other `up` ────────────────────────────────

run copy.sh up
detail="rc=$rc"$'\n'"$out"
check 'copy.sh up: after-boot.sql runs after the up' eval '[ "$rc" -eq 0 ] && after_boot_follows_up'
run copy.sh drive
check 'copy.sh drive: worker started in profile drive, after-boot.sql after the up' \
  eval '[ "$rc" -eq 0 ] && after_boot_follows_up && printf "%s\n" "$calls" | grep $'"'"'\037'"'"'"up"$'"'"'\037'"'"'"-d"$'"'"'\037'"'"'"--wait" | grep -q -- "--profile"$'"'"'\037'"'"'"drive.*worker"'
run copy.sh from prod --drive
check 'from prod --drive: after-boot.sql runs after the up' eval '[ "$rc" -eq 0 ] && after_boot_follows_up'

# ── 4.3: each copied change request gets a closed placeholder workflow after the up ─────────

FAKE_CR_STATES='aaaa|0 bbbb|2' run copy.sh up
starts=$(printf '%s\n' "$calls" | grep $'\037''temporal-bootstrap' | grep 'workflow start' || true)
detail="rc=$rc"$'\n'"$out"$'\n'"$(tr '\037' ' ' <<<"$starts")"
check '4.3: every copied CR gets a placeholder workflow, the read loop not starved by compose run' \
  eval '[ "$rc" -eq 0 ] && [ "$(printf "%s\n" "$starts" | grep -c .)" = 2 ] && has "$out" "2 copied change requests"'
check '4.3: placeholder cr-<id> on a queue no worker polls, terminated at once' \
  eval 'printf "%s\n" "$starts" | grep -q -- "-w cr-aaaa" && printf "%s\n" "$starts" | grep -q -- "-w cr-bbbb" &&
        [ "$(printf "%s\n" "$starts" | grep -c -- "-t rogo-copy-placeholder")" = 2 ] &&
        [ "$(printf "%s\n" "$starts" | grep -c "workflow terminate")" = 2 ]'
check '4.3: the memo carries a generation above 0, and only then' \
  eval 'printf "%s\n" "$starts" | grep -- "cr-bbbb" | grep -q -- "--memo rogoGeneration=2" &&
        ! printf "%s\n" "$starts" | grep -- "cr-aaaa" | grep -q -- "--memo"'
detail="$(tr '\037' ' ' <<<"$calls")"
check '4.3: the placeholders are made after after-boot.sql, in the copy'"'"'s project only' \
  eval 'ab=$(printf "%s\n" "$calls" | grep -n STDIN=after-boot | tail -1 | cut -d: -f1);
        pl=$(printf "%s\n" "$calls" | grep -n "workflow start" | head -1 | cut -d: -f1);
        [ -n "$ab" ] && [ -n "$pl" ] && [ "$pl" -gt "$ab" ] &&
        ! printf "%s\n" "$calls" | grep "workflow start" | grep -v -q -- "-p"$'"'"'\037'"'"'"rogo-core-copy"'

# ── 4.2: a route and an assignment last one run, for the one step named ─────────────────────

AG=00000000-0000-4000-8000-000000000048
run copy.sh drive --route splash=http://splash.test --assign developer=$AG
reset=$(printf '%s\n' "$calls" | grep 'update models.providers set base_url = null' || true)
detail="rc=$rc"$'\n'"$out"$'\n'"$(tr '\037' ' ' <<<"$reset")"
check '4.2: before the up, provider URLs cleared, every step on Null, then the named step on its agent' \
  eval '[ "$rc" -eq 0 ] && [ -n "$reset" ] &&
        printf "%s\n" "$reset" | grep -qF "set agent_id = '"'"'$AG'"'"' where activity_type = '"'"'developer'"'"'" &&
        printf "%s\n" "$reset" | grep -qF "set agent_id = '"'"'00000000-0000-4000-8000-000000000010'"'"'" &&
        r=$(printf "%s\n" "$calls" | grep -n "update models.providers" | cut -d: -f1) &&
        u=$(printf "%s\n" "$calls" | grep -n "up"$'"'"'\037'"'"'"-d"$'"'"'\037'"'"'"--wait" | head -1 | cut -d: -f1) &&
        [ "$r" -lt "$u" ] && grep -qx "COPY_ROUTE_SPLASH_URL=http://splash.test" "$COPY_DIR/copy.env"'
run copy.sh drive
detail="$out"
check '4.2: the next run without them has no route and no assignment' \
  eval '[ "$rc" -eq 0 ] && ! grep -q "^COPY_ROUTE_" "$COPY_DIR/copy.env" &&
        ! printf "%s\n" "$calls" | grep "update agent_execution" | grep -q "where activity_type"'
for bad in 'developer' 'Developer=x' "developer=not-an-id" "=\$AG"; do
  run copy.sh drive --assign "$bad"
  detail="rc=$rc"$'\n'"$out"
  check "4.2: --assign '$bad' refuses before any up" \
    eval '[ "$rc" -ne 0 ] && ! printf "%s\n" "$calls" | grep -q "up"$'"'"'\037'"'"'"-d"'
done

rm -rf "$COPY_DIR"
run copy.sh from --empty
detail="rc=$rc"$'\n'"$out"
check 'from --empty: no ssh, after-boot.sql runs after the up' \
  eval '[ "$rc" -eq 0 ] && after_boot_follows_up && ! printf "%s\n" "$calls" | grep -q "^ssh"'

# ── 3. nothing writes on a source box ───────────────────────────────────────

run baseline.sh record
detail="rc=$rc"$'\n'"$out"
check 'baseline.sh record reads both sources' eval '[ "$rc" -eq 0 ] && [ -f "$box/shyfox/rogo-core/copy-baseline.json" ]'
run baseline.sh compare
detail="rc=$rc"$'\n'"$out"
check 'baseline.sh compare is clean against an unchanged (stubbed) box' eval '[ "$rc" -eq 0 ] && has "$out" "baseline clean"'

all_calls=$(cat "$T"/calls.*.log)
remote_path='PATH=/usr/local/bin:/opt/homebrew/bin:$PATH; '
bad_ssh=$(printf '%s\n' "$all_calls" | awk -F'\037' '$1 == "ssh" {print $NF}' | sort -u | while IFS= read -r r; do
  c=${r#"$remote_path"}
  case "$c" in *'&&'* | *'||'* | *'|'* | *'`'* | *'$('* | *';'*) echo "$r"; continue ;; esac
  c=${c% >/dev/null}
  case "$c" in *'>'* | *'<'*) echo "$r"; continue ;; esac
  printf '%s\n' "$c" | grep -q -E \
    -e "^grep '\^ROGO_PROJECT=' '[^']*'$" \
    -e "^ls '[^']*'$" \
    -e "^test -d '[^']*'$" \
    -e "^docker inspect [A-Za-z0-9_.-]+ --format '[^']*'$" \
    -e '^docker exec [A-Za-z0-9_.-]+ pg_dump -U rogo -Fc -d rogo$' \
    -e '^docker exec [A-Za-z0-9_.-]+ psql -U rogo -d rogo -Atc "select [^"]* from pg_stat_database [^"]*"$' ||
    echo "$r"
done)
n_ssh=$(printf '%s\n' "$all_calls" | grep -c '^ssh' || true)
detail="$bad_ssh"
check "every ssh command ($n_ssh across from, --fresh, prod-mac04, drive, baseline) is a read on the allowlist" \
  eval '[ "$n_ssh" -gt 0 ] && [ -z "$bad_ssh" ]'
bad_rsync=$(printf '%s\n' "$all_calls" | grep '^rsync' | while IFS= read -r l; do
  IFS=$'\037' read -r -a a <<<"$l"
  paths=(); skip=0
  for x in "${a[@]:1}"; do
    if [ "$skip" = 1 ]; then skip=0; continue; fi
    case "$x" in -e) skip=1 ;; -*) ;; *) paths+=("$x") ;; esac
  done
  if [ "${#paths[@]}" -ne 2 ] || ! printf '%s' "${paths[0]}" | grep -q -E '^mac0[34]:/' ||
    printf '%s' "${paths[1]}" | grep -q ':' || { [ "${paths[1]#"$COPY_DIR"/source/}" = "${paths[1]}" ] &&
      [ "${paths[1]#"$COPY_DIR"/data/harness/claude_code/.projects-from-}" = "${paths[1]}" ]; }; then
    tr '\037' ' ' <<<"$l"
  fi
done)
n_rsync=$(printf '%s\n' "$all_calls" | grep -c '^rsync' || true)
detail="$bad_rsync"
check "every rsync ($n_rsync) pulls from the box into _copy/source (or the transcripts' staging), never the other way" \
  eval '[ "$n_rsync" -gt 0 ] && [ -z "$bad_rsync" ]'
check 'no git, docker or tailscale call names a source box' \
  eval '! printf "%s\n" "$all_calls" | grep -v -E "^(ssh|rsync)" | grep -q -E "mac0[34]:"'

# copy:down — the copy's project down with its volumes, its folder gone, the baseline kept.
run down.sh
detail="rc=$rc"$'\n'"$out"$'\n'"$(tr '\037' ' ' <<<"$calls")"
check 'down.sh: rogo-core-copy down -v (profile drive), _copy/ gone, copy-baseline.json kept' \
  eval '[ "$rc" -eq 0 ] && printf "%s\n" "$calls" | grep "^docker" | tr "\037" " " | grep -q -- "-p rogo-core-copy .*--profile drive down -v" && [ ! -e "$COPY_DIR" ] && [ -f "$box/shyfox/rogo-core/copy-baseline.json" ] && ! printf "%s\n" "$calls" | grep -q "^ssh"'

# ── 4. the copy's real `docker compose config` ──────────────────────────────

if [ -z "$REAL_DOCKER" ] || ! "$REAL_DOCKER" compose version >/dev/null 2>&1; then
  fail 'docker compose config of the copy' 'the docker CLI (with compose) is not on PATH: install it; no daemon is needed'
else
  config() {
    local profile=()
    [ "${1:-}" = drive ] && profile=(--profile drive)
    ( cd "$repo" && env DOCKER_HOST=unix:///nonexistent/docker.sock "$REAL_DOCKER" compose -p rogo-core-copy \
        --env-file "$COPY_DIR/copy.env" -f docker-compose.yml -f docker-compose.copy.yml \
        ${profile[@]+"${profile[@]}"} config --format json 2>"$T/config.err" )
  }
  rm -rf "$COPY_DIR"
  run copy.sh from --empty
  cfg=$(config drive); crc=$?
  cfg_default=$(config)
  if [ "$crc" -ne 0 ] || [ -z "$cfg" ]; then
    fail 'docker compose config of the copy renders' "rc=$crc $(cat "$T/config.err")"
  else
    pass 'docker compose config of the copy renders with no daemon'
    # The keys that must be empty or absent: what copy.sh strips (bar the ones the copy sets
    # itself) and every overlay key the overlay blanks.
    own='COMPOSE_PROJECT_NAME COMPOSE_FILE TEMPORAL_TASK_QUEUE DEVELOP_COMPOSE_PROJECT ADMIN_COMPOSE_PROJECT
      ROGO_DATA_DIR ROGO_GIT_DATA ROGO_SOURCE_ROOT ROGO_SOURCE_VOLUME ROGO_ADMIN_DIR ROGO_API_URL ROGO_SSH_HOST
      ROGO_SSH_USER ROGO_PREVIEW_URL_HOST APP_BASE_URL WEB_ORIGIN AUTH_BYPASS DISPATCH_SWEEP_MS BOT_HOOK_DISPATCH_MS
      CR_REAPER_INTERVAL_MS DISPATCH_JUDGE_MAX_PER_DAY BASE_CONFLICT_PROPOSE_MS FUNCTIONAL_AREA_REFRESH_INTERVAL_MS
      ROGO_GRANTS ROGO_ALL_ACCESS_SUBJECTS GITHUB_WEBHOOK_SECRET'
    inert=$(for k in $required_inert $strip_keys $(sed -n '/^x-copy-env:/,/^services:/p' "$src/docker-compose.copy.yml" |
      sed -n 's/^  \([A-Z][A-Z0-9_]*\): "\(\${COPY_ROUTE_[A-Z_]*:-}\)\{0,1\}"$/\1/p'); do
      case " $(echo $own) " in *" $k "*) continue ;; esac
      case "$k" in *'['*) echo ROGO_PROVIDER_FAKE_URL ;; *) echo "$k" ;; esac
    done | sort -u | jq -R . | jq -sc .)
    n_inert=$(jq length <<<"$inert")
    for svc in api worker web; do
      env_json=$(jq -c --arg s "$svc" '.services[$s].environment // {}' <<<"$cfg")
      leaked=$(jq -r 'to_entries[] | select((.value // "") | tostring | test("SECRET")) | .key' <<<"$env_json")
      detail="$leaked"
      check "$svc: no value from the developer's .env reaches it" [ -z "$leaked" ]
      nonempty=$(jq -r --argjson k "$inert" 'to_entries[] | select(.key as $x | $k | index($x)) |
        select((.value // "") != "") | "\(.key)=\(.value)"' <<<"$env_json")
      detail="$nonempty"
      check "$svc: all $n_inert inert keys (credentials, routes, harness) are empty or absent" [ -z "$nonempty" ]
      ws=$(jq -r '.GITHUB_WEBHOOK_SECRET // ""' <<<"$env_json")
      detail="GITHUB_WEBHOOK_SECRET=$ws"
      check "$svc: GITHUB_WEBHOOK_SECRET is empty or the base default" eval '[ -z "$ws" ] || [ "$ws" = dev-webhook-secret ]'
      detail="$(jq -c '{AUTH_BYPASS}' <<<"$env_json")"
      check "$svc: AUTH_BYPASS=true" [ "$(jq -r '.AUTH_BYPASS // ""' <<<"$env_json")" = true ]
    done
    for svc in api worker; do
      env_json=$(jq -c --arg s "$svc" '.services[$s].environment // {}' <<<"$cfg")
      check "$svc: copy access stays local" jq -e '.ROGO_GRANTS == "everyone" and .ROGO_ALL_ACCESS_SUBJECTS == "dev-bypass-user"' <<<"$env_json"
      sw=$(jq -r '[.DISPATCH_SWEEP_MS, .BOT_HOOK_DISPATCH_MS, .CR_REAPER_INTERVAL_MS, .DISPATCH_JUDGE_MAX_PER_DAY,
        .BASE_CONFLICT_PROPOSE_MS, .FUNCTIONAL_AREA_REFRESH_INTERVAL_MS] | map(. // "unset") | join(",")' <<<"$env_json")
      detail="$sw"
      check "$svc: DISPATCH_SWEEP_MS=0 and the other self-starting switches 0" [ "$sw" = '0,0,0,0,0,0' ]
      ssh_src=$(jq -r --arg s "$svc" '[.services[$s].volumes[] | select(.target == "/home/node/.ssh") | .source] | join(",")' <<<"$cfg")
      detail="sources: $ssh_src"
      check "$svc: /home/node/.ssh is _copy/ssh, nothing else" [ "$ssh_src" = "$COPY_DIR/ssh" ]
      dirs=$(jq -r '"\(.DATA_DIR) \(.SOURCE_ROOT)"' <<<"$env_json")
      detail="$dirs"
      check "$svc: DATA_DIR and SOURCE_ROOT are the copy's" [ "$dirs" = "$COPY_DIR/data $COPY_DIR/source" ]
    done
    detail="$(jq -c '.services.worker.profiles' <<<"$cfg")"
    check 'worker is only in profile drive' \
      eval '[ "$(jq -c ".services.worker.profiles" <<<"$cfg")" = "[\"drive\"]" ] && [ "$(jq -r ".services.worker // \"absent\"" <<<"$cfg_default")" = absent ]'
    detail="$(jq -r '.name' <<<"$cfg")"
    check 'the project is rogo-core-copy' [ "$(jq -r '.name' <<<"$cfg")" = rogo-core-copy ]

    run copy.sh from --empty --route splash=http://x
    cfg=$(config drive)
    for svc in api worker; do
      open=$(jq -r --arg s "$svc" '.services[$s].environment // {} | to_entries[] |
        select((.key | startswith("ROGO_PROVIDER_")) and ((.value // "") != "")) | "\(.key)=\(.value)"' <<<"$cfg")
      detail="$open"
      check "$svc: --route splash=http://x opens only ROGO_PROVIDER_SPLASH_URL" [ "$open" = 'ROGO_PROVIDER_SPLASH_URL=http://x' ]
    done
  fi
fi

# ── 5. rewrite.sql and scan.sql on PGlite ───────────────────────────────────

pglite=$(cd "$src" && node -e '
  const { createRequire } = require("node:module");
  const path = require("node:path");
  for (const base of ["node_modules/.pnpm/node_modules/", "node_modules/"]) {
    try { console.log(createRequire(path.resolve(base) + "/").resolve("@electric-sql/pglite")); process.exit(0); } catch {}
  }
  process.exit(1);' 2>/dev/null)
if [ -z "$pglite" ]; then
  fail 'rewrite.sql on PGlite' "@electric-sql/pglite is not installed under $src/node_modules (pnpm install)"
else
cat > "$T/fixture.sql" <<'SQL'
create schema models; create schema agent_execution; create schema platform; create schema run_insights;
create schema change_requests; create schema shared; create schema organization; create schema product;
create table public._prisma_migrations (id text primary key, logs text);
create table models.providers (id text primary key, base_url text);
create table models.subscription_leases (id text primary key);
create table agent_execution.activity_agents (id text primary key, activity text, agent_id uuid);
create table agent_execution.activity_agent_panel_members (id text primary key, activity_agent_id text, agent_id uuid);
create table agent_execution.hosted_sessions (id text primary key, status text, cwd text, start_options jsonb);
create table agent_execution.session_leases (id text primary key);
create table platform.setting_overrides (id text primary key, scope_level text, scope_id text, key text, value jsonb);
create table platform.agent_signal_outbox (id text primary key, published_at timestamptz, payload jsonb);
create table run_insights.subscriptions (id text primary key, active boolean, url text);
create table run_insights.deliveries (id text primary key, delivered_at timestamptz, given_up_at timestamptz);
create table run_insights.sealed_outbox (id text primary key, delivered_at timestamptz);
create table run_insights.run_records (id text primary key, worktree varchar(500), facts jsonb);
create function run_insights.refuse_change() returns trigger language plpgsql as $$
begin raise exception 'run_insights.% is immutable', tg_table_name; end $$;
create trigger run_records_immutable before update or delete on run_insights.run_records
  for each row execute function run_insights.refuse_change();
create table change_requests.change_requests (id text primary key, worktree_path text);
create table change_requests.activity_records (id text primary key, status text, session_path text, input jsonb);
create table change_requests.cr_leases (id text primary key);
create table change_requests.cr_transcripts (id text primary key, source_path text, relative_path text);
create table change_requests.cr_outbox (id text primary key, exported_at timestamptz);
create table change_requests.cr (cr_id text primary key, doc jsonb);
create table change_requests.events (id text primary key, message text);
create table shared.sweep_leases (id text primary key);
create table product.ticket_board_connections (id text primary key, enabled boolean, token_sealed text);
create table organization.customers (id text primary key, client_id uuid, name text);
create table organization.products (id text primary key, customer_id text references organization.customers on delete cascade, name text);
create table organization.repositories (id text primary key, product_id text references organization.products on delete cascade,
  name text, clone_path text, repo_url text);

insert into public._prisma_migrations values ('m1', 'ran in /Users/x/_source/shyfox/rogo-core/_repos/rogo-mvp');
insert into models.providers values ('splash', 'http://splash.mac01:8080/v1'), ('ollama', null);
insert into models.subscription_leases values ('l1');
insert into change_requests.cr_outbox values ('o1', null), ('o2', '2026-11-01T00:00:00Z');
insert into agent_execution.activity_agents values
  ('aa-model', 'developer', '00000000-0000-4000-8000-000000000031'),
  ('aa-system', 'local_verification', '00000000-0000-4000-8000-000000000012'),
  ('aa-none', 'intake', null);
insert into agent_execution.activity_agent_panel_members values ('pm1', 'aa-model', '00000000-0000-4000-8000-000000000032');
insert into agent_execution.hosted_sessions values
  ('hs1', 'live', '/Users/x/_source/shyfox/rogo-demo/_repos/rogo-demo-worktrees/cr-2',
   '{"cwd": "/Users/x/_source/shyfox/rogo-demo/_repos/rogo-demo-worktrees/cr-2", "home": "/Users/x/_source/shyfox/rogo-core/_prod/data/harness/dsh"}'),
  ('hs2', 'ended', '/Users/x/_sourcefoo/other', null);
insert into agent_execution.session_leases values ('sl1');
insert into platform.setting_overrides values
  ('so1', 'customer', 'c1', 'dispatcher.acts', 'true'),
  ('so2', 'global', null, 'dispatcher.sweepMs', '1000'),
  ('so3', 'global', null, 'ui.theme', '"dark"'),
  ('so-rig', 'repository', 'repo-rig', 'ui.theme', '"light"'),
  ('so-tickets', 'global', null, 'product-tickets.enabled', 'true');
insert into platform.agent_signal_outbox values ('ob1', null, '{"path": "/Users/x/_source/shyfox/rogo-core/_prod/data/signals/1.json"}');
insert into run_insights.subscriptions values ('sub1', true, 'http://127.0.0.1:7777/hook');
insert into run_insights.deliveries values ('d1', null, null), ('d2', now() - interval '1 day', null);
insert into run_insights.sealed_outbox values ('so1', null);
insert into run_insights.run_records values
  ('rr1', '/Users/x/_source/shyfox/rogo-demo/_repos/rogo-demo-worktrees/cr-2',
   '{"transcript": "/Users/x/_source/shyfox/rogo-core/_prod/data/transcripts/cr-2.jsonl", "n": [ "/Users/x/_source/a", "/Users/x/_source/b" ]}');
insert into change_requests.change_requests values
  ('cr2', '/Users/x/_source/shyfox/rogo-demo/_repos/rogo-demo-worktrees/cr-2'),
  ('cr3', null);
insert into change_requests.activity_records values
  ('ar1', 'in_progress', '/Users/x/_source/shyfox/rogo-core/_prod/data/sessions/ar1', '{"worktree": "/Users/x/_source/shyfox/rogo-demo/_repos/rogo-demo-worktrees/cr-2"}'),
  ('ar2', 'completed', null, null);
insert into change_requests.cr values
  ('cr2', '{"comments": [{"id": "c1", "commentText": "see /Users/x/_source/shyfox/rogo-core/_prod/data/transcripts/cr-2.jsonl"}], "redos": [], "runs": [{"id": "run1", "endedAt": null, "endReason": null}, {"id": "run2", "endedAt": "2026-11-01T00:00:00.000Z", "endReason": "finished"}], "currentRunId": "run1", "interventions": [{"stepKey": "design--solution_architect/cycle-1", "request": {"stepInId": "si1", "by": "ann", "at": "2026-11-01T00:00:00.000Z"}, "notes": []}]}'),
  ('cr3', '{}');
insert into change_requests.cr_leases values ('pl1');
insert into change_requests.cr_transcripts values
  ('ct1', '/Users/x/_source/shyfox/rogo-core/_prod/data/harness/codex/sessions/2026/11/01/rollout-1.jsonl', 'rollout-1.jsonl');
insert into change_requests.events values
  ('e1', 'moved /Users/x/_source/shyfox/rogo-demo/_repos/rogo-demo.git and /Users/x/_source/shyfox/rogo-core/_prod/data/x to /Users/x/_source/shyfox/rogo-core/_prod/data/y');
insert into shared.sweep_leases values ('sw1');
insert into product.ticket_board_connections values ('tb1', true, 'v1:sealed'), ('tb2', false, null);
insert into organization.customers values ('cust-shyfox', '00000000-0000-4000-8000-000000000101', 'shyfox');
insert into organization.products values ('prod-rig', 'cust-shyfox', 'rogo-mvp-test'), ('prod-demo', 'cust-shyfox', 'rogo-demo');
insert into organization.repositories values
  ('repo-rig', 'prod-rig', 'rogo-mvp-test', 'shyfox/rogo-mvp-test/_repos/rogo-mvp-test', 'https://github.com/johann1120/rogo-mvp-test'),
  ('repo-demo', 'prod-demo', 'rogo-demo', 'shyfox/rogo-demo/_repos/rogo-demo', 'git@github.com:johann1120/rogo-demo.git');
SQL
cat > "$T/pg.mjs" <<'JS'
// Runs the copy's psql-native .sql files on PGlite. psql meta lines (`\set`, ...) are dropped and
// `:'var'` is substituted as psql would (outside dollar quotes), so the files stay psql's.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const [pglitePath, dir, fixture] = process.argv.slice(2);
const { PGlite } = createRequire(import.meta.url)(pglitePath);
const db = new PGlite();
const SRC_ROOT = '/Users/x/_source', SRC_DATA = '/Users/x/_source/shyfox/rogo-core/_prod/data';
const COPY = '/Users/x/_source/shyfox/rogo-core/_copy';
const vars = { src_root: SRC_ROOT, src_data: SRC_DATA, copy_root: `${COPY}/source`, copy_data: `${COPY}/data`, copy_dir: COPY };
const lit = (v) => `'${String(v).replaceAll("'", "''")}'`;
function psqlNative(file) {
  const text = readFileSync(file, 'utf8').split('\n').filter((l) => !/^\s*\\/.test(l)).join('\n');
  return text.split('$$').map((part, i) => (i % 2 ? part : part.replace(/:'([A-Za-z_][A-Za-z0-9_]*)'/g, (m, v) => {
    if (!(v in vars)) throw new Error(`${file}: psql variable ${v} is not set`);
    return lit(vars[v]);
  }))).join('$$');
}
// psql -q -At: notices on stderr, then every row's values; one line each.
async function psql(file) {
  const lines = [];
  let results;
  try { results = await db.exec(psqlNative(file), { onNotice: (n) => lines.push(`NOTICE: ${n.message}`) }); }
  catch (e) { await db.exec('rollback; discard all').catch(() => {}); throw new Error(`${file}: ${e.message}`); }
  for (const r of results) for (const row of r.rows) lines.push(Object.values(row).join('|'));
  // Each psql run is its own session: its temporary tables and settings end with it.
  await db.exec('discard all');
  return lines;
}
let fails = 0;
const ok = (name, cond, detail) => {
  if (cond) console.log(`ok   ${name}`);
  else { fails++; console.log(`FAIL ${name}`); if (detail !== undefined) console.log(`     ${JSON.stringify(detail)}`); }
};
const one = async (sql) => (await db.query(sql)).rows;
const val = async (sql) => Object.values((await db.query(sql)).rows[0] ?? {})[0];

await db.exec(readFileSync(fixture, 'utf8'));
let refused = false;
try { await db.exec(`update run_insights.run_records set facts = '{}'`); } catch { refused = true; }
ok('fixture: the run record refuses UPDATE by trigger (as run_insights.refuse_change does)', refused);

const before = await psql(`${dir}/scan.sql`);
ok('scan.sql reports source paths and provider URLs before the rewrite',
  before.some((l) => l.includes('change_requests.change_requests.worktree_path holds 1 source paths')) &&
  before.some((l) => l.includes('run_insights.run_records.facts')) &&
  before.some((l) => l.includes('copy-scan: provider splash has a URL')) &&
  !before.some((l) => l.includes('_prisma_migrations')), before);

let rewrite;
try { rewrite = await psql(`${dir}/rewrite.sql`); } catch (e) { rewrite = [`ERROR: ${e.message}`]; }
ok('rewrite.sql runs to its commit (session_replication_role = replica lets it past the trigger)',
  !rewrite.some((l) => l.startsWith('ERROR')), rewrite);
ok('rewrite.sql counts the source values it rewrote', rewrite.includes('NOTICE: copy: 14 path values rewritten'), rewrite);
const after = await psql(`${dir}/scan.sql`);
ok('scan.sql prints nothing after the rewrite', after.length === 0, after);
let refusedAfter = false;
try { await db.exec(`update run_insights.run_records set facts = '{}'`); } catch { refusedAfter = true; }
ok('the trigger is on again after the rewrite (replica was local to its transaction)', refusedAfter);

const S = `${COPY}/source`, D = `${COPY}/data`;
ok('a worktree path lands on <copy>/source/...', await val(`select worktree_path from change_requests.change_requests where id = 'cr2'`) ===
  `${S}/shyfox/rogo-demo/_repos/rogo-demo-worktrees/cr-2`);
ok('a DATA_DIR path lands on <copy>/data/..., not <copy>/source/shyfox/rogo-core/_prod/data',
  await val(`select session_path from change_requests.activity_records where id = 'ar1'`) === `${D}/sessions/ar1`);
const hs = (await one(`select cwd, start_options from agent_execution.hosted_sessions where id = 'hs1'`))[0];
ok('jsonb paths are rewritten, each once', hs.cwd === `${S}/shyfox/rogo-demo/_repos/rogo-demo-worktrees/cr-2` &&
  hs.start_options.cwd === hs.cwd && hs.start_options.home === `${D}/harness/dsh`, hs);
const rr = (await one(`select worktree, facts from run_insights.run_records where id = 'rr1'`))[0];
ok('the immutable run record is rewritten too (varchar and jsonb)', rr.worktree === `${S}/shyfox/rogo-demo/_repos/rogo-demo-worktrees/cr-2` &&
  rr.facts.transcript === `${D}/transcripts/cr-2.jsonl` && rr.facts.n.join() === `${S}/a,${S}/b`, rr);
ok('free text with several paths: each rewritten once, none doubled',
  await val(`select message from change_requests.events where id = 'e1'`) ===
  `moved ${S}/shyfox/rogo-demo/_repos/rogo-demo.git and ${D}/x to ${D}/y`);
ok('a path that only shares a prefix with SOURCE_ROOT is left alone',
  await val(`select cwd from agent_execution.hosted_sessions where id = 'hs2'`) === '/Users/x/_sourcefoo/other');
const doc = (await one(`select doc from change_requests.cr where cr_id = 'cr2'`))[0]?.doc;
ok("the CR store document's records are rewritten as their tables were (one-cr-store 6.3, 6.4)",
  doc?.comments?.[0]?.commentText === `see ${D}/transcripts/cr-2.jsonl` && Array.isArray(doc?.redos), doc);
ok("a copied transcript's reported path lands on <copy>/data/... (cr_transcripts, one-cr-store 7.3); its bytes are the source's",
  await val(`select source_path from change_requests.cr_transcripts where id = 'ct1'`) ===
  `${D}/harness/codex/sessions/2026/11/01/rollout-1.jsonl`);
ok('_prisma_migrations is left alone', (await val(`select logs from public._prisma_migrations`)).startsWith('ran in /Users/x/_source/shyfox/rogo-core/_repos'));
ok('a relative clone_path is left alone', await val(`select clone_path from organization.repositories where id = 'repo-demo'`) === 'shyfox/rogo-demo/_repos/rogo-demo');
ok('every provider URL is NULL', (await val(`select count(*) from models.providers where base_url is not null`)) == 0);
const aa = Object.fromEntries((await one(`select id, agent_id from agent_execution.activity_agents`)).map((r) => [r.id, r.agent_id]));
ok('assignments onto Null, System kept on System, an empty one stays empty, panels gone',
  aa['aa-model'] === '00000000-0000-4000-8000-000000000010' && aa['aa-system'] === '00000000-0000-4000-8000-000000000012' &&
  aa['aa-none'] === null && (await val(`select count(*) from agent_execution.activity_agent_panel_members`)) == 0, aa);
ok('setting overrides that beat env are deleted, others kept',
  (await one(`select id from platform.setting_overrides order by id`)).map((r) => r.id).join() === 'so-rig,so3');
ok('outbound: subscriptions inactive, pending deliveries given up, outboxes marked done',
  (await val(`select count(*) from run_insights.subscriptions where active`)) == 0 &&
  (await val(`select count(*) from run_insights.deliveries where delivered_at is null and given_up_at is null`)) == 0 &&
  (await val(`select count(*) from run_insights.deliveries where given_up_at is not null`)) == 1 &&
  (await val(`select count(*) from run_insights.sealed_outbox where delivered_at is null`)) == 0 &&
  (await val(`select count(*) from platform.agent_signal_outbox where published_at is null`)) == 0 &&
  (await val(`select count(*) from change_requests.cr_outbox where exported_at is null`)) == 0);
ok('ticket boards: every connection is switched off and the global switch has no override',
  (await val(`select count(*) from product.ticket_board_connections where enabled`)) == 0 &&
  (await val(`select count(*) from product.ticket_board_connections`)) == 2 &&
  (await val(`select count(*) from platform.setting_overrides where key = 'product-tickets.enabled'`)) == 0);
await db.exec(`drop table product.ticket_board_connections`);
let again;
try { again = await psql(`${dir}/rewrite.sql`); } catch (e) { again = [`ERROR: ${e.message}`]; }
ok('rewrite.sql runs on a dump from before the ticket boards table existed', !again.some((l) => l.startsWith('ERROR')), again);
const runs = Object.fromEntries((await one(`select r->>'id' as id, r->>'endReason' as end_reason, r->>'endedAt' as ended_at from change_requests.cr, jsonb_array_elements(doc->'runs') as r`)).map((r) => [r.id, r]));
ok('run state: in_progress attempts cancelled, open runs stranded_reset, ended ones kept, live sessions parked',
  (await val(`select status from change_requests.activity_records where id = 'ar1'`)) === 'cancelled' &&
  (await val(`select status from change_requests.activity_records where id = 'ar2'`)) === 'completed' &&
  runs.run1.end_reason === 'stranded_reset' && runs.run1.ended_at !== null && runs.run2.end_reason === 'finished' &&
  (await val(`select doc::text from change_requests.cr where cr_id = 'cr3'`)) === '{}' &&
  (await val(`select status from agent_execution.hosted_sessions where id = 'hs1'`)) === 'parked', runs);
ok("a running step's step-in requests and notes go with its run (doc.interventions, one-cr-store 7.1)",
  (await val(`select count(*) from change_requests.cr where doc ? 'interventions'`)) == 0);
const leases = await val(`select (select count(*) from agent_execution.session_leases) + (select count(*) from change_requests.cr_leases)
  + (select count(*) from models.subscription_leases) + (select count(*) from shared.sweep_leases)`);
ok('every lease is deleted', leases == 0, leases);

let boot;
try { boot = await psql(`${dir}/after-boot.sql`); } catch (e) { boot = [`ERROR: ${e.message}`]; }
const repos = (await one(`select name from organization.repositories order by name`)).map((r) => r.name).join();
ok("after-boot.sql removes the rig repo, its product and its overrides; the source's repos stay",
  !boot.some((l) => l.startsWith('ERROR')) && repos === 'rogo-demo' &&
  (await val(`select count(*) from organization.products where name = 'rogo-mvp-test'`)) == 0 &&
  (await val(`select count(*) from platform.setting_overrides where id = 'so-rig'`)) == 0 &&
  (await val(`select count(*) from organization.customers where name = 'shyfox'`)) == 1, { boot, repos });
await db.close();
process.exit(fails ? 1 : 0);
JS
  pg_out=$(node "$T/pg.mjs" "$pglite" "$repo/scripts/prod-copy" "$T/fixture.sql" 2>&1)
  pg_rc=$?
  printf '%s\n' "$pg_out"
  pg_fails=$(printf '%s\n' "$pg_out" | grep -c '^FAIL' || true)
  if [ "$pg_rc" -ne 0 ] && [ "$pg_fails" -eq 0 ]; then
    fail 'rewrite.sql on PGlite: the harness itself failed' "$pg_out"
  fi
  fails=$((fails + pg_fails))
fi

[ "$fails" -eq 0 ] || { printf '%s case(s) failed\n' "$fails"; exit 1; }
printf 'copy.test: all cases passed\n'
