#!/usr/bin/env bash
# Tests for docker/janitor/janitor.sh, with docker and the clock stubbed.
#
#   docker/janitor/test/run-tests.sh
#   JANITOR_TEST_SH=/bin/ash docker/janitor/test/run-tests.sh   # the script under another shell
#
# Each case runs the script under `env -i` in its own temp folder, with `docker` and `date +%s`
# stubbed on PATH (the stub folder first, then /usr/bin:/bin, where no docker is): no real
# daemon is asked and nothing real is removed. The script runs under `sh` as the sidecar runs
# it. Exit 0 when every case passes.
#
# The docker stub keeps its objects in fixture files and IGNORES `--filter`: it lists every
# container and image it has, so every rule is proved by the script's own re-check of `inspect`,
# never by Docker's filter. Like the daemon, it refuses to remove an image a container uses.

set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/../janitor.sh"
SH="${JANITOR_TEST_SH:-/bin/sh}"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/janitor-test.XXXXXX")"
trap 'rm -rf "$TMP_ROOT"' EXIT

NOW=1791979200   # the stubbed `date +%s`: 2026-10-14T00:00:00Z
HOUR=3600
DAY=86400

PASS=0
FAIL=0
FAILED=()
T=""; FX=""; OUT=""; RC=0; CASE=""; CASE_OK=1

# ── fixture ────────────────────────────────────────────────────────────────────

# UTC text of an epoch: BSD date first, GNU/busybox after.
utc_of() { date -u -r "$1" '+%Y-%m-%dT%H:%M:%S' 2>/dev/null || date -u -d "@$1" '+%Y-%m-%dT%H:%M:%S'; }
ago()     { printf '%s.123456789Z' "$(utc_of $((NOW - $1)))"; }              # as FinishedAt is
ago_edt() { printf '%s.290680713-04:00' "$(utc_of $((NOW - $1 - 4 * HOUR)))"; }  # as Created is

# Distinct in their first 12 characters, as the short ids docker prints are.
cid() { printf '%012x%052d' "$((0xc0000000 + $1))" 0; }
iid() { printf 'sha256:%012x%052d' "$((0xa0000000 + $1))" 0; }

# container N NAME STATUS FINISHED STACK CRID CR PROJECT IMAGE_ID
container() {
  printf '%s|/%s|%s|%s|%s|%s|%s|%s|%s\n' "$(cid "$1")" "$2" "$3" "$4" "$5" "$6" "$7" "$8" "$9" >>"$FX/containers"
}
# image N CREATED STACK CRID CR "TAGS" SIZE
image() {
  printf '%s|%s|%s|%s|%s|%s|%s\n' "$(iid "$1")" "$2" "$3" "$4" "$5" "$6" "$7" >>"$FX/images"
}

CRID=0b6f3c1e-1d2a-4c5b-9e8f-123456789abc

