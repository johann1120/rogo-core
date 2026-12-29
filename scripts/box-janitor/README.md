# `rogo-host-check` — the box's early warning for a full disk

```
scripts/box-janitor/rogo-host-check              # run the checks, notify on an alarm
scripts/box-janitor/rogo-host-check --dry-run    # same checks, print only: no notification, nothing written
scripts/box-janitor/test/run-tests.sh            # its tests, every outside command stubbed
```

Every stack on the box — local, develop, prod, e2e and CR previews — runs in one OrbStack VM. On
2026-10-13 the VM's btrfs hit ENOSPC and went `forced readonly`, and prod stopped with everything
else. This script is the part of the box janitor (`_plans/box-disk-maintenance.md`, Phase 7) that
runs **on the host**, hourly, from the host's scheduler: it watches what a container cannot see. The
Docker cleanup is the janitor sidecar's (`docker/janitor/janitor.sh`, the `rogo-box` stack's `janitor`
service; `_docs/environments.md`, "The janitor sidecar"), never this script's.

It removes nothing, never prunes the build cache, and never blocks a build or a deploy. It only
raises an alarm. On a box whose env file names the storage root it also watches that
(`scripts/storage/README.md`).

## What it checks

Four checks, each independent of the others — `storage` only on a box whose env file sets the
storage root (below). A dead, hung or read-only Docker daemon is itself an alarm, and the disk, log
and storage checks still run.

| Check | Alarms when | What to do |
|-------|-------------|------------|
| `disk` | free space on the volume holding OrbStack's data (`$HOME`) is under the threshold (60 GB) | free space on the Mac before the VM's disk image cannot grow |
| `vm-log` | a `forced readonly` line in `~/.orbstack/log/vmgr*.log` (rotated `vmgr.1.log` and any `.gz` included) that has not alarmed before; also when the log folder or every `vmgr*.log` is missing — the check is blind then | the VM is read-only: free space on the Mac, then `orb restart docker` and bring the stacks back (`_docs/environments.md`) |
| `cache-cap` | `docker buildx inspect` prints no `Max Used Space` — the build-cache cap in `~/.orbstack/config/docker.json` is missing or not applied; also when there is no `docker` on PATH, the call fails, or it does not answer within 30 s | restore the cap in `docker.json` (`_docs/deploy.md`, First bring-up step 4); a hung daemon is a sick VM — see `vm-log` |
| `storage` | `scripts/storage/rogo-storage-check` prints a `FAULT` line — the root unset or not there, the share not mounted, the marker absent, the probe not writable, free space unreadable; the alarm carries every fault line, `; `-joined. Also when the check fails without one, or does not answer within 120 s. **Silent** — no line at all — where the env file does not set `ROGO_STORAGE_ROOT` (or there is none) | what the fault line says; `scripts/storage/README.md` has the check, the mount agent and how to install them |

A `forced readonly` line alarms **once**: every line reported is kept in the state folder
(`readonly-seen.txt`, the last 500), and rotation moves a line from `vmgr.log` to `vmgr.1.log`
without changing it. The kernel's uptime stamp at the start of the line makes each event's line
its own.

An **alarm** is a macOS notification (one per alarm, posted with `osascript`) plus an `ALARM` line
in the log. A notification that fails or hangs is logged as a `note` and changes nothing else.

Every run, alarm or not, appends one line per check and a summary to the log, so an unattended run
can be seen to have happened:

```
2026-10-14T09:00:01-0400 ok    disk: 124 GB free on /Users/<you> (threshold 60 GB)
2026-10-14T09:00:02-0400 ALARM vm-log: the OrbStack VM's filesystem went read-only (1 new event(s)) — …
2026-10-14T09:00:03-0400 ALARM cache-cap: 'docker buildx inspect' shows no Max Used Space — …
2026-10-14T09:00:04-0400 ok    storage: client over thunderbolt (10.77.0.2), marked, writable, 1200 GB free of 4000 GB at /Volumes/Storage01
2026-10-14T09:00:04-0400 ----- 2 alarm(s)
```

**Exit:** `0` all clear, `1` an alarm fired, `2` a usage error.

## Flags and settings

| Flag | Effect |
|------|--------|
| `--no-notify` | log and print alarms, post no notification |
| `--dry-run` | run every check and print the results; post nothing and write nothing (no log line, the `vm-log` marker is not advanced, and `storage` runs `rogo-storage-check --dry-run`, which writes no probe) |

