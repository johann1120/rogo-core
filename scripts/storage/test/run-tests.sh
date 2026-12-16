#!/usr/bin/env bash
# Tests for rogo-storage-check, with every outside command stubbed.
#
#   scripts/storage/test/run-tests.sh
#
# Each case runs the check under `env -i` in its own temp folder: PATH is the case's stub folder
# plus /usr/bin:/bin, where `mount` is not (it lives in /sbin), so the mount table is the case's.
# `df` is always stubbed too: no real disk is measured. The
# root is a temp folder, `$T/vol`; the env file is `$T/src/acme/app/_prod/.env`, so the box's own
# folder is `acme/app/_prod`. The stubs keep a fake mount table in `$T/mounts` that `mount`
# prints. Every stub call is recorded in `$T/calls`. Exit 0 when every case passes.

# shellcheck disable=SC2016 # a stub's body is single-quoted on purpose: it expands in the stub
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
CHECK_SCRIPT="$HERE/../rogo-storage-check"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/rogo-storage-test.XXXXXX")"
trap 'rm -rf "$TMP_ROOT"' EXIT
# The scripts resolve their own path (readlink -f), so the case folders are named physically too:
# macOS's TMPDIR is under /var, a link to /private/var.
TMP_ROOT="$(cd "$TMP_ROOT" && pwd -P)"

PASS=0
FAIL=0
FAILED=()
T=""        # the current case's folder
OUT=""      # the last run's stdout + stderr
RC=0        # the last run's exit status
CASE=""
CASE_OK=1

TB=10.77.0.2

# ── fixture ────────────────────────────────────────────────────────────────────

stub() {  # stub <name> <body…> — a bash script on the case's PATH
  local name="$1"; shift
  { printf '#!/bin/bash\n'; printf '%s\n' "$@"; } >"$T/bin/$name"
  chmod 755 "$T/bin/$name"
}

mounted_over() {  # mounted_over <address> — the share already mounted at $T/vol/rogo, marked
  printf '//rogo-storage@%s/rogo on %s (smbfs, nodev, nosuid, mounted by test)\n' "$1" "$T/vol/rogo" >>"$T/mounts"
  : >"$T/vol/rogo/.rogo-storage-root"
}
drive_box() {  # the drive's own box: $T/vol a local volume, marked, with its rogo/ folder
  printf '/dev/disk7s1 on %s (apfs, local, nodev, nosuid, journaled, noowners)\n' "$T/vol" >>"$T/mounts"
  : >"$T/vol/.rogo-storage-root"
}
env_file() {  # env_file <line…> — replace the case's env file
  printf '%s\n' "$@" >"$T/src/acme/app/_prod/.env"
}

begin() {
  CASE="$1"; CASE_OK=1
  T="$TMP_ROOT/case$((PASS + FAIL + 1))"
  mkdir -p "$T/bin" "$T/tmp" "$T/vol/rogo" "$T/src/acme/app/_prod/data"
  # Defaults: a client box, the share not mounted, both addresses answering, the share marked.
  printf '/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)\n' >"$T/mounts"
  : >"$T/calls"
  : >"$T/share-marked"
  env_file "PUBLIC_HOST=example.test" "ROGO_STORAGE_ROOT=$T/vol" \
    "ROGO_STORAGE_SERVER_TB=$TB"
  stub mount 'echo "mount $*" >>"'"$T"'/calls"' 'cat "'"$T"'/mounts"'
  # df -Pk: 4000 GiB total, 1200 GiB free.
  stub df 'echo "df $*" >>"'"$T"'/calls"' \
    "printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\n'" \
    "printf '//rogo-storage@$TB/rogo 4194304000 2936012800 1258291200 70%% $T/vol/rogo\n'"
}

# A stale mount: while $T/stale exists, a stat under the mount point never answers.
stale_mount() {
  : >"$T/stale"
  stub stat 'case "$*" in *"'"$T"'/vol/rogo"*) [ -e "'"$T"'/stale" ] && exec sleep 30 ;; esac' \
    'exec /usr/bin/stat "$@"'
}

