#!/usr/bin/env bash
# Tests for rogo-host-check, with every outside command stubbed.
#
#   scripts/box-janitor/test/run-tests.sh
#
# Each case runs the script under `env -i` in its own temp folder: HOME, PATH and the knobs
# are the case's own, so nothing of the box leaks in — no real docker (PATH is the stub folder
# plus /usr/bin:/bin, where docker is not), no real notification (osascript is always stubbed),
# no real free space (df is always stubbed), no real storage env file (ROGO_STORAGE_ENV_FILE is
# the case's own, absent unless the case writes it). Exit 0 when every case passes.

set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/../rogo-host-check"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/rogo-host-check-test.XXXXXX")"
trap 'rm -rf "$TMP_ROOT"' EXIT

PASS=0
FAIL=0
FAILED=()
T=""        # the current case's folder
OUT=""      # the last run's stdout + stderr
RC=0        # the last run's exit status
CASE=""
CASE_OK=1

# ── fixture ────────────────────────────────────────────────────────────────────

stub() {  # stub <name> <body…> — a bash script on the case's PATH
  local name="$1"; shift
  { printf '#!/bin/bash\n'; printf '%s\n' "$@"; } >"$T/bin/$name"
  chmod 755 "$T/bin/$name"
}

GB=1048576  # KB per GB, as df -Pk counts
df_free_gb() {
  stub df "printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\n'" \
    "printf '/dev/disk3s5 482746452 100 $(( $1 * GB )) 10%% /System/Volumes/Data\n'"
}

DOCKER_CAPPED='printf "Name: orbstack\nGC Policy rule#0:\n All:            true\n Reserved Space: 10GiB\n Max Used Space: 25GiB\n"'
DOCKER_UNCAPPED='printf "Name: orbstack\nGC Policy rule#0:\n All:            true\n Reserved Space: 17.87GiB\n"'

begin() {
  CASE="$1"; CASE_OK=1
  T="$TMP_ROOT/case$((PASS + FAIL + 1))"
  mkdir -p "$T/bin" "$T/home/.orbstack/log" "$T/state" "$T/tmp"
  # Defaults: all clear. A case changes only what it is about.
  df_free_gb 120
  stub osascript 'printf "%s\n" "$*" >>"'"$T"'/notified"'
  stub docker "$DOCKER_CAPPED"
  printf 'vmgr | time="10-13 20:54:51" level=info msg="startup phase begin"\n' >"$T/home/.orbstack/log/vmgr.log"
}