The scheduler's environment carries the knobs; all are optional. The host check is a host script
and cannot read Rogo's settings registry, so its threshold is an env value, like the janitor
sidecar's knobs (plan, "Settings", decided 2026-10-14).

| Variable | Default | Meaning |
|----------|---------|---------|
| `ROGO_HOST_CHECK_MIN_FREE_GB` | `60` | alarm below this many GB free |
| `ROGO_HOST_CHECK_DISK_PATH` | `$HOME` | a path on the volume holding OrbStack's data |
| `ROGO_HOST_CHECK_ORB_LOG_DIR` | `$HOME/.orbstack/log` | OrbStack's log folder |
| `ROGO_HOST_CHECK_DOCKER_TIMEOUT` | `30` | seconds a docker call may take before it is killed (with its children) |
| `ROGO_HOST_CHECK_DIR` | derived, below | state and log folder |
| `ROGO_HOST_CHECK_LOG_MAX_KB` | `256` | log size past which it becomes `host-check.log.1` |
| `ROGO_HOST_CHECK_STORAGE_TIMEOUT` | `120` | seconds `rogo-storage-check` may take before it is killed (with its children) |
| `ROGO_STORAGE_ENV_FILE` | derived, below | the env file naming the storage root; passed on to `rogo-storage-check` |

A knob that is not a whole number is an alarm, and its default is used.

## Where its state lives

`$SOURCE_ROOT/<customer>/<product>/_<env>/data/host-check/`, derived from the script's own path the
way `scripts/deploy` derives `SOURCE_ROOT`: the file is
`<product>/_repos/<repo>-<env>/scripts/box-janitor/rogo-host-check`, and a checkout with no `-<env>`
suffix is the edit clone, which is local's. The scheduler runs the **prod checkout's** copy, so the
box's record is `_prod/data/host-check/`:

| File | What |
|------|------|
| `host-check.log` | one line per check per run; rotated to `host-check.log.1` past 256 KB, so at most ~512 KB |
| `readonly-seen.txt` | the `forced readonly` lines already reported, the newest 500 |

It never creates an environment: when the script is not in that layout, or `_<env>/data` does not
exist, the run alarms (`state: no state folder`) and still runs every check. `ROGO_HOST_CHECK_DIR`
overrides the derivation.

The edit clone's copy keeps its own record under `_local/data/host-check/`, so a run there does not
advance prod's marker. For an attended look from the edit clone use `--dry-run`.

## The env file it reads

`storage` reads one key, `ROGO_STORAGE_ROOT`, from the box's env file — `$SOURCE_ROOT/<customer>/<product>/_<env>/.env`
of this checkout's environment, derived from the script's path exactly as its state folder is (the
prod checkout's copy reads `_prod/.env`, the edit clone's `_local/.env`). It is read by key name,
never sourced (`_docs/repo-management.md` R14): the file is the environment's secrets too. The
derivation is the storage scripts' own (`scripts/storage/storage-lib.sh`), so the host check and
`rogo-storage-check` read the same file; `ROGO_STORAGE_ENV_FILE` overrides both. No file, or a file
without the key, and the check prints nothing.

## Installing it on the box

Not done by any script — the operator installs it once per box, after one attended run. It is
step 15 of the box's bring-up (`_docs/deploy.md`, "First bring-up"), after the first prod deploy:
it runs the prod checkout's copy and keeps its record in `_prod/data/`.

1. **Look first.** From the prod checkout, `scripts/box-janitor/rogo-host-check --dry-run`, and read
   every line. On a box that has already had a `forced readonly`, `vm-log` alarms until the first
   real run records it; `cache-cap` alarms until the build-cache cap is in `docker.json` (`_docs/deploy.md`, First
   bring-up step 4).

