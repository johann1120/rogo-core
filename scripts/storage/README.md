# The storage root — reaching the drive from every Mac

```
scripts/storage/rogo-storage-check              # what this box sees of the root, one line per fact
scripts/storage/rogo-storage-check --dry-run    # same, without the write probe: nothing written
scripts/storage/ai.shyfox.rogo.storage-mount.plist   # the mount agent's template (a client box)
scripts/storage/test/run-tests.sh               # the check's tests, every outside command stubbed
```

The storage root is one drive for cold data (`_docs/repo-management.md` R17), Storage01,
direct-attached to mac02. mac02 shares one folder on it, `rogo/`, over SMB to one account,
`rogo-storage`. Every other Mac mounts that share **the way Finder does**: at `/Volumes/rogo`, over
a Thunderbolt cable to mac02 (`10.77.0.2`), with the password Finder saved in the login Keychain.

```
mac02:     ROGO_STORAGE_ROOT=/Volumes/Storage01   the drive, local
             .rogo-storage-root                   the drive's marker
             rogo-admin/registry/                 the admin's image registry
             rogo/                                the shared folder
               .rogo-storage-root                 the share's marker
               <customer>/<product>/_<env>/       a box's own folder, e.g. shyfox/rogo/_prod/
a client:  ROGO_STORAGE_ROOT=/Volumes             macOS's own mount point
             rogo/                                the share, mounted at /Volumes/rogo
```

So `<root>/rogo/<customer>/<product>/_<env>/` is the box's own folder on every box. Two markers,
because an unplugged volume leaves an ordinary writable folder behind at its path: the drive's own
box proves the drive by the root's marker, a client its mount by the share's.

Setting it up is `_docs/deploy.md`: the drive's own box in "The admin — once, not per box", step 1;
a client in "First bring-up (a new box)", step 7a — a cable and its address, **one connect in
Finder** with *Remember this password* ticked, the mount agent, two keys in the env file.

## The mount agent

`ai.shyfox.rogo.storage-mount.plist` runs macOS's own mount at load and every 5 minutes:

```
osascript -e 'mount volume "smb://rogo-storage@10.77.0.2/rogo"'
```

It reads the Keychain item Finder saved, never prompts while that item is good, and does nothing
when the share is already mounted. So the share comes back by itself after a reboot (the boxes log
in automatically), a sleep or a pulled cable. There is no mount script and no fallback link.
Proven 2026-10-21 on mac01 and mac03: unmounted by hand, back within 5 minutes on both.

Three things that do not work, each found the hard way (`_plans/storage-root.md`, Spikes):

- **A Keychain item made by hand** (`security add-internet-password`): macOS's mount asks before
  reading it, and while one exists for the address Finder's *Remember* does not replace it. Only
  Finder's own item works; delete any other first.
- **The mount from an ssh session**: `mount volume` (or `open smb://…`) run over ssh waits on a
  dialog no one sees. The agent runs in the login session (`gui/<uid>`), where it does not.
- **`mount_smbfs` at a path of our choosing**: it never reads the Keychain (`-N` takes a password
  from `nsmb.conf` only), so it needs the password handed to it.