# run <script> [VAR=value …] [-- flags…]
run() {
  local script="$1" envs=(); shift
  while [ $# -gt 0 ] && [ "$1" != "--" ]; do envs+=("$1"); shift; done
  [ "${1:-}" = "--" ] && shift
  OUT="$(env -i HOME="$T" PATH="$T/bin:/usr/bin:/bin" TMPDIR="$T/tmp" \
    ROGO_STORAGE_ENV_FILE="$T/src/acme/app/_prod/.env" ${envs[@]+"${envs[@]}"} \
    "$script" "$@" 2>&1)"
  RC=$?
}
run_check() { run "$CHECK_SCRIPT" "$@"; }


# Every path under the case's folder with its mtime to the nanosecond, the temp folder aside:
# a run that writes nothing leaves it identical (a probe written and removed still moves its
# folder's mtime).
snapshot() {
  find "$T" -path "$T/tmp" -prune -o -path "$T/calls" -prune -o -print0 |
    xargs -0 /usr/bin/stat -f '%N %Fm %z' | sort
}

fail() { CASE_OK=0; printf '    FAIL: %s\n' "$*"; }
expect_rc()       { [ "$RC" -eq "$1" ] || fail "exit $RC, wanted $1"; }
expect_out()      { grep -qF -- "$1" <<<"$OUT" || fail "output lacks: $1"; }
expect_no_out()   { ! grep -qF -- "$1" <<<"$OUT" || fail "output has: $1"; }
expect_called()   { grep -qF -- "$1" "$T/calls" || fail "not called: $1"; }
expect_not_called() { ! grep -qF -- "$1" "$T/calls" || fail "called: $(grep -m 1 -F -- "$1" "$T/calls")"; }
expect_mounted()  { grep -qF -- "$1 on $T/vol/rogo (smbfs" "$T/mounts" || fail "not mounted from $1"; }
expect_unmounted() { ! grep -qF " on $T/vol/rogo (" "$T/mounts" || fail "still mounted: $(grep -F " on $T/vol/rogo (" "$T/mounts")"; }

end() {
  if [ "$CASE_OK" -eq 1 ]; then
    PASS=$((PASS + 1)); printf 'ok   %s\n' "$CASE"
  else
    FAIL=$((FAIL + 1)); FAILED+=("$CASE"); printf 'FAIL %s\n' "$CASE"
    printf '%s\n' "$OUT" | sed 's/^/    | /'
    sed 's/^/    calls: /' "$T/calls"
  fi
}

# ── rogo-storage-check ─────────────────────────────────────────────────────────

begin "check: the drive's own box — every fact ok, the probe written and removed"
drive_box
run_check
expect_rc 0
expect_out "ok    env file: $T/src/acme/app/_prod/.env"
expect_out "ok    root: $T/vol"
expect_out "ok    mode: drive — $T/vol is a local apfs volume (mounted at $T/vol): this is the drive's own box"
expect_out "ok    marker: $T/vol/.rogo-storage-root"
expect_out "ok    writable: probe written and removed under $T/vol/rogo/acme/app/_prod"
expect_out "ok    free: 1200 GB free of 4000 GB on $T/vol"
expect_out "----- all good: drive's own box, marked, writable, 1200 GB free of 4000 GB at $T/vol"
[ -z "$(ls -A "$T/vol/rogo/acme/app/_prod")" ] || fail "the probe was left behind"
expect_not_called "nc"
end

begin "check: a client over Thunderbolt — ok, naming the link"
mounted_over "$TB"
run_check
expect_rc 0
expect_out "ok    mode: client — //rogo-storage@$TB/rogo mounted at $T/vol/rogo over thunderbolt ($TB)"
expect_out "ok    marker: $T/vol/rogo/.rogo-storage-root"
expect_out "ok    writable: probe written and removed under $T/vol/rogo/acme/app/_prod"
expect_out "----- all good: client over thunderbolt ($TB), marked, writable, 1200 GB free of 4000 GB"
end

begin "check: the share's marker absent — a fault"
mounted_over "$TB"; rm -f "$T/vol/rogo/.rogo-storage-root"
run_check
expect_rc 1
expect_out "FAULT marker: $T/vol/rogo/.rogo-storage-root is absent"
expect_out "----- 1 fault(s)"
end

begin "check: the share not mounted — a fault naming the mount agent"
run_check
expect_rc 1
expect_out "FAULT mode: $T/vol/rogo is not mounted"; expect_out "ai.shyfox.rogo.storage-mount"
end

begin "check: a local volume at the root without its marker — a fault naming the missing marker"
printf '/dev/disk7s1 on %s (apfs, local, journaled)\n' "$T/vol" >>"$T/mounts"
run_check
expect_rc 1
expect_out "FAULT mode: $T/vol is a local apfs volume without $T/vol/.rogo-storage-root"
end

begin "check: no mount point and no drive — a fault naming both readings"
rmdir "$T/vol/rogo"
run_check
expect_rc 1
expect_out "FAULT mode: no $T/vol/rogo, and $T/vol/.rogo-storage-root is absent"
end

begin "check: read-only (the probe cannot be written) — a fault, free space still reported"
mounted_over "$TB"
stub touch 'echo "touch: $1: Read-only file system" >&2' 'exit 1'
run_check
expect_rc 1
expect_out "FAULT writable: cannot write $T/vol/rogo/acme/app/_prod/.rogo-storage-probe."
expect_out "Read-only file system"
expect_out "ok    free: 1200 GB free"
end

begin "check: a stale mount — the marker's stat is bounded and a fault"
mounted_over "$TB"
stale_mount
start=$SECONDS
run_check ROGO_STORAGE_TIMEOUT=1
expect_rc 1
expect_out "FAULT marker: $T/vol/rogo/.rogo-storage-root did not answer stat in 1s — the mount is stale"
[ $((SECONDS - start)) -le 8 ] || fail "not bounded"
end

begin "check: the root itself an smbfs mount (the share at the root) — a fault"
printf '//rogo-storage@%s/rogo on %s (smbfs, nodev, nosuid)\n' "$TB" "$T/vol" >>"$T/mounts"
: >"$T/vol/.rogo-storage-root"
run_check
expect_rc 1
expect_out "FAULT mode: $T/vol is itself a smbfs mount"
end

begin "check: --dry-run writes nothing — the probe is not run and the tree is unchanged"
mounted_over "$TB"
before="$(snapshot)"
run_check -- --dry-run
expect_rc 0
expect_out "note  writable: not probed (--dry-run)"
expect_out "----- all good: client over thunderbolt ($TB), marked, writable not probed"
[ "$before" = "$(snapshot)" ] || fail "the dry run changed the tree"
[ ! -e "$T/vol/rogo/acme" ] || fail "the dry run made the box folder"
end

begin "check: the env file setting no root — root unset, a fault"
env_file "PUBLIC_HOST=example.test"
run_check
expect_rc 1
expect_out "FAULT root: unset — $T/src/acme/app/_prod/.env sets no ROGO_STORAGE_ROOT"
end

begin "check: no env file — said, and the root unset"
rm -f "$T/src/acme/app/_prod/.env"
run_check
expect_rc 1
expect_out "FAULT env file: $T/src/acme/app/_prod/.env does not exist"
expect_out "FAULT root: unset"
end

begin "check: an unknown flag is a usage error"
run_check -- --bogus
expect_rc 2; expect_out "unknown argument: --bogus"
end

# The env file is derived from where the script sits, so these cases run copies inside a fake
# SOURCE_ROOT without ROGO_STORAGE_ENV_FILE.
run_copy() {  # run_copy <checkout dir> <script name> [flags…]
  local checkout="$1" name="$2"; shift 2
  mkdir -p "$checkout/scripts/storage" "$checkout/scripts/box-janitor"
  cp "$CHECK_SCRIPT" "$HERE/../storage-lib.sh" "$checkout/scripts/storage/"
  cp "$HERE/../../box-janitor/bounded.sh" "$checkout/scripts/box-janitor/"
  OUT="$(env -i HOME="$T" PATH="$T/bin:/usr/bin:/bin" TMPDIR="$T/tmp" \
    "$checkout/scripts/storage/$name" "$@" 2>&1)"
  RC=$?
}

begin "the prod checkout's copy reads _prod/.env"
mkdir -p "$T/root/acme/app/_prod/data" "$T/root/acme/app/_local"
cp "$T/src/acme/app/_prod/.env" "$T/root/acme/app/_prod/.env"
mounted_over "$TB"
run_copy "$T/root/acme/app/_repos/app-prod" rogo-storage-check
expect_rc 0
expect_out "ok    env file: $T/root/acme/app/_prod/.env"
end

begin "the edit clone's copy reads _local/.env"
mkdir -p "$T/root/acme/app/_local"
run_copy "$T/root/acme/app/_repos/app" rogo-storage-check
expect_rc 1
expect_out "FAULT env file: $T/root/acme/app/_local/.env does not exist"
end

begin "outside the product layout the check asks for ROGO_STORAGE_ENV_FILE instead of guessing"
run_copy "$T/elsewhere/app-prod" rogo-storage-check
expect_rc 1
expect_out "set ROGO_STORAGE_ENV_FILE"
end

printf '\n%d passed, %d failed\n' "$PASS" "$FAIL"
if [ "$FAIL" -gt 0 ]; then printf 'failed: %s\n' "${FAILED[@]}"; exit 1; fi