2. **Write the launchd agent**, `~/Library/LaunchAgents/ai.shyfox.rogo.host-check.plist` — every hour
   (a run missed while the Mac sleeps runs on wake), from the tracked template. From the prod
   checkout:

   ```sh
   SOURCE_ROOT=<the box's source root>    # an absolute path: launchd expands neither ~ nor variables
   mkdir -p ~/Library/LaunchAgents        # a fresh Mac has no such folder
   sed "s|@SOURCE_ROOT@|$SOURCE_ROOT|g" scripts/box-janitor/ai.shyfox.rogo.host-check.plist \
     > ~/Library/LaunchAgents/ai.shyfox.rogo.host-check.plist
   plutil -lint ~/Library/LaunchAgents/ai.shyfox.rogo.host-check.plist
   ```

   Without the `mkdir`, on a Mac that has never had a launch agent the `sed … >` fails with "no
   such file or directory", and the `launchctl bootstrap` below then fails with
   `5: Input/output error` — there is no plist to load.

   The template (`scripts/box-janitor/ai.shyfox.rogo.host-check.plist`) is the one source of the
   job — change it there and re-install. It sets launchd's `PATH` to `/usr/local/bin`,
   `/opt/homebrew/bin` and the system folders: without it every run alarms
   `cache-cap: no docker CLI on PATH`. `command -v docker` must print a path in one of them
   (OrbStack's CLI is `/usr/local/bin/docker`).

3. **Load it and run it once now**, in the same shell (`$SOURCE_ROOT` from step 2):

   ```bash
   mkdir -p "$SOURCE_ROOT/shyfox/rogo-core/_prod/data/host-check"   # launchd opens StandardErrorPath before the script runs
   launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.shyfox.rogo.host-check.plist
   launchctl kickstart -p gui/$(id -u)/ai.shyfox.rogo.host-check
   tail -n 5 "$SOURCE_ROOT/shyfox/rogo-core/_prod/data/host-check/host-check.log"
   ```

   `launchctl bootstrap` also answers `5: Input/output error` when the job is **already loaded** —
   a re-install is `launchctl bootout gui/$(id -u)/ai.shyfox.rogo.host-check` first, then step 2
   and this step again. A failure to start the script lands in
   `_prod/data/host-check/launchd.err`.

   The first notification from a launchd job is posted as **Script Editor**: allow it in System
   Settings → Notifications → Script Editor, or the alarms reach the log only.

4. **Check it fires:** `ROGO_HOST_CHECK_MIN_FREE_GB=10000 scripts/box-janitor/rogo-host-check --no-notify`
   (threshold above free space) alarms `disk` and exits 1; drop `--no-notify` to see the
   notification. An hour later, the log has the scheduled run's lines.

To remove it: `launchctl bootout gui/$(id -u)/ai.shyfox.rogo.host-check`, then delete the plist.

`launchctl print gui/$(id -u)/ai.shyfox.rogo.host-check` shows its last exit status (`1` means an
alarm fired, not that the job broke).

## The exception to R13 and R16

`_docs/repo-management.md` R13 keeps everything of Rogo's under `SOURCE_ROOT`, and R16 keeps the
box's name and paths out of the repo. The launchd agent is one of the box-level items R13 allows
outside `SOURCE_ROOT` — the whole list, with why each lives where it does, is `_docs/deploy.md`,
"Box state vs repo state" — and, like the `~/bin` wrappers (R15), it is the box's own file and may
name the box's literal root. The script in the repo names no box; it derives every path. Nothing
else depends on the job: without it the box loses only this hourly alarm.

## Changing it

- `shellcheck -x scripts/box-janitor/rogo-host-check scripts/box-janitor/bounded.sh scripts/box-janitor/test/run-tests.sh`
  is clean; keep it so.
- `bounded` (run a command for at most N seconds, its whole process group killed on expiry) is
  defined once, in `bounded.sh` beside the script, and sourced by it and by the storage scripts.
- `scripts/box-janitor/test/run-tests.sh` runs each case under `env -i` in a temp folder, with
  `docker`, `df` and `osascript` stubbed on PATH (and `mount`, `stat` in the storage cases) — no real daemon, notification, disk or mount is touched.
  It covers: all clear; free space under the threshold and the threshold knob; a bad knob; `df`
  failing; no docker on PATH; a failing and a hanging docker call (the hung child is killed too);
  the cap missing; a missing log folder and a folder without `vmgr*.log`; a `forced readonly` in a
  rotated and a gzipped log; the marker suppressing a repeat and passing a new event; a failing
  and a hanging notification; `--no-notify`, `--dry-run`; the log's size bound; an unwritable
  state folder; the derived state folder for the prod checkout, the edit clone, and a copy
  outside the layout; and `storage` — silent where the env file sets no root, ok on the drive's own
  box (the real `rogo-storage-check`, `mount` stubbed), an alarm carrying the check's fault, `--dry-run`
  passed on (no probe written), a hung check killed at its timeout with the stat it waits on, and
  the prod checkout's copy reading `_prod/.env`.
- The script is wrapped in `main "$@"` like `scripts/deploy`: it lives in a checkout git rewrites.
