#!/usr/bin/env bash
# The state a copy of prod must not change (_plans/prod-copy-to-local.md, Phase 0).
#
#   scripts/prod-copy/baseline.sh record     # write copy-baseline.json beside _copy/
#   scripts/prod-copy/baseline.sh compare    # diff a fresh reading against it; exit 1 on a difference
#
# Read: this box's compose projects and volumes; CR and work-item counts in local's `rogo` and
# develop's `rogo_develop` (both on local's Postgres); the rig's and Rogo's `_repos/`; and on each
# source box (prod on mac03, prod-mac04 on mac04) its dump folder and its database's xact_commit.
#
# Allowed differences: `rogo-copy` appearing in the projects and volumes, a source's xact_commit
# growing (prod keeps working), and the files a source's own backup loop writes and prunes
# (`rogo-<ts>.dump`, `pre-deploy-<sha>.dump`). Anything else is reported.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

INSTANCES="${ROGO_COPY_BASELINE_INSTANCES:-prod prod-mac04}"
LOCAL_PG="${ROGO_COPY_LOCAL_PG:-rogo-core-local-postgres-1}"

lines_json() { jq -R . | jq -sc 'map(select(length > 0)) | sort'; }

count() {
  docker exec "$LOCAL_PG" psql -U rogo -d "$1" -Atc "select count(*) from $2" 2>/dev/null || echo '?'
}

reading() {
  local projects volumes sources='{}' inst dumps xact
  projects="$(docker compose ls -a --format json | jq -c '[.[].Name] | sort')"
  volumes="$(docker volume ls --format '{{.Name}}' | lines_json)"
  for inst in $INSTANCES; do
    copy_resolve "$inst"
    dumps="$(copy_remote "ls '$COPY_BOX_SOURCE_ROOT/shyfox/rogo-core/$SRC_ENVDIR/backups'" | lines_json)"
    xact="$(copy_remote "docker exec $SRC_PG psql -U rogo -d rogo -Atc \"select xact_commit from pg_stat_database where datname='rogo'\"" | tr -d '[:space:]')"
    sources="$(jq -c --arg i "$inst" --arg b "$SRC_BOX" --argjson d "$dumps" --arg x "$xact" \
      '. + {($i): {box: $b, dumps: $d, xact_commit: ($x | tonumber)}}' <<<"$sources")"
  done
  jq -n \
    --argjson projects "$projects" --argjson volumes "$volumes" --argjson sources "$sources" \
    --arg lcr "$(count rogo change_requests.change_requests)" \
    --arg lwi "$(count rogo work_tracking.items)" \
    --arg dcr "$(count rogo_develop change_requests.change_requests)" \
    --arg dwi "$(count rogo_develop work_tracking.items)" \
    --argjson rig "$(ls "$COPY_BOX_SOURCE_ROOT/shyfox/rogo-mvp-test/_repos/" | lines_json)" \
    --argjson rogo "$(ls "$COPY_BOX_SOURCE_ROOT/shyfox/rogo-core/_repos/" | lines_json)" \
    '{at: (now | todate), projects: $projects, volumes: $volumes,
      counts: {local: {change_requests: $lcr, work_items: $lwi},
               develop: {change_requests: $dcr, work_items: $dwi}},
      repos: {"rogo-mvp-test": $rig, rogo: $rogo}, sources: $sources}'
}

compare() {
  [ -f "$COPY_BASELINE" ] || copy_die "no baseline at $COPY_BASELINE — run '$0 record' first"
  local now; now="$(reading)"
  jq -rn --argjson a "$(cat "$COPY_BASELINE")" --argjson b "$now" '
    def copyish: test("^rogo-core-copy([_-]|$)");
    def backupish: test("^(rogo-[0-9]{8}T[0-9]{6}|pre-deploy-[0-9a-f]+)\\.dump$");
    def setdiff($x; $y; $ok):
      (($y - $x) | map(select(($ok | not) or (copyish | not)))) as $added
      | ($x - $y) as $removed
      | [($added[] | "+ \(.)"), ($removed[] | "- \(.)")];
    [ (setdiff($a.projects; $b.projects; true)[] | "projects: \(.)"),
      (setdiff($a.volumes; $b.volumes; true)[] | "volumes: \(.)"),
      (if $a.counts != $b.counts then "counts: \($a.counts) -> \($b.counts)" else empty end),
      (if $a.repos != $b.repos then "repos: \($a.repos) -> \($b.repos)" else empty end),
      ($a.sources | keys[]) as $i
      | ( (if ($b.sources[$i].xact_commit // -1) < $a.sources[$i].xact_commit
            then "\($i): xact_commit went back \($a.sources[$i].xact_commit) -> \($b.sources[$i].xact_commit)"
            else empty end),
          ( (($b.sources[$i].dumps // []) - $a.sources[$i].dumps) + ($a.sources[$i].dumps - ($b.sources[$i].dumps // []))
            | map(select(backupish | not))[] | "\($i): dump folder changed: \(.)") )
    ] | .[]' > "${TMPDIR:-/tmp}/copy-baseline-diff.$$"
  if [ -s "${TMPDIR:-/tmp}/copy-baseline-diff.$$" ]; then
    copy_say "baseline DIFFERS from $COPY_BASELINE:"
    sed 's/^/  /' "${TMPDIR:-/tmp}/copy-baseline-diff.$$"
    rm -f "${TMPDIR:-/tmp}/copy-baseline-diff.$$"
    exit 1
  fi
  rm -f "${TMPDIR:-/tmp}/copy-baseline-diff.$$"
  copy_say "baseline clean against $COPY_BASELINE"
}

case "${1:-}" in
  record)
    reading > "$COPY_BASELINE.tmp" && mv "$COPY_BASELINE.tmp" "$COPY_BASELINE"
    copy_say "baseline recorded: $COPY_BASELINE" ;;
  compare) compare ;;
  *) copy_die "usage: baseline.sh {record | compare}" ;;
esac