write_stubs() {
  cat >"$T/bin/date" <<EOF
#!/bin/bash
if [ "\${1:-}" = "+%s" ]; then echo $NOW; exit 0; fi
exec /bin/date "\$@"
EOF
  cat >"$T/bin/docker" <<'EOF'
#!/bin/bash
# A docker CLI over fixture files. Filters are ignored on purpose.
FX="$(cd "$(dirname "$0")/.." && pwd)/fx"
printf '%s\n' "$*" >>"$FX/../calls"
if [ -e "$FX/daemon-down" ]; then
  echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?" >&2
  exit 1
fi
nv() { if [ -n "$1" ]; then printf '%s' "$1"; else printf '<no value>'; fi; }
last="${!#}"
case "$1 ${2:-}" in
  "version "*) echo 29.4.0 ;;
  "ps "*)
    [ -e "$FX/ps-fail" ] && { echo "Error: ps refused" >&2; exit 1; }
    [ -f "$FX/containers" ] && cut -d'|' -f1 "$FX/containers"
    [ -f "$FX/listed-extra" ] && cat "$FX/listed-extra"
    exit 0 ;;
  "container inspect")
    fmt="$4"
    line="$(grep "^$last|" "$FX/containers" 2>/dev/null)" || { echo "Error response from daemon: No such container: $last" >&2; exit 1; }
    if [ -e "$FX/inspect-fail-$last" ]; then echo "Error response from daemon: permission denied" >&2; exit 1; fi
    IFS='|' read -r id name status fin stack crid cr proj img <<<"$line"
    if [ "$fmt" = '{{.Image}}' ]; then echo "$img"; exit 0; fi
    echo "$id|$name|$status|$fin|$(nv "$stack")|$(nv "$crid")|$(nv "$cr")|$(nv "$proj")" ;;
  "container rm")
    if [ -e "$FX/rm-fail-$last" ]; then echo "Error response from daemon: cannot remove container: device or resource busy" >&2; exit 1; fi
    if [ -e "$FX/rm-gone-$last" ] || ! grep -q "^$last|" "$FX/containers" 2>/dev/null; then echo "Error response from daemon: No such container: $last" >&2; exit 1; fi
    grep -v "^$last|" "$FX/containers" >"$FX/c.tmp"; mv "$FX/c.tmp" "$FX/containers" ;;
  "image ls")
    [ -f "$FX/images" ] || exit 0
    if [ "$3" = "--quiet" ]; then cut -d'|' -f1 "$FX/images"; exit 0; fi
    while IFS='|' read -r id created stack crid cr tags size; do
      short="${id#sha256:}"; short="${short:0:12}"
      if [ -z "$tags" ]; then echo "$short|<none>|<none>|$size"; continue; fi
      for t in $tags; do echo "$short|${t%:*}|${t##*:}|$size"; done
    done <"$FX/images" ;;
  "image inspect")
    fmt="$4"; ref="${last#sha256:}"
    line="$(awk -F'|' -v r="$ref" 'index(substr($1, 8), r) == 1' "$FX/images" 2>/dev/null | head -n 1)"
    [ -n "$line" ] || { echo "Error response from daemon: No such image: $last" >&2; exit 1; }
    IFS='|' read -r id created stack crid cr tags size <<<"$line"
    case "$fmt" in
      *rogo.stack*) echo "$id|$created|$(nv "$stack")|$(nv "$crid")|$(nv "$cr")|$tags" ;;
      *) nv "$crid"; echo ;;
    esac ;;
  "image rm")
    shift 2; rc=0
    for ref in "$@"; do
      if [ -e "$FX/rm-fail-image" ]; then echo "Error response from daemon: image rm refused" >&2; rc=1; continue; fi
      line="$(grep -F "|$ref" "$FX/images" | grep -E "\|([^|]* )?$ref( [^|]*)?\|[^|]*$" | head -n 1)"
      [ -n "$line" ] || line="$(grep "^$ref|" "$FX/images")"
      [ -n "$line" ] || { echo "Error response from daemon: No such image: $ref" >&2; rc=1; continue; }
      id="${line%%|*}"
      if cut -d'|' -f9 "$FX/containers" 2>/dev/null | grep -qxF "$id"; then
        echo "Error response from daemon: conflict: unable to remove repository reference \"$ref\" - container is using its referenced image" >&2; rc=1; continue
      fi
      # By tag: untag it; the image goes with its last tag. By id: the image goes.
      IFS='|' read -r _ created stack crid cr tags size <<<"$line"
      rest=""
      for t in $tags; do [ "$t" = "$ref" ] || rest="${rest:+$rest }$t"; done
      grep -vF "$line" "$FX/images" >"$FX/i.tmp"
      if [ "$ref" != "$id" ] && [ -n "$rest" ]; then
        echo "$id|$created|$stack|$crid|$cr|$rest|$size" >>"$FX/i.tmp"
      fi
      mv "$FX/i.tmp" "$FX/images"
    done
    exit "$rc" ;;
  "volume ls") [ -f "$FX/volumes" ] && cat "$FX/volumes"; exit 0 ;;
  "system df")
    [ -e "$FX/df-fail" ] && { echo "Error: df refused" >&2; exit 1; }
    [ -f "$FX/volume-sizes" ] && cat "$FX/volume-sizes"; exit 0 ;;
  *) echo "stub: unexpected docker $*" >&2; exit 99 ;;