# run [VAR=value …] [-- flags…]
run() {
  local envs=()
  while [ $# -gt 0 ] && [ "$1" != "--" ]; do envs+=("$1"); shift; done
  [ "${1:-}" = "--" ] && shift
  OUT="$(env -i HOME="$T/home" PATH="$T/bin:/usr/bin:/bin" TMPDIR="$T/tmp" \
    ROGO_HOST_CHECK_DIR="$T/state" ROGO_STORAGE_ENV_FILE="$T/src/acme/app/_prod/.env" \
    ${envs[@]+"${envs[@]}"} "$SCRIPT" "$@" 2>&1)"
  RC=$?
}

fail() { CASE_OK=0; printf '    FAIL: %s\n' "$*"; }
expect_rc()        { [ "$RC" -eq "$1" ] || fail "exit $RC, wanted $1"; }
expect_out()       { grep -qF -- "$1" <<<"$OUT" || fail "output lacks: $1"; }
expect_no_out()    { ! grep -qF -- "$1" <<<"$OUT" || fail "output has: $1"; }
expect_log()       { grep -qF -- "$1" "$T/state/host-check.log" 2>/dev/null || fail "log lacks: $1"; }
expect_notified()  { grep -qF -- "$1" "$T/notified" 2>/dev/null || fail "no notification with: $1"; }
expect_no_notify() { [ ! -s "$T/notified" ] || fail "notified: $(head -n 1 "$T/notified")"; }
# Every check reports a line every run, so "the others still ran" is one line each.
expect_all_ran() {
  grep -qE '(ok|ALARM) +disk:' <<<"$OUT" || fail "disk check did not run"
  grep -qE '(ok|ALARM) +vm-log:' <<<"$OUT" || fail "vm-log check did not run"
  grep -qE '(ok|ALARM) +cache-cap:' <<<"$OUT" || fail "cache-cap check did not run"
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

begin "all clear: exit 0, no notification, one log line per check and a summary"
run
expect_rc 0; expect_all_ran; expect_no_notify; expect_no_out "storage:"
expect_log "ok    disk: 120 GB free"; expect_log "ok    cache-cap: build-cache cap present"
expect_log "all clear"
end

begin "free space under the threshold (stubbed df) alarms"
df_free_gb 40
run
expect_rc 1; expect_all_ran
expect_out "ALARM disk: 40 GB free"; expect_notified "40 GB free"; expect_log "ALARM disk:"
end

begin "the threshold is an env knob"
df_free_gb 120
run ROGO_HOST_CHECK_MIN_FREE_GB=200
expect_rc 1; expect_out "under the 200 GB threshold"
end

begin "a non-numeric threshold alarms and falls back to the default"
df_free_gb 120
run ROGO_HOST_CHECK_MIN_FREE_GB=lots
expect_rc 1; expect_out "ROGO_HOST_CHECK_MIN_FREE_GB='lots' is not a whole number"
expect_out "ok    disk: 120 GB free on $T/home (threshold 60 GB)"
end

begin "df failing alarms, the other checks still run"
stub df 'echo "df: /nowhere: No such file or directory" >&2' 'exit 1'
run
expect_rc 1; expect_all_ran; expect_out "ALARM disk: cannot read free space"
end

begin "no docker on PATH (daemon unavailable) alarms, the disk and log checks still run"
rm -f "$T/bin/docker"
run
expect_rc 1; expect_all_ran
expect_out "ALARM cache-cap: no docker CLI on PATH"
expect_out "ok    disk:"; expect_out "ok    vm-log:"
expect_notified "no docker CLI"
end

begin "a failing docker call alarms with its first output line"
stub docker 'echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?" >&2' 'exit 1'
run
expect_rc 1; expect_all_ran
expect_out "ALARM cache-cap: 'docker buildx inspect' failed (exit 1): Cannot connect to the Docker daemon"
end

begin "a hanging docker call is killed at the timeout, its child (buildx) with it, and alarms"
# The docker CLI runs buildx as a child process: the stub hangs in a child too, so a kill that
# reaches only the parent leaves it behind and fails the case.
stub docker 'sleep 30 &' 'echo $! >"'"$T"'/docker.pid"' 'wait'
start=$SECONDS
run ROGO_HOST_CHECK_DOCKER_TIMEOUT=1
took=$((SECONDS - start))
expect_rc 1; expect_all_ran
expect_out "did not answer in 1s"
[ "$took" -le 8 ] || fail "took ${took}s with a 1s timeout"
if [ -s "$T/docker.pid" ] && kill -0 "$(cat "$T/docker.pid")" 2>/dev/null; then
  fail "the hung docker child outlived the run"; kill -9 "$(cat "$T/docker.pid")" 2>/dev/null
fi
end

begin "build-cache cap missing (no Max Used Space) alarms"
stub docker "$DOCKER_UNCAPPED"
run
expect_rc 1; expect_out "ALARM cache-cap: 'docker buildx inspect' shows no Max Used Space"
end

begin "missing OrbStack log folder alarms (blind check), the others still run"
rm -rf "$T/home/.orbstack"
run
expect_rc 1; expect_all_ran; expect_out "ALARM vm-log: no OrbStack log folder"
expect_out "ok    disk:"; expect_out "ok    cache-cap:"
end

begin "a log folder without vmgr*.log alarms"
rm -f "$T/home/.orbstack/log/vmgr.log"; : >"$T/home/.orbstack/log/gui.log"
run
expect_rc 1; expect_out "ALARM vm-log: no vmgr*.log in"
end

RO_LINE='👾 kernel | [296533.146963] BTRFS info (device vdb1 state E): forced readonly'
RO_LINE2='👾 kernel | [400001.000001] BTRFS info (device vdb1 state E): forced readonly'

begin "forced readonly in a rotated log (vmgr.1.log) alarms once, then the marker suppresses it"
printf 'x\n%s\ny\n' "$RO_LINE" >"$T/home/.orbstack/log/vmgr.1.log"
run
expect_rc 1; expect_out "ALARM vm-log: the OrbStack VM's filesystem went read-only (1 new event(s))"
expect_notified "went read-only"
grep -qxF "$RO_LINE" "$T/state/readonly-seen.txt" 2>/dev/null || fail "line not recorded as seen"
rm -f "$T/notified"
run
expect_rc 0; expect_out "ok    vm-log: no new 'forced readonly' in 2 file(s)"; expect_no_notify
end

begin "rotation moves an event to vmgr.1.log without re-alarming"
printf '%s\n' "$RO_LINE" >>"$T/home/.orbstack/log/vmgr.log"
run
expect_rc 1; expect_out "1 new event(s)"
mv "$T/home/.orbstack/log/vmgr.log" "$T/home/.orbstack/log/vmgr.1.log"
printf 'fresh log\n' >"$T/home/.orbstack/log/vmgr.log"
rm -f "$T/notified"
run
expect_rc 0; expect_no_notify
end

begin "a new event after the marker alarms, the old one does not"
printf '%s\n' "$RO_LINE" >"$T/home/.orbstack/log/vmgr.1.log"
run
printf '%s\n' "$RO_LINE2" >>"$T/home/.orbstack/log/vmgr.log"
rm -f "$T/notified"
run
expect_rc 1; expect_out "(1 new event(s))"; expect_out "[400001.000001]"
end

begin "a gzipped rotated log is read too"
printf '%s\n' "$RO_LINE" | gzip -c >"$T/home/.orbstack/log/vmgr.2.log.gz"
run
expect_rc 1; expect_out "1 new event(s)"
end

begin "a failing notification is logged and changes nothing else"
stub osascript 'echo "execution error: Not authorised to send Apple events (-1743)" >&2' 'exit 1'
df_free_gb 10
stub docker 'exit 1'
run
expect_rc 1; expect_all_ran
expect_out "note  notify: failed (exit 1): execution error"
expect_log "ALARM disk:"; expect_log "ALARM cache-cap:"; expect_log "2 alarm(s)"
end

begin "a hanging notification is bounded too"
stub osascript 'exec sleep 30'
df_free_gb 10
start=$SECONDS
run
expect_rc 1; expect_out "notify: failed (exit 124)"
[ $((SECONDS - start)) -le 25 ] || fail "notification not bounded"
end

begin "--no-notify logs the alarm and posts nothing"
df_free_gb 10
run -- --no-notify
expect_rc 1; expect_no_notify; expect_log "ALARM disk:"
end

begin "--dry-run checks everything, writes nothing, notifies nothing"
df_free_gb 10
printf '%s\n' "$RO_LINE" >"$T/home/.orbstack/log/vmgr.1.log"
rm -rf "$T/state"
run -- --dry-run
expect_rc 1; expect_all_ran; expect_no_notify
[ ! -e "$T/state" ] || fail "dry run created $T/state"
end

begin "the log rotates at its size bound"
head -c 300000 /dev/zero | tr '\0' 'x' >"$T/state/host-check.log"
run ROGO_HOST_CHECK_LOG_MAX_KB=256
expect_rc 0
[ -f "$T/state/host-check.log.1" ] || fail "no host-check.log.1"
[ "$(wc -c <"$T/state/host-check.log")" -lt 4096 ] || fail "log not restarted"
expect_log "all clear"
end

begin "an unwritable state folder alarms, the checks still run"
run ROGO_HOST_CHECK_DIR=/dev/null/host-check
expect_rc 1; expect_all_ran; expect_out "ALARM state: cannot write /dev/null/host-check"
end

begin "an unknown flag is a usage error"
run -- --bogus
expect_rc 2; expect_out "unknown argument: --bogus"
end

# ── storage: the real rogo-storage-check, with mount stubbed ──────────────────────
# The env file is "$T/src/acme/app/_prod/.env" (run's ROGO_STORAGE_ENV_FILE); the drive is a
# temp folder, "$T/drive". df is the host check's stub, so the free line is its numbers.

storage_env() {  # storage_env <line…> — write the case's env file
  mkdir -p "$T/src/acme/app/_prod"
  printf '%s\n' "$@" >"$T/src/acme/app/_prod/.env"
}
drive_box() {  # the drive's own box: a local volume at "$T/drive", marked, with its rogo/ folder
  mkdir -p "$T/drive/rogo"; : >"$T/drive/.rogo-storage-root"
  stub mount "printf '/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)\n'" \
    "printf '/dev/disk7s1 on $T/drive (apfs, local, nodev, nosuid, journaled, noowners)\n'"
  storage_env "PUBLIC_HOST=example" "ROGO_STORAGE_ROOT=$T/drive"
}

begin "storage is silent when the env file sets no ROGO_STORAGE_ROOT"
storage_env "PUBLIC_HOST=example" "ROGO_STORAGE_SERVER_TB=10.77.0.2"
run
expect_rc 0; expect_all_ran; expect_no_out "storage"
expect_out "all clear"
end

begin "storage ok: the drive's own box, marked and writable, one ok line"
drive_box
run
expect_rc 0; expect_all_ran; expect_no_notify
expect_out "ok    storage: drive's own box, marked, writable, 120 GB free of 460 GB at $T/drive"
expect_log "ok    storage:"
[ -d "$T/drive/rogo/acme/app/_prod" ] || fail "no box folder under the share"
[ -z "$(ls -A "$T/drive/rogo/acme/app/_prod")" ] || fail "the probe was left behind"
end

begin "storage alarm: a client whose share is not mounted alarms with the check's fault lines"
mkdir -p "$T/drive/rogo"
stub mount "printf '/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)\n'"
storage_env "ROGO_STORAGE_ROOT=$T/drive" "ROGO_STORAGE_SERVER_TB=10.77.0.2"
run
expect_rc 1; expect_all_ran
expect_out "ALARM storage: mode: $T/drive/rogo is not mounted"
expect_notified "storage: mode:"; expect_log "ALARM storage:"
end

begin "storage under --dry-run runs the check with --dry-run: no probe, nothing written"
drive_box
rm -rf "$T/state"
run -- --dry-run
expect_rc 0; expect_all_ran
expect_out "ok    storage: drive's own box, marked, writable not probed, 120 GB free"
[ ! -e "$T/drive/rogo/acme" ] || fail "dry run wrote under the share"
[ ! -e "$T/state" ] || fail "dry run created $T/state"
end

begin "a hanging storage check is killed at its timeout and alarms, the others still run"
drive_box
# The hung stat runs under the storage check's own `bounded` (10 s), in a process group of its
# own: the host check's kill at 2 s must reach it through that inner `bounded`.
stub stat 'echo $$ >"'"$T"'/stat.pid"' 'exec sleep 30'
run ROGO_HOST_CHECK_STORAGE_TIMEOUT=2
expect_rc 1; expect_all_ran
expect_out "ALARM storage: rogo-storage-check did not answer in 2s"
# Time the storage step alone — from the line before it to its alarm — not the whole run: the
# other checks slow down on a loaded build box. Bounded is 2 s + bounded's 1 s TERM grace; a kill
# that failed to reach the hung stat waits at least the inner 10 s.
storage_secs="$(awk '
  function secs(ts) { split(substr(ts, 12, 8), t, ":"); return t[1] * 3600 + t[2] * 60 + t[3] }
  / storage: / { d = secs($1) - prev; if (d < 0) d += 86400; print d; exit }
  { prev = secs($1) }' <<<"$OUT")"
[ -n "$storage_secs" ] && [ "$storage_secs" -le 7 ] ||
  fail "storage check not bounded (took ${storage_secs:-?}s)"
if [ -s "$T/stat.pid" ] && kill -0 "$(cat "$T/stat.pid")" 2>/dev/null; then
  fail "the hung stat outlived the run"; kill -9 "$(cat "$T/stat.pid")" 2>/dev/null
fi
end

# The default state folder is derived from where the script sits, so these cases run a copy
# inside a fake SOURCE_ROOT without ROGO_HOST_CHECK_DIR.
run_copy() {  # run_copy <checkout dir>
  mkdir -p "$1/scripts/box-janitor" "$1/scripts/storage"
  cp "$SCRIPT" "$HERE/../bounded.sh" "$1/scripts/box-janitor/"
  cp "$HERE/../../storage/rogo-storage-check" "$HERE/../../storage/storage-lib.sh" "$1/scripts/storage/"
  OUT="$(env -i HOME="$T/home" PATH="$T/bin:/usr/bin:/bin" TMPDIR="$T/tmp" \
    "$1/scripts/box-janitor/rogo-host-check" 2>&1)"
  RC=$?
}

begin "the prod checkout's copy keeps its state in _prod/data/host-check"
mkdir -p "$T/root/acme/app/_prod/data" "$T/root/acme/app/_local/data"
run_copy "$T/root/acme/app/_repos/app-prod"
expect_rc 0
[ -f "$T/root/acme/app/_prod/data/host-check/host-check.log" ] || fail "no _prod/data/host-check/host-check.log"
[ ! -e "$T/root/acme/app/_local/data/host-check" ] || fail "wrote local's data"
end

begin "the edit clone's copy keeps its state in _local/data/host-check"
mkdir -p "$T/root/acme/app/_prod/data" "$T/root/acme/app/_local/data"
run_copy "$T/root/acme/app/_repos/app"
expect_rc 0
[ -f "$T/root/acme/app/_local/data/host-check/host-check.log" ] || fail "no _local/data/host-check/host-check.log"
end

begin "the prod checkout's copy reads the storage root from _prod/.env"
mkdir -p "$T/root/acme/app/_prod/data" "$T/drive/rogo"; : >"$T/drive/.rogo-storage-root"
stub mount "printf '/dev/disk7s1 on $T/drive (apfs, local, journaled)\n'"
printf 'ROGO_STORAGE_ROOT=%s\n' "$T/drive" >"$T/root/acme/app/_prod/.env"
run_copy "$T/root/acme/app/_repos/app-prod"
expect_rc 0; expect_out "ok    storage: drive's own box"
[ -d "$T/drive/rogo/acme/app/_prod" ] || fail "the probe did not go under the box's own folder"
end

begin "outside the product layout it alarms instead of guessing, the checks still run"
run_copy "$T/elsewhere/app-prod"
expect_rc 1; expect_all_ran; expect_out "ALARM state: no state folder"
end

begin "an environment without its data folder is never created"
mkdir -p "$T/root/acme/app/_repos"
run_copy "$T/root/acme/app/_repos/app-prod"
expect_rc 1; expect_out "ALARM state: no state folder"
[ ! -e "$T/root/acme/app/_prod" ] || fail "created _prod"
end

printf '\n%d passed, %d failed\n' "$PASS" "$FAIL"
if [ "$FAIL" -gt 0 ]; then printf 'failed: %s\n' "${FAILED[@]}"; exit 1; fi