And one that must never be done: **binding the share into a container**. An SMB share bind-mounted
into OrbStack can hang OrbStack itself (orbstack/orbstack#822); on mac03 it did, and only an
OrbStack restart — every stack on the box — cleared it.

## The env file and its keys

`rogo-storage-check` reads the box's env file — `$SOURCE_ROOT/<customer>/<product>/_<env>/.env` of
the checkout it runs from, derived from its own path like the host check's state folder: a
checkout with no `-<env>` suffix is the edit clone, which is local's. `ROGO_STORAGE_ENV_FILE`
overrides it. The file is read **by key name only, never sourced** (`_docs/repo-management.md`
R14).

| Box | Checkout | Env file |
|-----|----------|----------|
| mac02 (the drive's own box) | `rogo-mvp-prod` | `_prod/.env` |
| mac03 | `rogo-mvp-prod` | `_prod/.env` |
| mac01 (local only) | `rogo-mvp`, the edit clone | `_local/.env` — mode 600, holding only the storage keys |

| Key | Meaning |
|-----|---------|
| `ROGO_STORAGE_ROOT` | `/Volumes/Storage01` on mac02, `/Volumes` on a client. Unset: the box has no storage; the check faults `root: unset`, the host check stays silent |
| `ROGO_STORAGE_SERVER_TB` | a client: mac02's Thunderbolt address, `10.77.0.2` — names the link in the check's output |

`ROGO_STORAGE_TIMEOUT` (default `10`) bounds every call the check makes on the root or the mount
(`stat`, `ls`, `df`, `touch`): a stale SMB mount costs seconds, never a hang.

## `rogo-storage-check`

One line per fact, `ok`, `note` or `FAULT`, then a summary:

```
ok    env file: /Users/<you>/_source/shyfox/rogo/_prod/.env
ok    root: /Volumes
ok    mode: client — //rogo-storage@10.77.0.2/rogo mounted at /Volumes/rogo over thunderbolt (10.77.0.2)
ok    marker: /Volumes/rogo/.rogo-storage-root
ok    writable: probe written and removed under /Volumes/rogo/shyfox/rogo/_prod
ok    free: 2876 GB free of 3725 GB on /Volumes/rogo
----- all good: client over thunderbolt (10.77.0.2), marked, writable, 2876 GB free of 3725 GB at /Volumes
```

| Fact | What it says |
|------|--------------|
| `env file` | the file the root came from; a fault when there is none |
| `root` | `ROGO_STORAGE_ROOT`: set, absolute, there |
| `mode` | `drive` — the root is a local volume carrying `.rogo-storage-root`: the drive's own box; or `client` — `<root>/rogo` is an smbfs mount, and over which address. A fault when the share is not mounted, the root is a local volume without its marker, `<root>/rogo` is some other kind of mount, or the root itself is the SMB mount |
| `marker` | the root's marker (drive) or the share's (client); a stat that does not answer is a stale mount |
| `writable` | a probe file written and removed under the box's own folder, `<root>/rogo/<customer>/<product>/_<env>/` (made when missing). `--dry-run`: `writable: not probed` |
| `free` | free and total space where the root lives (GB, as `df -Pk` counts) |

A fault that makes the next facts meaningless ends the list. **Exit:** `0` all good, `1` any fault,
`2` a usage error. `--dry-run` writes nothing anywhere. The host check runs it daily as its
`storage` check (`scripts/box-janitor/README.md`), with `--dry-run` when the host check is dry.

## Changing it

- `shellcheck -x scripts/storage/rogo-storage-check scripts/storage/storage-lib.sh scripts/storage/test/run-tests.sh`
  is clean; keep it so. Bash 3.2 (macOS's `/bin/bash`): the tests run the check under it.
- `storage-lib.sh` holds what the check and the host check's `storage` check share: the env file's
  derivation, a key read by name, the mount table. `bounded` is `scripts/box-janitor/bounded.sh`.
- `scripts/storage/test/run-tests.sh` (in the post-deploy box set, `scripts/test-deploy.sh
  --post-deploy` — macOS only, so not in `pnpm check`) runs each case under `env -i` in a
  temp folder, with `mount` and `df` stubbed on PATH (`stat` and `touch` where a case needs a stale
  or read-only mount). It covers the drive's own box; a client over Thunderbolt; marker absent;
  unmounted; an unmarked local root; no share; read-only; stale; the share mounted at the root;
  `--dry-run` writing nothing; root unset; no env file; the derived env file for the prod checkout,
  the edit clone and a copy outside the layout.
- The check is wrapped in `main "$@"` like `scripts/deploy`: it lives in a checkout git rewrites.