esac
EOF
  chmod 755 "$T/bin/date" "$T/bin/docker"
}

begin() {
  CASE="$1"; CASE_OK=1
  T="$TMP_ROOT/case$((PASS + FAIL + 1))"
  FX="$T/fx"
  mkdir -p "$T/bin" "$FX" "$T/tmp"
  : >"$T/calls"
  write_stubs
}

# run [VAR=value …] [-- flags…]   (default flag: --once)
run() {
  local envs=() flags=()
  while [ $# -gt 0 ] && [ "$1" != "--" ]; do envs+=("$1"); shift; done
  if [ "${1:-}" = "--" ]; then shift; flags=("$@"); else flags=(--once); fi
  OUT="$(env -i HOME="$T" PATH="$T/bin:/usr/bin:/bin" TMPDIR="$T/tmp" \
    ${envs[@]+"${envs[@]}"} "$SH" "$SCRIPT" ${flags[@]+"${flags[@]}"} 2>&1)"
  RC=$?
}

fail() { CASE_OK=0; printf '    FAIL: %s\n' "$*"; }
expect_rc()      { [ "$RC" -eq "$1" ] || fail "exit $RC, wanted $1"; }
expect_out()     { grep -qF -- "$1" <<<"$OUT" || fail "output lacks: $1"; }
expect_no_out()  { ! grep -qF -- "$1" <<<"$OUT" || fail "output has: $1"; }
expect_call()    { grep -qF -- "$1" "$T/calls" || fail "docker was not called with: $1"; }
expect_no_call() { ! grep -qF -- "$1" "$T/calls" || fail "docker was called with: $(grep -F -- "$1" "$T/calls" | head -n 1)"; }
removed_container()     { expect_call "container rm --volumes $(cid "$1")"; }
not_removed_container() { expect_no_call "container rm --volumes $(cid "$1")"; }
removed_image()         { expect_call "image rm $1"; }
no_image_rm()           { expect_no_call "image rm"; }

end() {
  # Whatever the case: never a prune, never a forced removal, never a call the stub does not know.
  ! grep -qE 'prune|(^| )(-f|--force)( |$)|(^| )-a( |$)' "$T/calls" || fail "forbidden call: $(grep -E 'prune|-f|--force' "$T/calls" | head -n 1)"
  expect_no_out "stub: unexpected docker"
  if [ "$CASE_OK" -eq 1 ]; then
    PASS=$((PASS + 1)); printf 'ok   %s\n' "$CASE"
  else
    FAIL=$((FAIL + 1)); FAILED+=("$CASE"); printf 'FAIL %s\n' "$CASE"
    printf '%s\n' "$OUT" | sed 's/^/    | /'
  fi
}

# ── exited containers ──────────────────────────────────────────────────────────

begin "an exited, labelled, non-compose container 25h after exit is removed with its anonymous volumes"
container 1 rogo-cr7-gate exited "$(ago $((25 * HOUR)))" rogo "$CRID" 7 "" "$(iid 1)"
run
expect_rc 0; removed_container 1
expect_out "removed container rogo-cr7-gate ($(cid 1 | cut -c1-12)) stack=rogo cr=7 cr-id=$CRID exited="
expect_out "containers: removed=1 would-remove=0 kept=0 failed=0"
expect_call "ps --all --quiet --no-trunc --filter status=exited --filter label=rogo.stack --filter label=rogo.cr-id"
end

begin "exit age is strict: exactly 24h and 23h are kept, 24h+1s goes"
container 1 at-24h exited "$(ago $((24 * HOUR)))" rogo "$CRID" 7 "" "$(iid 1)"
container 2 at-23h exited "$(ago $((23 * HOUR)))" rogo "$CRID" 7 "" "$(iid 1)"
container 3 past-24h exited "$(ago $((24 * HOUR + 1)))" rogo "$CRID" 7 "" "$(iid 1)"
run
expect_rc 0; not_removed_container 1; not_removed_container 2; removed_container 3
expect_out "keep container at-24h"; expect_out "not yet 24h ago"
end

begin "the exit age is an env knob, and FinishedAt (not creation) is what counts"
container 1 rogo-cr7-gate exited "$(ago $((3 * HOUR)))" rogo "$CRID" 7 "" "$(iid 1)"
run JANITOR_EXITED_HOURS=2
expect_rc 0; removed_container 1
end

begin "a stopped compose container (a preview's included) is never removed, however old"
container 1 rogo-preview-rig-4-web-1 exited "$(ago $((30 * DAY)))" rogo-develop "$CRID" 4 rogo-preview-rig-4 "$(iid 1)"
run
expect_rc 0; not_removed_container 1
expect_out "compose project 'rogo-preview-rig-4' — a stopped compose stack is never the janitor's"
end

begin "unlabelled, half-labelled and empty-labelled containers are never removed"
container 1 nexus-db exited "$(ago $((90 * DAY)))" "" "" "" "" "$(iid 1)"
container 2 stack-only exited "$(ago $((90 * DAY)))" rogo "" "" "" "$(iid 1)"
container 3 crid-only exited "$(ago $((90 * DAY)))" "" "$CRID" 7 "" "$(iid 1)"
container 4 cr4-browser-check exited "$(ago $((90 * DAY)))" "" "" "" "" "$(iid 1)"
run
expect_rc 0
for n in 1 2 3 4; do not_removed_container "$n"; done
expect_out "keep container stack-only"; expect_out "no usable rogo.stack and rogo.cr-id labels"
expect_out "containers: removed=0 would-remove=0 kept=4 failed=0"
end

begin "another stack's labelled container is removed too: every rogo.stack on the daemon is Rogo's"
container 1 develop-adhoc exited "$(ago $((2 * DAY)))" rogo-develop "$CRID" 3 "" "$(iid 1)"
run
expect_rc 0; removed_container 1; expect_out "stack=rogo-develop"
end

begin "running, created and dead containers are kept, whatever their labels"
container 1 running-one running "0001-01-01T00:00:00Z" rogo "$CRID" 7 "" "$(iid 1)"
container 2 created-one created "0001-01-01T00:00:00Z" rogo "$CRID" 7 "" "$(iid 1)"
container 3 dead-one dead "$(ago $((5 * DAY)))" rogo "$CRID" 7 "" "$(iid 1)"
run
expect_rc 0; for n in 1 2 3; do not_removed_container "$n"; done
expect_out "keep container running-one"; expect_out "state running"
end

begin "an unreadable FinishedAt or a label value with odd characters keeps the container"
container 1 bad-time exited "yesterday" rogo "$CRID" 7 "" "$(iid 1)"
container 2 odd-label exited "$(ago $((5 * DAY)))" 'rogo;rm' "$CRID" 7 "" "$(iid 1)"
run
expect_rc 0; not_removed_container 1; not_removed_container 2
expect_out "unreadable FinishedAt 'yesterday'"
end

begin "a container gone between list and inspect, or between inspect and rm, is fine"
container 2 raced exited "$(ago $((5 * DAY)))" rogo "$CRID" 7 "" "$(iid 1)"
cid 1 >"$FX/listed-extra"; echo >>"$FX/listed-extra"   # listed, then gone before its inspect
: >"$FX/rm-gone-$(cid 2)"                                # inspected, then gone before its rm
run
expect_rc 0
expect_no_out "janitor failed"; expect_out "failed=0; images"
expect_out "gone container raced"
end

begin "a failing docker rm is logged and the pass goes on: the next container and the images still go"
container 1 stuck exited "$(ago $((5 * DAY)))" rogo "$CRID" 7 "" "$(iid 9)"
container 2 fine exited "$(ago $((5 * DAY)))" rogo "$CRID" 8 "" "$(iid 9)"
: >"$FX/rm-fail-$(cid 1)"
image 1 "$(ago_edt $((30 * DAY)))" rogo "$CRID" 7 "rogo-cr7-web:latest" 900MB
run
expect_rc 1
expect_out "failed container stuck"; expect_out "device or resource busy"
removed_container 2; removed_image "rogo-cr7-web:latest"
expect_out "containers: removed=1 would-remove=0 kept=0 failed=1"
expect_out "pass done"
end

begin "an inspect that fails (not 'no such') is a failure of that container only"
container 1 unreadable exited "$(ago $((5 * DAY)))" rogo "$CRID" 7 "" "$(iid 1)"
container 2 fine exited "$(ago $((5 * DAY)))" rogo "$CRID" 8 "" "$(iid 1)"
: >"$FX/inspect-fail-$(cid 1)"
run
expect_rc 1; not_removed_container 1; removed_container 2
expect_out "failed inspect container"
end

# ── labelled images ────────────────────────────────────────────────────────────

begin "an unused labelled image older than 7 days goes by its tags; its offset Created is read right"
image 1 "$(ago_edt $((7 * DAY + HOUR)))" rogo "$CRID" 7 "rogo-cr7-web:latest rogo-cr7-web:cycle2" 1.2GB
run
expect_rc 0; removed_image "rogo-cr7-web:latest rogo-cr7-web:cycle2"
expect_out "removed image rogo-cr7-web:latest rogo-cr7-web:cycle2"
expect_out "images: removed=1 would-remove=0 kept=0 failed=0"
expect_call "image ls --quiet --no-trunc --filter label=rogo.cr-id"
end

begin "an image too young is kept (7 days less an hour, in a -04:00 Created)"
image 1 "$(ago_edt $((7 * DAY - HOUR)))" rogo "$CRID" 7 "rogo-cr7-web:latest" 1.2GB
run
expect_rc 0; no_image_rm; expect_out "not yet 7 days ago"
end

begin "an image a container uses is kept, whether the container runs or has exited"
image 1 "$(ago_edt $((30 * DAY)))" rogo "$CRID" 7 "rogo-cr7-web:latest" 1.2GB
image 2 "$(ago_edt $((30 * DAY)))" rogo "$CRID" 7 "rogo-cr7-api:latest" 2GB
container 1 runs running "0001-01-01T00:00:00Z" rogo-local "" "" rogo-local "$(iid 1)"
container 2 stopped exited "$(ago HOUR)" "" "" "" "" "$(iid 2)"
run
expect_rc 0; no_image_rm
expect_out "keep image rogo-cr7-web:latest"; expect_out "used by a container"
expect_out "keep image rogo-cr7-api:latest"
end

begin "a failed-CR grace longer than the image age wins: 8-day image kept at grace 10, 11-day one goes"
image 1 "$(ago_edt $((8 * DAY)))" rogo "$CRID" 7 "young:latest" 1GB
image 2 "$(ago_edt $((11 * DAY)))" rogo "$CRID" 7 "old:latest" 1GB
run JANITOR_FAILED_GRACE_DAYS=10
expect_rc 0; expect_no_call "image rm young:latest"; removed_image "old:latest"
expect_out "images kept 10 days"; expect_out "not yet 10 days ago"
end

begin "an image age longer than the grace wins the other way; grace 0 adds nothing"
image 1 "$(ago_edt $((10 * DAY)))" rogo "$CRID" 7 "ten:latest" 1GB
run JANITOR_IMAGE_DAYS=14
expect_rc 0; no_image_rm; expect_out "not yet 14 days ago"
end

begin "grace 0 (the reaper's failed rule off): the image age alone decides"
image 1 "$(ago_edt $((5 * DAY)))" rogo "$CRID" 7 "five:latest" 1GB
run JANITOR_IMAGE_DAYS=4 JANITOR_FAILED_GRACE_DAYS=0
expect_rc 0; removed_image "five:latest"
end

begin "base, unlabelled, half-labelled and other projects' images are never removed"
image 1 "$(ago_edt $((400 * DAY)))" "" "" "" "node:24" 1.1GB
image 2 "$(ago_edt $((400 * DAY)))" "" "" "" "ollama/ollama:latest" 3GB
image 3 "$(ago_edt $((400 * DAY)))" "" "$CRID" 7 "crid-only:latest" 1GB
image 4 "$(ago_edt $((400 * DAY)))" rogo "" "" "stack-only:latest" 1GB
image 5 "$(ago_edt $((400 * DAY)))" "" "" "" "cr4-intake-web:latest" 4.91GB
run
expect_rc 0; no_image_rm
expect_out "keep image crid-only:latest"; expect_out "keep image stack-only:latest"
end

begin "an untagged labelled image goes by its id"
image 1 "$(ago_edt $((30 * DAY)))" rogo "$CRID" 7 "" 300MB
run
expect_rc 0; removed_image "$(iid 1)"; expect_out "removed image <untagged>"
end

begin "a Created that is not RFC 3339 keeps the image"
image 1 "2026-09-01 10:00:00 -0400 EDT" rogo "$CRID" 7 "odd:latest" 1GB
run
expect_rc 0; no_image_rm; expect_out "unreadable Created"
end

begin "when which images are in use cannot be known, no image is removed"
image 1 "$(ago_edt $((30 * DAY)))" rogo "$CRID" 7 "rogo-cr7-web:latest" 1GB
container 1 someone running "0001-01-01T00:00:00Z" "" "" "" x "$(iid 3)"
: >"$FX/inspect-fail-$(cid 1)"
run
expect_rc 1; no_image_rm
expect_out "cannot tell which images containers use"
end

begin "Docker refusing an image (a container took it up since) is that image's failure, logged"
image 1 "$(ago_edt $((30 * DAY)))" rogo "$CRID" 7 "a:latest" 1GB
image 2 "$(ago_edt $((30 * DAY)))" rogo "$CRID" 7 "b:latest" 1GB
: >"$FX/rm-fail-image"
run
expect_rc 1; expect_out "failed image a:latest"; expect_out "failed image b:latest"
expect_out "images: removed=0 would-remove=0 kept=0 failed=2"
end

# ── report-only ────────────────────────────────────────────────────────────────

seed_removable() {
  container 1 rogo-cr7-gate exited "$(ago $((5 * DAY)))" rogo "$CRID" 7 "" "$(iid 9)"
  image 1 "$(ago_edt $((30 * DAY)))" rogo "$CRID" 7 "rogo-cr7-web:latest" 1GB
}

begin "JANITOR_MODE=report-only removes nothing and says what it would"
seed_removable
run JANITOR_MODE=report-only
expect_rc 0; expect_no_call " rm"
expect_out "would-remove container rogo-cr7-gate"; expect_out "would-remove image rogo-cr7-web:latest"
expect_out "containers: removed=0 would-remove=1"; expect_out "images: removed=0 would-remove=1"
end

begin "--dry-run is report-only for one pass even with JANITOR_MODE=delete, and exits"
seed_removable
run JANITOR_MODE=delete -- --dry-run
expect_rc 0; expect_no_call " rm"; expect_out "mode=report-only"
expect_out "would-remove container rogo-cr7-gate"
end

begin "an unknown JANITOR_MODE is report-only, said out loud"
seed_removable
run JANITOR_MODE=yes-please
expect_rc 0; expect_no_call " rm"
expect_out "config JANITOR_MODE='yes-please' is neither delete nor report-only; using report-only"
end

# ── reports ────────────────────────────────────────────────────────────────────

begin "reports: unlabelled cr<N>-* images, not labelled ones nor other names"
image 1 "$(ago_edt DAY)" "" "" "" "cr4-intake-web:latest cr4-intake-web:v2" 4.91GB
image 2 "$(ago_edt DAY)" "" "" "" "rogo-cr6-gate:latest" 300MB
image 3 "$(ago_edt DAY)" rogo "$CRID" 7 "rogo-cr7-web:latest" 1GB
image 4 "$(ago_edt DAY)" "" "" "" "crx-thing:latest" 1GB
image 5 "$(ago_edt DAY)" "" "" "" "mycr4-thing:latest" 1GB
run
expect_rc 0
expect_out "report unlabelled-cr-image cr4-intake-web:latest cr4-intake-web:v2 ($(iid 1 | cut -c8-19)) 4.91GB"
expect_out "report unlabelled-cr-image rogo-cr6-gate:latest"
expect_no_out "report unlabelled-cr-image rogo-cr7-web"; expect_no_out "report unlabelled-cr-image crx-"
expect_no_out "report unlabelled-cr-image mycr4"
expect_out "unlabelled-cr-images=2"
end

begin "reports: dangling volumes with sizes, largest first, and their total"
printf 'small\nbig\nunsized\n' >"$FX/volumes"
printf 'small|4.553kB|0\nbig|2.7GB|0\nin-use|1GB|1\n' | cut -d'|' -f1,2 >"$FX/volume-sizes"
run
expect_rc 0
expect_out "report dangling-volume big 2.7GB"; expect_out "report dangling-volume small 4.553kB"
expect_out "report dangling-volume unsized ?"
expect_out "report dangling-volumes 3, 2.70GB in all"
grep -n 'dangling-volume ' <<<"$OUT" | head -n 1 | grep -q ' big ' || fail "largest volume not first"
expect_no_out "in-use"
end

begin "reports: no dangling volume says so, and does not walk sizes"
run
expect_rc 0; expect_out "report dangling-volumes none"; expect_no_call "system df"
end

begin "reports: a failing docker system df leaves sizes unknown, the pass goes on"
printf 'v1\n' >"$FX/volumes"; : >"$FX/df-fail"
run
expect_rc 0; expect_out "note volume sizes unknown"; expect_out "report dangling-volume v1 ?"
end

begin "reports: the ten largest images, largest first, an image once whatever its tags"
for n in $(seq 1 12); do image "$n" "$(ago_edt DAY)" "" "" "" "img$n:latest" "${n}00MB"; done
image 13 "$(ago_edt DAY)" "" "" "" "huge:a huge:b" 5.5GB
image 14 "$(ago_edt DAY)" "" "" "" "" 2GB
run
expect_rc 0
[ "$(grep -c 'report largest-image ' <<<"$OUT")" -eq 10 ] || fail "not ten largest-image lines"
expect_out "report largest-image 1 5.5GB huge:"
expect_out "report largest-image 2 2GB <untagged>"
expect_out "report largest-image 3 1200MB img12:latest"
expect_out "report largest-image 10 500MB img5:latest"
! grep -qE 'report largest-image .* img4:latest' <<<"$OUT" || fail "the 11th largest was reported"
end

# ── the loop and its edges ─────────────────────────────────────────────────────

begin "a daemon that does not answer skips the pass, removes nothing, exits 1 in --once"
seed_removable; : >"$FX/daemon-down"
run
expect_rc 1; expect_out "skip pass: the Docker daemon does not answer: Cannot connect"
expect_no_call " rm"
end

begin "a non-numeric knob is logged and its default used"
container 1 c exited "$(ago $((25 * HOUR)))" rogo "$CRID" 7 "" "$(iid 1)"
run JANITOR_EXITED_HOURS=lots JANITOR_INTERVAL_SECONDS=5
expect_rc 0; removed_container 1
expect_out "config JANITOR_EXITED_HOURS='lots' is not a whole number; using 24"
expect_out "config JANITOR_INTERVAL_SECONDS=5 is under 60; using 60"
end

begin "an unknown flag is a usage error"
run -- --bogus
expect_rc 2; expect_out "unknown argument: --bogus"
end

begin "the loop: a pass at start, then sleeps; SIGTERM stops it promptly"
seed_removable
env -i HOME="$T" PATH="$T/bin:/usr/bin:/bin" TMPDIR="$T/tmp" JANITOR_INTERVAL_SECONDS=3600 \
  "$SH" "$SCRIPT" >"$T/loop.out" 2>&1 &
pid=$!
for _ in $(seq 1 50); do grep -q 'pass done' "$T/loop.out" && break; sleep 0.2; done
kill -TERM "$pid" 2>/dev/null
start=$SECONDS
wait "$pid"; RC=$?
OUT="$(cat "$T/loop.out")"
expect_rc 0; expect_out "pass done mode=delete"; expect_out "stop: signal received"
[ $((SECONDS - start)) -le 3 ] || fail "took $((SECONDS - start))s to stop"
removed_container 1
end

printf '\n%d passed, %d failed\n' "$PASS" "$FAIL"
if [ "$FAIL" -gt 0 ]; then printf 'failed: %s\n' "${FAILED[@]}"; exit 1; fi
