# Repo management — specification

How a repository is laid out on a box and configured for each environment, local through
prod. Normative: MUST / NEVER are requirements, everything else is explanation.

Design: `_plans/repo-managment/{folder-structure,sdlc,requirements}.md`. Deploy runbook:
`_docs/deploy.md`. Which stack is which: `_docs/environments.md`.

## 1. Terms

| Term | Meaning |
|---|---|
| **box** | one machine. Holds one `SOURCE_ROOT`. |
| **`SOURCE_ROOT`** | the one directory under which every product on the box lives. Its value is the box's (R1) and is written nowhere else. |
| **product** | `<customer>/<product>` — a folder under `SOURCE_ROOT`. The whole address of a deployable. |
| **repo** | one git repository of a product. |
| **edit repo** | `_repos/<repo>/` — the clone a person works in. |
| **rogo clone** | `_repos/<repo>.git/` — Rogo's own bare clone of origin. |
| **worktrees** | `_repos/<repo>-worktrees/` — one folder per change request, off the rogo clone. |
| **deploy checkout** | `_repos/<repo>-<env>/` — a full checkout, detached at the deployed SHA. |
| **environment** | `local`, `develop`, `prod` (and `e2e`, self-contained). Each has `_<env>/`. |
| **`DATA_DIR`** | one environment's runtime state: `_<env>/data/`. |
| **storage root** | `ROGO_STORAGE_ROOT` — one drive for cold data, outside `SOURCE_ROOT`: the drive itself (`/Volumes/Storage01`) on the box it is attached to; `/Volumes` on every other, where macOS mounts the drive's share at `/Volumes/rogo`. Either way the share is `<root>/rogo`. Optional; proven by its marker, `.rogo-storage-root` (R17). |
| **governed** | Rogo runs change requests against the repo. Verified by the **preview**. |
| **deployed** | this box runs the repo's app in an environment, from a built SHA. |
| **preview** | a CR's own worktree, started on its own port for the life of that CR. Per change request, not per environment — `_rogo/deploy.yaml`, never the deployer. |

A repo is governed, deployed, or both. They are independent.

## 1a. The setups

Governed and deployed being independent is not a technicality — it is the choice you make
first, and it decides how much of this document applies. Two shapes cover every repo here, and
a third (C, below the table) is B run by hand:

| | **A — governed and deployed** | **B — governed only** |
|---|---|---|
| Today | `shyfox/rogo` (rogo-mvp, governed by prod alone — local and develop are where it is changed by hand) | `shyfox/rogo-mvp-test` (the rig, the only repo local and develop govern); `ncr/nexus` (three NCR repos, governed by prod) |
| What Rogo does | change requests ending at the pushed feature branch (an ssh-alias origin, §7.1) — the operator takes it from there | change requests, PRs into `develop` — or, for an ssh-alias origin (§7.1), the feature branch pushed and no PR |
| How a change is verified | the preview where the repo has one (rogo-mvp has none) — then the deployed environment | **the preview, and that is the end of it** |
| Where a change stops | the pushed branch; merged by the operator, released to prod from `main` | merged to `develop` |
| Branches on origin | `develop` **and** `main` | `develop` — `main` is dead weight |
| `_repos/<repo>-<env>/` | one per deployed environment | **none** |
| `_<env>/.env` | one per deployed environment | **none** |
| `_rogo/deploy.sh` | required | **not needed** |
| `_rogo/deploy.yaml` | for previews and its `afterMerge` command, optional (rogo-mvp has none) | for previews and its `afterMerge` command — the only runtime it has |
| `setup-repo --envs` | `local,develop,prod` | `local` |
| Sections that apply | all of them | §7.1–§7.3, plus §7.6's unmarked rows. Nothing from §7.4, §7.5 or §8 |

**B is the default for a repo we work ON rather than ship.** A change request is verified by
its **preview** — Rogo starts the app straight from the CR's worktree, on its own port
(§7.2.8) — and that is a per-CR runtime, not an environment. Nothing is built, checked out or
recorded, so none of the deploy machinery is involved. Reach for A only when this box actually
has to *run* the repo's app for someone.

Two things hold in **every** shape, and are the usual mistakes:

- **All three `_local/ _develop/ _prod/` still exist** (R6). B leaves `_develop/` and `_prod/`
  empty — no `.env`, no checkout — but they are there, because a product folder that varies in
  shape has to be inspected instead of known.
- **`develop` is the default branch either way.** It is what CRs branch from, what PRs target,
  and where Rogo reads `_rogo/` from. `main` exists in A only because prod deploys it (R8).

A repo can move from B to A later: add the branch, the checkouts, the `.env` files and
`deploy.sh`. Nothing done under B has to be undone.

**C — governed only, run from its edit clone.** A companion service of the product it sits in.
Rogo governs it exactly as B (`setup-repo --envs local`, no `_repos/<repo>-<env>`, no
`_<env>/.env`), and the operator also runs it, from its edit clone, with `docker compose`.
`rogo-deploy` never deploys it: a `_repos/<repo>-<env>` whose repo has a
`_<env>/services/<repo>/` is never the deployer's checkout (R7). Its runtime — the env file its
containers read and its state — lives in `_<env>/services/<repo>/` (§2), never in the clone and
never under a path a Rogo stack mounts (R11). Today: `shyfox/rogo`'s `rogo-analyst`, `rogo-bots`
and `rogo-admin`, beside rogo-mvp (A).

rogo-admin differs in one way: it runs from a checkout at a tag, `_repos/rogo-admin-prod`, not
from its edit clone, and its runtime is `_prod/services/rogo-admin/` (`.env`, `data/`, and
`builds/`, its build folder). That checkout MUST NOT be under any path a Rogo stack binds (R11):
it holds the key that deploys prod. So no Rogo stack on its box binds `shyfox/rogo/_repos`
whole — each binds only the repos it governs (§6).

## 2. The tree

Every product folder has the same shape: `_repos/` and the three environment folders.
All four exist from the day the product folder is made (§7.1), whether or not anything is
deployed yet. What varies per product is what is *inside* them.

```
$SOURCE_ROOT/
└── <customer>/<product>/
    ├── _repos/                       repositories and their worktrees — nothing else
    │   ├── <repo>/                   edit repo (+ its .env = local's)   person, git clone
    │   ├── <repo>.git/               rogo clone                          Rogo, on the first CR      [governed]
    │   ├── <repo>-worktrees/         CR worktrees                        Rogo, on the first CR      [governed]
    │   │   ├── cr-<n>-<slug>/        Rogo's, branch feature/cr-<n>-<slug>
    │   │   └── cr-<n>-<slug>-<dev>/  a person's, branch dev/<dev>/cr-<n>-<slug>
    │   ├── <repo>-develop/           develop's deploy checkout           person, git clone          [A only]
    │   ├── <repo>-prod/              prod's deploy checkout              person, git clone          [A only]
    │   └── <repo>-<name>/            a named instance's deploy checkout  person, git clone          [A only, named]
    ├── _local/                       local environment                   person, §7.1
    │   ├── .env                      the storage root's keys alone, 600 — a box that deploys no environment (R17)
    │   ├── <repo>/.env               the repo's env file, 600 — the ONLY one edited  setup-repo, you fill  [governed]
    │   ├── services/<repo>/          a service the operator runs         person                     [C only]
    │   │   ├── .env                  every key its containers read, 600
    │   │   ├── data/                 its state — bound by its own compose, no Rogo container's
    │   │   └── builds/               its build folder, when it builds (the admin's)
    │   ├── data/                     DATA_DIR
    │   ├── admin/                    the admin's deployment snapshot     the admin's agent          [Rogo's own product]
    │   └── backups/                  (+ backups/<repo>/: clone env files setup-repo replaced)
    ├── _develop/                     develop environment                 person, §7.1
    │   ├── .env                      env + secrets, mode 600                                       [A only]
    │   ├── mounts.yml                per-product _repos binds — Rogo's own product only
    │   ├── data/                     DATA_DIR
    │   ├── admin/                    the admin's deployment snapshot     recipe makes; admin's agent writes [Rogo's own product]
    │   ├── backups/                  pre-deploy dumps                    deployer                  [A only]
    │   └── builds/<sha>/             the tree each deploy was built from deployer                  [A only]
    ├── _prod/                        prod environment — same shape as _develop
    └── _<name>/                      a named instance, e.g. _prod-2 — same shape as _prod        [named]
```

`_repos/` plus `_local/`, `_develop/`, `_prod/` — and, only as named instances, `_<name>/`
folders. Nothing else at that level.

**`[named]` marks a named instance** (`_plans/deploy-instances.md` 1.3). An instance is one
deployed environment of the product, named by its folder. `prod` and `develop` are the two
every product has. A **named instance** is another one, such as `_prod-2/`: a second
production instance on the same machine or on another one. Its `.env` says what it is:

- `ROGO_ENV=prod` makes it a production instance. A prod-role folder not named `prod` MUST also
  set its own `ROGO_PROJECT` (never `rogo`, prod's) and every one of the eleven `PROD_*_PORT`
  keys (`.env.prod.example`), or Rogo's recipe refuses it and names each key it lacks. A
  default would compose it into `_prod`'s project or onto `_prod`'s ports. Its origins and its
  Loki URL are derived from those ports.
- A develop-role folder MUST be `_develop`. `docker-compose.develop.yml` fixes its ports and the
  service names it publishes on local's network, so the recipe refuses `ROGO_ENV=develop`
  anywhere else.
- Its name follows the admin's instance shape, `^[a-z][a-z0-9-]{0,30}$`, which the deployer
  checks. Its checkout is `_repos/<repo>-<name>`. A checkout whose name ends in a LONGER
  instance's name (`<repo>-eu-prod` beside `_eu-prod/`) belongs to that instance, never to
  `prod`. The deployer, `setup-repo` and `rogo-release` all apply that rule.
- Its own `data/`, `backups/`, `builds/`, `admin/`, `.env` and compose project: nothing is shared
  with `_prod` but the box's Docker daemon (and with it the image store, which the prune keeps
  for every instance's recorded SHAs).

`_local/`, `_develop/` and `_prod/` keep exactly the layout above.

**`[A only]` marks what exists when the repo is DEPLOYED by this box (§1a).** A governed-only
repo (B) has the same four top-level folders and none of those entries: no deploy checkout, no
`.env`, and `_develop/` and `_prod/` hold their empty `data/` and `backups/` and nothing more.
Its change requests are verified by the preview, which runs from the CR's worktree in `_repos/`
and touches no environment folder at all.

**`[C only]` marks what exists when a repo is run from its edit clone (§1a, C).** Governed like
B, so it has none of the `[A only]` entries; its runtime is `_<env>/services/<repo>/`, in the
environment the operator runs it in — `_local/` for rogo-analyst and rogo-bots, `_prod/` for
rogo-admin.

**What each `_<env>/` entry is for.** Each has exactly one reader or writer:

| Entry | Purpose | Who reads / writes |
|---|---|---|
| `.env` | the environment's configuration and secrets, mode 600. The one file the deployer hands the recipe (as a path, `SECRETS_FILE`) and Docker reads (`COMPOSE_ENV_FILES` / `--env-file`). | you write; the deployer reads `PUBLIC_HOST` and the `DEPLOY_DUMP_*` keys by name; the recipe and the app read the rest |
| `admin/` | Rogo's own product only: where the admin's agent writes this instance's deployment snapshot, `deployment.json` (`_plans/deploy-instances.md` 3.2), replaced atomically. Bound **read-only** into the api at `/run/rogo/admin`, as a directory because an atomic `mv` replaces the file a single-file bind would pin. Rogo's recipe creates it before any compose call, so Docker never makes it root-owned. Local's is `_local/admin/`, named by `ROGO_ADMIN_DIR` in local's `.env`; without that key local mounts an empty volume. | the admin's agent writes; the api reads |
| `data/` | `DATA_DIR` — the app's filesystem state between restarts. For Rogo: prompts, fixtures, `cr-test/seeds`, `preview/`, `harness/<id>/`, `worktrees/` (read-only checkouts of the governed repos for intake, run analysis and chats). Legacy attachment bytes remain here only until the leased migration moves them. Mutable document, evidence and attachment content is in Postgres shared blobs and database backups. The one folder under `_<env>/` a **Rogo** container mounts. | the app |
| `backups/` | the dump the deployer takes before a deploy, when `.env` names a `DEPLOY_DUMP_SERVICE`; after a PASS it keeps the newest `DEPLOY_DUMP_KEEP` (default 10) | deployer |
| `builds/<sha>/` | the exact tree a deploy was built from; what `rollback` returns to | deployer |
| `mounts.yml` | which products' `_repos` this **Rogo stack** binds (§6). Only the product that *is* Rogo has one; a governed product's `_repos` is named *in* Rogo's file, not in its own. | you write; Rogo's recipe appends it to `COMPOSE_FILE` |
| `services/<repo>/` | a C repo's runtime (§1a): `.env`, mode 600, holds every key the service's containers read; `data/` is its state, bound by the service's own compose and by no Rogo container (R11) — apart from a Hermes home, which is a named volume and leaves only its backups in `data/hermes-backups/` (§4); `builds/`, when the service builds, is its build folder (the admin's); beside them, the operator's behaviour snapshots of the running service. `services` is reserved: no repo may be named `services`, or this folder collides with its `_local/<repo>/`. | you write; the service's compose and its `scripts/` read |
| `<repo>/.env` | `_local/` only: one governed repo's own variables (§5), mode 600 — **the only copy anyone edits**; the edit clone's `<envPath>` and every worktree's are copies of it. One folder per repo — a product has several repos. Bound read-only into the governing Rogo's api and worker (R11). | you write the values (`setup-repo` writes the keys); `setup-repo` copies it into the edit clone at `envPath`, Rogo into the repo's CR and dev worktrees (R14) |

Local has no `_local/.env` of its own — the edit repo carries local's (§4) — and no `builds/`,
because local is not deployed: it runs the edit repo itself. `_local/<repo>/.env` is not local's
env file: it is the repo's, for the checks a change request runs (§5). The one `_local/.env` there
is is the box's, not local's: on a box that deploys neither develop nor prod, it holds the storage
root's keys (§5, R17) and nothing else, and no stack reads it.

## 3. Invariants

**R1. One `SOURCE_ROOT` per box.** Shared by every environment. NEVER a literal in code, scripts,
documents or database rows. The deployer derives it from its own resolved path
(`scripts/deploy` is `$SOURCE_ROOT/<c>/<p>/_repos/<repo>/scripts/deploy`, five levels up);
`SOURCE_ROOT` in the environment only overrides. Rogo reads `ROGO_SOURCE_ROOT` from its env.

**R2. A repo's slug is its `clonePath`:** `<customer>/<product>/_repos/<repo>`, each part slugified
(`composeClonePath`, `shared/core/domain/slug.ts`). Stored once, on the repository row. Every other path
is derived from it.

**R3. Paths are derived from row fields, never parsed from a branch** (`change-requests/core/domain/worktree-layout.ts`,
`change-requests/core/deliverables/layout.ts`). The resolved worktree path is recorded on `change_requests` and
`interactive_tickets` once made — which is why moving the root rewrites them (§9):

| | |
|---|---|
| rogo clone | `$SOURCE_ROOT/<clonePath>.git` |
| worktrees root | `$SOURCE_ROOT/<clonePath>-worktrees` |
| CR key | `cr-<n>-<slug>` — from the row's `crNumber` + `crSlug`, never by parsing the branch |
| CR worktree | `<worktrees root>/cr-<n>-<slug>` |
| CR branch | `feature/cr-<n>-<slug>` |
| a person's worktree | `<worktrees root>/cr-<n>-<slug>-<dev>`, `<dev>` matching `[a-z_][a-z0-9_-]{0,31}` |
| a person's branch | `dev/<dev>/cr-<n>-<slug>` |

Rogo's CR documents are stored through `ICrDocumentRetention` first, and the CR folder in the
worktree is their export (`ICrFolderExport`); `IWorkspace` confines Rogo's CR-folder writes. The
CR folder is git-ignored (`<bare>/info/exclude`) and never committed: a step's delivery writes only
its own attempt's stored revisions into the worktree, and a customer repository sees code commits
only — one per phase on the CR branch, and exactly one commit on the target when the change
request lands (`_plans/cr-lands-as-one-commit.md`). Worktree copies are outputs of stored content. Current CR
progress
belongs to `CrState`, not the folder. The storage owners and rollout state are described in
`_docs/storage-layer.md`.

**R4. Host path == container path** for everything under `SOURCE_ROOT` and `DATA_DIR`.
`git worktree add` writes an absolute `gitdir:` into each worktree; a path that differs
between the two sides breaks every git call from the other one.

**R5. One `DATA_DIR` per environment: `_<env>/data`.** NEVER shared between two environments,
NEVER outside `SOURCE_ROOT`, and NEVER where clones go — clones live in `_repos/`. A C
service's `_<env>/services/<repo>/data/` (§1a) is that service's own state, not a `DATA_DIR`:
R5 is about `DATA_DIR`.

**R6. Every product folder has all three of `_local/`, `_develop/`, `_prod/`** — created with the
product (§7.1), not when an environment is first used. Named instance folders (§2, `[named]`) may
sit beside them, and are the only other `_<name>/` allowed. A product deployed to prod alone still has
`_local/` and `_develop/`: they hold that environment's `.env` and `data/` the day it is used,
and a product folder that varies in shape is one that has to be inspected instead of known.
Only a DEPLOYED environment additionally has `_repos/<repo>-<env>/`. Local runs the edit repo
itself; there is no `<repo>-local`.

**R7. Exactly one `_repos/<repo>-<env>` per repo per environment.** The deployer's checkout is
the one `_repos/*-<env>` whose repo has no `_<env>/services/<repo>/`; there is exactly one such
checkout per product per environment. A service run by the operator (§1a, C) sits in the
product's `_repos/`, its runtime in `_<env>/services/<repo>/`; when it runs from a checkout of its
own rather than its edit clone, that is its `_repos/<repo>-<env>`, and a C repo's running
checkout is never the deployer's.

**R8. Branch is convention, by role:** a production instance (`_prod`, or a named one whose
`.env` says `ROGO_ENV=prod`) follows `main`; every other environment follows the branch named
after it. `--sha` overrides it, and the admin always passes one.

**R9. The recipe is `_rogo/deploy.sh` in the repo**, read from the DEPLOYED SHA — it ships with
the commit that needs it, and a rollback runs the recipe that matched the code it rolls back to.
It MUST define `preflight build migrate up verify`; MAY define `status logs smoke browser-check`.

**R10. Deploy records live in the deploy checkout:** `_repos/<repo>-<env>/.deploy/{current,previous,env,env.rogo}`.
The repo's `.gitignore` MUST contain `.deploy/`.

**R11. No container ever mounts `SOURCE_ROOT`, and none mounts `_<env>/` itself.** Rogo's api
and worker mount `$SOURCE_ROOT/<customer>/<product>/_repos` per governed product (one bind line
each, §6), `$SOURCE_ROOT/<customer>/<product>/_local/<repo>` **read-only** per governed repo that
has an env file (§5, R14), and their own `_<env>/data`. The api alone also mounts its own
`_<env>/admin` **read-only** (§2); the preview container mounts its own
worktree and nothing else. The container is uid 1000 and a headless agent runs arbitrary repo
code, so a mode-600 `.env` under any mounted tree is readable by it. For `_local/<repo>/` that is
the accepted cost, stated plainly: **every governed repo's env file is readable by every change
request's agent in that container** — as the other repos' worktree copies of it already are
under the `_repos` mount. Never `_local/` itself (local's `data/`, and every repo's file at once),
never another environment's folder. **No Rogo stack binds `_<env>/services/`** (§1a, C) —
`mounts.yml` and the override never name it — which is why a C service's secrets and state live
there and nowhere under `_repos`. **No Rogo stack binds a `_repos/` that holds a C repo's running
checkout** (rogo-admin's `_repos/rogo-admin-prod`, §1a): on that box it binds that product's
governed repos one by one (§6).

The accepted cost of C, as plainly: a C repo's edit clone is under `_repos`, so every Rogo
container (prod, develop, local) and every change request's agent in them can **write** the
files the running service loads live — its config (the analyst's `hermes/managed/config.yaml`,
the reach pin), its plugins (`plugins/rogo-usage/__init__.py`, Python loaded beside the Telegram
token, the xAI login and `MCP_PROXY_KEY`), its skills, `stacks.yaml` and `scripts/`. It is the
cost rogo-mvp's own edit clone already carries for local. A config-drift check compares the
running config with the repo, so it cannot see an edit made to the repo. Rule: **before any
restart or rebuild of a C service, the clone's `git status --porcelain` is clean, or every
change in it is reviewed.**

**R12. No symlinks** in the tree §2 draws — to the depth §7.6's `find` checks. What an app
writes inside its own `data/` is its own (rogo-bots' Hermes home holds 26, in its uv cache).

**R13. Nothing of Rogo's under `$HOME` outside `SOURCE_ROOT`** — except the box-level items in
the one list, `_docs/deploy.md` → "Box state vs repo state" → "Outside `SOURCE_ROOT`": the `~/bin`
wrappers (R15), OrbStack's `docker.json` (the build-cache cap), the host check's launchd plist,
the storage mount agent's launchd plist and the storage share's Keychain item, the one Finder saved (R17), `~/.ssh`
mounted read-only, and the rest that table names, each with why it must live there.
`SOURCE_ROOT` itself may sit under `$HOME`; no data dir, deploy config or clone lives anywhere else
there. The storage root (R17) is not under `$HOME`, and is in that table too. Adding something
outside `SOURCE_ROOT` means adding a row to that table — this rule keeps no second list. There are
two scheduled jobs, and like R15's wrappers each plist holds only paths and a schedule: the host
check's, whose state and log live under `_prod/data/host-check/` and which reads
`~/.orbstack/log/` without writing there (`scripts/box-janitor/README.md`); and the storage mount
agent's, `ai.shyfox.rogo.storage-mount.plist`, which runs macOS's own `mount volume` and keeps no
state (`_docs/deploy.md` step 7a).

**R14. Secrets never leave the box and are never sourced.** `_<env>/.env`, mode 600.
The deployer records its PATH (`SECRETS_FILE`); single values it needs are grepped by name; the
recipe exports the path in `COMPOSE_ENV_FILES`; Docker reads it. The recipe compares its KEYS
against `.env.prod.example`, never values. One file moves, by design: **a governed repo's
`_local/<repo>/.env` is copied into its CR and dev worktrees (by Rogo) and its edit clone (by
`setup-repo`) at `envPath`** (mode 600, only where git ignores that path), and its keys reach
that repo's checks' environment (§5). It is edited only there — every copy is a copy — and never
copied anywhere else. A clone file that differs is backed up to `_local/backups/<repo>/` before
it is replaced. The cost is R11's: through the read-only mount, and through each worktree's copy,
every governed repo's file is readable by every change request's agent in Rogo's container.

**R15. `rogo-deploy` on PATH is a wrapper, pinned to the prod checkout's copy:**
```sh
#!/bin/sh
exec <source-root>/<customer>/<product>/_repos/<repo>-prod/scripts/deploy "$@"
```
The literal root is allowed here: the wrapper is the box's own file. Never the edit repo's copy —
that follows whatever branch the person is on. `rogo-release` is an exception, on purpose:
its wrapper execs the EDIT repo's `scripts/rogo-release/rogo-release`, because a release runs
before the prod checkout has the new code. `rogo-mcp` is the other: it execs the EDIT repo's
editor bridge (`apps/api/src/platform/features/mcp/editor/cli.ts`), a client of the api that
deploys nothing, run from the person's own editor (`_docs/deploy.md`, step 6).

**R16. Nothing box-specific** in code, scripts, docs, rows or layout. The box's name appears only
in `_<env>/.env` values and the box's own gitignored files. The host check's and the storage mount
agent's launchd plists (R13) are the box's own files, so their literal `SOURCE_ROOT` path is
allowed there; each script derives everything else from its own path and its env knobs — the
storage check takes the drive's path from the env file's keys (§5), never from a literal.

**R17. The storage root holds cold data, and nothing that does work needs it.** A third root beside
`SOURCE_ROOT` and `DATA_DIR`: one drive, outside `SOURCE_ROOT`, for what is written once and read
rarely — the admin's image registry, the drive's copies of prod's dumps. The box the drive is
attached to sees the volume itself (`/Volumes/Storage01`); every other box mounts the drive's
`rogo/` folder over SMB the way Finder does, at `/Volumes/rogo`, so its root is `/Volumes`
(`_docs/deploy.md` step 7a). Only `rogo/` is shared, so `<root>/rogo/…` is one layout on every box:

```
$ROGO_STORAGE_ROOT/
  .rogo-storage-root                       the drive's marker
  rogo-admin/registry/                     the admin's image registry — the drive's own box only
  rogo/                                    the share — what every other box mounts, at /Volumes/rogo
    .rogo-storage-root                     the share's marker
    <customer>/<product>/_<env>/<what>/    one environment's cold data, one folder per kind (backups/, …)
```

- MUST hold only cold data. NEVER a live database, a `DATA_DIR`, a clone or worktree, a build
  cache, or anything a request waits on.
- A service MAY need the root to start only when the drive is that service's whole job and it
  stops alone — the admin's `registry` and `backups`. NEVER a service that processes work: no Rogo
  stack's container binds it (R11), and neither does the admin's `admin`.
- Each box and environment writes only its own folder, `<root>/rogo/<customer>/<product>/_<env>/`,
  derived from the path of the env file the root came from — or, for the admin, its own
  `<root>/rogo-admin/` and the folder of the environment it copies for (prod's dumps, into
  `<root>/rogo/shyfox/rogo/_prod/backups/`). NEVER another box's or another environment's.
- A missing, unmounted or unmarked root degrades the feature that uses it — that feature says so
  and carries on, or its one service waits — and NEVER the stack: no boot, preflight, deploy or
  `verify` refuses on it. A root without its marker is unset: an unplugged macOS volume leaves
  `/Volumes/<name>` a writable folder on the boot disk. The drive's own box proves the root by the
  drive's marker, every other box its mount by the share's.
- NEVER bind the SMB share into a container: an SMB share bind-mounted into OrbStack can hang
  OrbStack itself, and with it every stack on the box (`_docs/deploy.md` step 7a, 6).
- Nothing names the drive's path but `ROGO_STORAGE_ROOT` — NEVER a literal in code, scripts,
  compose files or documents, apart from the documented example value. It is set per box (§5),
  so a second drive or a move is a one-line change in each env file (and, for the share's
  address, the mount agent's plist).

## 4. The three environments

| | local | develop | prod |
|---|---|---|---|
| compose project | `rogo-local` | `rogo-develop` | `rogo` |
| compose files | `docker-compose.yml` + `docker-compose.override.yml` | `docker-compose.develop.yml` (standalone, `extends`) | `docker-compose.yml` + `docker-compose.prod.yml` |
| code | edit repo, bind-mounted, hot reload | built image at a SHA | built image at a SHA |
| checkout | `_repos/<repo>` | `_repos/<repo>-develop` | `_repos/<repo>-prod` |
| branch | whatever is checked out | `develop` | `main` |
| `DATA_DIR` | `_local/data` | `_develop/data` | `_prod/data` |
| env file | `_repos/<repo>/.env` (gitignored, 600) | `_develop/.env` | `_prod/.env` |
| `_repos` binds declared in | `docker-compose.override.yml` | `_develop/mounts.yml` | `_prod/mounts.yml` |
| started by | `docker compose up -d` in the edit repo | `rogo-deploy <c>/<p> develop` | `rogo-deploy <c>/<p>` |
| ports | prod's +10000 | prod's +30000 (web, api only) | base, behind Caddy |
| infrastructure | its own | **local's** Postgres/Redis/Temporal/observability, joined as external; own database `rogo_develop`, Redis `/1`, Temporal namespace `develop` | its own |

**Local's `.env` is in the edit repo, not `_local/`**, because `docker compose` auto-reads `.env`
from the directory it runs in, and the repo carries ~150 bare `docker compose` invocations. The
deployed environments get their path through `COMPOSE_ENV_FILES`, which the recipe exports;
local has no recipe. Not a symlink (R12).

**A C repo's local env file is split** (§1a, C), because its clone sits under every Rogo stack's
`_repos` bind. The clone's `.env` holds only what compose interpolates — the project name, host
ports — and `SERVICE_DIR` (`../../_local/services/<repo>`, relative to the clone); no secret.
`$SERVICE_DIR/.env` (mode 600) holds every key the service's containers read, named by its
compose's `env_file: ${SERVICE_DIR:?set SERVICE_DIR}/.env`, and its state binds from
`$SERVICE_DIR/data/`. The repo carries `.env.example` and `services.env.example` for the two.

**A Hermes home is a named volume, never a host bind.** rogo-analyst's and rogo-bots' Hermes
home (`/opt/data`: its SQLite stores, logins, sessions, scheduled jobs) is the external volume
`<COMPOSE_PROJECT_NAME>-hermes-home`, created once with `docker volume create` so
`docker compose down -v` cannot remove it. SQLite's locking and syncs are not reliable across
OrbStack's VM boundary: rogo-bots' bind-mounted `profiles/release/state.db` corrupted on
2026-10-24 after an unclean VM exit, and Hermes refused every session write for 16 days. Each
compose's `backup` service runs `hermes backup` hourly (every `.db` through SQLite's backup API)
into `$SERVICE_DIR/data/hermes-backups/`, mode 600, keeping the newest 24 zips. Restore:
`docker compose stop hermes backup`, `docker compose run --rm backup "hermes import /backups/<zip>"`,
`docker compose up -d`. A new box creates the volume before the first `up`; `up` refuses without it.

**Develop rides on local.** Taking `rogo-local` down takes develop's database with it. Service
names carry `-develop` because compose publishes every service name as a DNS alias on the
shared network, and a bare `api` would round-robin with local's.

## 5. Variables — who sets what

**Rogo's own roots**, read by `apps/api/src/env.ts` and `docker-compose*.yml`:

| Variable | Meaning | local | develop / prod |
|---|---|---|---|
| `ROGO_SOURCE_ROOT` | `SOURCE_ROOT` as the container sees it (== host) | `.env` | recipe writes from the deployer's derived value |
| `ROGO_DATA_DIR` | `DATA_DIR` as the container sees it | `.env` | recipe writes `$DATA_ROOT/data` |
| `ROGO_GIT_DATA` | `DATA_DIR` on the host — MUST equal `ROGO_DATA_DIR` (R4) | `.env` | recipe writes, same value |
| `ROGO_SOURCE_VOLUME` | the named volume mounted AT `SOURCE_ROOT` in every stack, under the per-product binds; default `source_data` | unset | unset |

The volume is always there; the `_repos` and `_local/<repo>` binds (§6) sit on top of it. With
`ROGO_SOURCE_ROOT` unset it is mounted at `/data/rogo/source` and is all there is — what e2e
and the unit suites want: they clone `file://` fixtures and govern no product.

**Written by the recipe** into `.deploy/env.rogo` on every command, read by compose:

| Variable | From |
|---|---|
| `PUBLIC_URL` | `PUBLIC_HOST` in `_<env>/.env` |
| `PROD_ENV_FILE` | the path of `_<env>/.env` |
| `ROGO_SOURCE_ROOT`, `ROGO_DATA_DIR`, `ROGO_GIT_DATA` | derived, above |
| develop only: `ROGO_ENV_FILE`, `SHARED_COMPOSE_PROJECT`, `DEVELOP_ORIGIN`, `DEV_GRAFANA_URL`, `ROGO_CR_SEEDS`, `ROGO_DOCKER_GID` | read by name from `_develop/.env` |
| `ROGO_ADMIN_DIR` | `_<env>/admin`, which the recipe creates (§2) |

**Exported by the deployer**, beside `DEPLOY_SHA` in `.deploy/env`, and set under `environment:`
for api, worker and web in `docker-compose.prod.yml` and `docker-compose.develop.yml`:
`ROGO_INSTANCE_ID` (handed over by the admin; empty for a hand-typed deploy) and
`ROGO_INSTANCE_NAME` (handed over, else the folder's name). Neither is a key of `_<env>/.env`. The
admin also hands over `ROGO_API_IMAGE_REF` / `ROGO_WEB_IMAGE_REF`, the passed build it pulled
onto the box — and, on a box it pushed the build to, `ROGO_API_IMAGE_ID` / `ROGO_WEB_IMAGE_ID`
(`_docs/deploy.md`, "Images from the admin"). The deployer passes them to the
recipe untouched.

**What `_<env>/.env` MUST carry**, by who reads it:

| Reader | Keys |
|---|---|
| the deployer, any product | `PUBLIC_HOST` — refused without it. `DEPLOY_DUMP_SERVICE` optional: the compose service to dump before a deploy; absent means no dump. `DEPLOY_DUMP_USER`, `DEPLOY_DUMP_DB` with it. `DEPLOY_DUMP_KEEP` optional: how many pre-deploy dumps a PASS keeps, newest first — default 10, never below 2. |
| Rogo's recipe | everything `.env.prod.example` lists — refused on a missing key. Optional in any environment: `ROGO_ENV` (default: the environment the folder names). A named production instance (§2) additionally: `ROGO_PROJECT` and every `PROD_*_PORT` (`PROD_PROXY_PORT`, `PROD_POSTGRES_PORT`, `PROD_REDIS_PORT`, `PROD_TEMPORAL_PORT`, `PROD_TEMPORAL_UI_PORT`, `PROD_LOKI_PORT`, `PROD_TEMPO_PORT`, `PROD_TEMPO_OTLP_HTTP_PORT`, `PROD_TEMPO_OTLP_GRPC_PORT`, `PROD_PROMETHEUS_PORT`, `PROD_GRAFANA_PORT`), commented-optional in `.env.prod.example` with `_prod`'s values as defaults. `ROGO_API_ORIGIN`, `ROGO_WEB_ORIGIN_LOCAL` and `ROGO_LOKI_URL` are optional overrides of what the recipe derives from those ports. The deployer exports all of these from the `.env`, so an older recipe, which reads them from its shell, honours them on a rollback. Develop additionally: `SHARED_COMPOSE_PROJECT` (= local's project, `rogo-local`), `DEVELOP_ORIGIN`, `DEV_GRAFANA_URL`, `ROGO_CR_SEEDS`, `ROGO_DOCKER_GID` (optional; defaults to the socket's gid), `DEPLOY_GUARDS=off` (skips the version, temporal and migration guards — develop's CRs are throwaway; never in prod). |
| another product's recipe and app | whatever that product's `_rogo/deploy.sh` and app read — e.g. ledgerly: `LEDGERLY_PORT`. The file reaches the container whole (`--env-file`). |

**Keys `_<env>/.env` MUST NOT carry** — derived or written by the deployer/recipe, so a value
there is dead and misleading: `DEPLOY_ROOT`, `DATA_ROOT`, `REPO`, `BRANCH`, `RECIPE`, `DEPLOY_SHA`,
`PUBLIC_URL`, `PROD_ENV_FILE`, `ROGO_ENV_FILE`, `ROGO_SOURCE_ROOT`, `ROGO_DATA_DIR`, `ROGO_GIT_DATA`,
`ROGO_ADMIN_DIR`, `ROGO_INSTANCE_ID`, `ROGO_INSTANCE_NAME`. **Nor any address of the admin**
(`ROGO_ADMIN_URL` included). An instance never calls the admin.

**A governed repo's own variables are NEVER in a Rogo stack's env file.** They are edited only
in `<product>/_local/<repo>/.env` — one folder per repo, mode 600, bound read-only into the
governing Rogo's api and worker (§6, R11); the edit clone and the worktrees hold copies. Before every check run Rogo copies
that file into the CR's worktree at the repo's `envPath` (`repository.settings.verification.envPath`,
default `.env`; nexus-pipeline: `service/.env`) — refused, and logged, when git does not ignore
that path in the worktree (R14). A change request's checks (`local_verification`, the developer's
`repo-checks-pass`, the code reviewer's `run_check`) run with the file's keys plus a minimal base
of the worker's environment (`PATH`, `HOME`, `TMPDIR`, locale) and nothing else of Rogo's; a
value whose key names a secret, or a URL carrying a password, is masked in their output. The
case this exists for is a private registry token the repo's `.npmrc` reads (`${NPM_TOKEN}`): npm
reads it from the environment, never from a file. Because the file is copied on every run, a
pasted or rotated value reaches a CR already under way. `scripts/setup-repo/setup-repo` creates
the canonical file with empty values for the required names, preserving an existing canonical
file. The source is the clone's dedicated `.env.checks.example`, or its configured `envPath`
when the dedicated example is absent, plus mandatory `${NAME}` expansions in `.npmrc` (optional
`${NAME?}` expansions do not count). An unreadable source fails verification. Rogo's application
`.env.example` is never a checks-key source. Setup records `envPath` (`--env-path`), writes the
read-only bind, and verification fails for any required missing or empty key.

Setup also copies the canonical file into the edit clone at `envPath` — Rogo never writes the
edit repo — only where git ignores that path. It backs up a differing clone copy to
`_local/backups/<repo>/<envPath with / → __>.<timestamp>` first and copies nothing from a
canonical file naming no key. With a dedicated checks example, a clone file containing keys
outside that contract is preserved: it may be the application's or Rogo's stack env file.
Canonical verification still runs, and CR worktree injection still uses the canonical file.
Edit `_local/<repo>/.env`, then rerun setup; an ordinary checks copy edited in the clone is
overwritten, with its backup retained. Rogo's own stack env files stay where §2 and §4 put them.
The nonblocking `repos.env` system-status check reports the same required missing/empty names,
without values; repair them before starting a change request.

Required phase checks are operator settings, merged without replacing other repository settings:

```bash
register-repo.ts register ... \
  --verification-scripts '{"browser-smoke":{"command":"pnpm e2e:smoke","timeoutMs":1200000}}' \
  --required-verification-scripts '["browser-smoke"]'
```

Script definitions merge into
`settings.verification.scripts`; the explicit required-name array replaces `requiredScripts`
(`[]` disables the requirement). `show` reports both definitions and activation. A required
name without a valid definition is refused. These settings are separate from the checks env
file and from a document naming an optional allowlisted check.

`settings.verification.specPatterns` (optional, repo-root-relative globs) says which files are
specs. The developer's `deferredSpecs` — spec files it added that its sandbox cannot run, left
to the required script — are held to it: the developer gate keeps an entry only when it is in
the delivered diff and matches a pattern. Absent, empty or malformed, the default stands:
`**/*.{spec,test,e2e}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}`
(`apps/api/src/shared/core/domain/spec-patterns.ts`). The accepted list is on the
developer record's output, `outputData.deferredSpecs`.

`settings.verification.screenCommand` (optional, one command) shows a screen of the product. Where
it is set, the architect and change request intake get `view_screen`: Rogo runs the command in
their trial workspace with the screen's name as its one argument, and the pictures it writes there
are handed back as files to open. The name is plain words — letters, digits and spaces — as the
repository's own list of screens has it. Absent, no run is offered the tool
(`apps/api/src/change-requests/core/domain/verification-settings.ts`).

A spec left for verification needs a required script to run it. On a repository whose
`requiredScripts` is absent or empty nothing runs one after the developer delivers, so the
release-plan gate refuses a step's `verifiedBy.specs` (`verified_by_without_verification`) and
the developer gate refuses `deferredSpecs` (`deferred_spec_without_verification`): the step is
proved by a spec the repository's own checks run. One fact answers both gates,
`runsSpecsAfterDelivery` (`apps/api/src/change-requests/core/domain/verification-settings.ts`);
a malformed requirement reads as unknown and refuses nothing here, `local_verification` parks on
it.

**The quick checks run once per tree.** A run of the quick commands (the repository's checks less
its required scripts) whose every command ran and passed is kept with the change request
(`change_requests.metadata.keptChecks`) under a check fingerprint: the working tree's tracked and
untracked files less the paths Rogo's own delivery writes (`implementation/changes.md` and the
`steps/` trail under the CR docs folder), the worktree itself, the resolved quick-command list and
install rule, the checks env file, `settings.verification` whole, the Node version and OS/arch, and
`settings.verification.fingerprintInputs` (optional, repo-root-relative globs naming files git
ignores that the checks read — generated code, a vendored artifact; their paths and contents join
the fingerprint; none by default). The developer's next round on the same fingerprint, and
`local_verification` on the tree it delivered, report that run's commands as passed — marked as
reused, with when the run was — without running them; the judge is asked at once in that round. Any
other change to the tree, a recreated worktree or a settings change runs them again. A skipped run
(no `package.json`), or one with a command not run, timed out or failed on the environment, is
never kept. Required scripts always run (`apps/api/src/change-requests/core/domain/check-fingerprint.ts`).

The required browser script runs in the existing `local_verification` phase validator. A test
failure sends the change back to the developer and repeats verification and review. A boot
failure parks for environment repair only when its diagnostic names a required key that the
canonical checks file actually lacks or leaves empty; a marker alone cannot excuse a broken
change. Missing or malformed required-script settings park instead of silently skipping.

The worker image supplies Chromium's system libraries and the Chromium of the Playwright Rogo
locks. The browser provisioner owns the browsers every check of a run drives, not only this
script's: one root, `PLAYWRIGHT_BROWSERS_PATH` (the image's `/ms-playwright`; unset,
`$DATA_DIR/verification-browsers`), on every command, and before the repository's checks the
governed worktree's own Playwright installs the revision it needs there — only when it is missing
(`_docs/deploy.md` → "The browsers in the api image"). A failed install is an environment failure;
`check_environment` reports the browser to the model. Each invocation
gets a UUID project (`rogo-v-<UUID without dashes>`) and an exclusive daemon-wide 32-port block
from 28000–30047. The command receives `ROGO_E2E_PROJECT`, `ROGO_E2E_PORT_BASE`,
`ROGO_E2E_STATE_DIR` and `ROGO_E2E_CLIENT_HOST` plus its ownership metadata. In a worker the
client host is `host.docker.internal`; a host invocation uses `localhost`. Rogo's own managed
command is `bash scripts/verification-smoke.sh`; its stack script also accepts an explicitly
scoped host project for isolated operator gates. The shared e2e stack's name, `rogo-e2e-1`, is
never selected by a managed run.

Rogo's managed Docker-alias suite uses full Chromium and grants secure-context browser APIs
to its exact leased HTTP web origin after validating the run, project, host and port. This
lets APIs such as `crypto.randomUUID` work through Docker's host alias, as they do on localhost.

Private run state lives outside the checkout at `$DATA_DIR/verification-runs/<UUID>` (directory
mode 700, copied checks file mode 600). The script gets only the governed checks environment.
Managed Rogo application containers use baked code and their own data volume. Cancellation
and timeout stop the owned subprocess group; cleanup gets 60 seconds and checks ownership
labels before removing containers, networks, volumes, images and private state. The port claim
is removed last. Failed cleanup retains the claim; the leftover reaper retries only after the
matching activity has ended or its workflow is proved closed. Unknown ownership or activity
state keeps the resources. Required script timeouts default to 20 minutes and are configurable.

Managed builds use private Dockerfile copies under the run's `build/` directory, with matching
Dockerfile-specific ignore files. These preserve the repository's exclusions and then exclude
standard `.env` copies and the configured `verification.envPath`, including nested placements,
so checks values never enter the build context. Ambiguous Dockerignore pattern or control
characters in that path are refused before Docker runs; the checkout's ignore files stay intact.

**A C repo's runtime env file is not its checks' file.** `_local/services/<repo>/.env` is what
the running service reads (§4); `_local/<repo>/.env`, if any, is what its change requests'
checks read, as for every governed repo. Register a C repo with an `--env-path` that names the
file its checks need, never the clone's `.env`: with `.env`, `setup-repo` would write
`_local/<repo>/.env` with compose's keys and empty values and, on a re-run, copy it over the
clone's. rogo-analyst and rogo-bots use `tools/.env`, which neither has, so neither has a
`_local/<repo>/.env` or its bind.

**Behavioural switches are declared in the settings registry** (`apps/api/src/platform/core/domain/settings/`,
one file per functional area; each declaration names its `env` variable and its key, e.g.
`WEBHOOK_RECONCILE_INTERVAL_MS` → `workflow.webhookReconcileIntervalMs`). The env
variable stays a layer: code default, then `_<env>/.env` or compose, then a database override
saved on the Settings page at global scope, which wins. A value read once at boot (most of them)
takes an override after a restart of api and worker; `EVENTS_REPLAY_MAX_AGE_HOURS`,
`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`, `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`,
`CONSISTENCY_ORACLE_LLM` and `CONSISTENCY_ORACLE_MODEL` are read per call and take it at once.
Five are declared for the page only — the env file alone decides them and an override is
refused: `LOG_LEVEL`, `OTEL_SAMPLE_RATIO`, `ROGO_DEFAULT_HARNESS`,
`ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS`, `CAPTURE_AGENT_CONTENT`. The keys stay in
`.env.example`, `.env.prod.example` and compose, so the recipe's key check is unchanged.

**Box facts that DO belong in an env file** (the one place a box name is allowed, R16):
`PUBLIC_HOST`, `DEVELOP_ORIGIN`, `DEV_GRAFANA_URL`, `ROGO_SSH_HOST` (the host in `user_session`
VS Code deep links), `ROGO_PREVIEW_URL_HOST` (the host in a preview URL started on this box),
`ROGO_PROVIDER_*_URL`.

**The storage root's keys** (R17) are box facts too, but no Rogo stack reads them, so they are not
in `.env.example` or `.env.prod.example` and the recipe's key check never names them. They live in
`_<env>/.env` of the box's own environment, derived from the checkout the storage scripts run from
— the prod checkout reads `_prod/.env`, the edit clone `_local/.env` (on a box that deploys
nothing, §2); `ROGO_STORAGE_ENV_FILE` overrides it — and are read by key name, never sourced
(R14):

| Key | Meaning | Read by |
|---|---|---|
| `ROGO_STORAGE_ROOT` | the root's path: `/Volumes/Storage01` on the drive's own box, `/Volumes` on a client (its share is `/Volumes/rogo`); unset = this box has no storage root | `scripts/storage/rogo-storage-check`, `rogo-host-check` (its `storage` check runs only where this is set). On the drive's own box also the admin, from its own `.env`: its `registry` and `backups` services bind it, `admin` never does |
| `ROGO_STORAGE_SERVER_TB` | the drive's box's Thunderbolt Bridge address, `10.77.0.2` — the only link the share is mounted over | the check, to name the link. The mount agent's plist carries the same address (`@SERVER@`) |

The share's password is never in a file: it is in the login Keychain, the item Finder saved.

## 6. `mounts.yml`

One file per deployed **Rogo** environment, `_<env>/mounts.yml` under Rogo's own product,
appended to `COMPOSE_FILE` by Rogo's recipe when present. One bind line per governed product, on
every service that clones or runs agents. Local's equivalent lines go in
`docker-compose.override.yml`. A governed product that is not Rogo has no `mounts.yml` of its
own: its `_repos` is a line in Rogo's.

```yaml
# _prod/mounts.yml
services:
  api:
    volumes:
      - ${ROGO_SOURCE_ROOT}/<customer>/<product>/_local/<repo>:${ROGO_SOURCE_ROOT}/<customer>/<product>/_local/<repo>:ro
      - ${ROGO_SOURCE_ROOT}/<customer>/<product>/_repos:${ROGO_SOURCE_ROOT}/<customer>/<product>/_repos
  worker:
    volumes:
      - ${ROGO_SOURCE_ROOT}/<customer>/<product>/_local/<repo>:${ROGO_SOURCE_ROOT}/<customer>/<product>/_local/<repo>:ro
      - ${ROGO_SOURCE_ROOT}/<customer>/<product>/_repos:${ROGO_SOURCE_ROOT}/<customer>/<product>/_repos
```

The `_local/<repo>` line exists per governed repo that has an env file (§5), read-only.
`${HOME}/.ssh:/home/node/.ssh:ro` is mounted on api and worker by `docker-compose.yml` itself —
the box's key and `~/.ssh/config` aliases are an ssh-origin repo's only credentials (§7.1) — and
`setup-repo` also writes that line into a deployed stack's `mounts.yml` when it registers one.

Develop's services are `api-develop` and `worker-develop`.

`scripts/setup-repo/setup-repo` writes these lines (`--govern` names the stacks — `prod` for a real
product repo, `local,develop` only for `rogo-mvp-test`; see `scripts/setup-repo/README.md`) and
`--reset` removes them; a bind takes effect on that stack's next `up` (local) or deploy.

- MUST bind `_repos`, not `<repo>` — the rogo clone and worktrees are siblings of the edit repo
  inside `_repos`. One exception: a `_repos` that holds a C repo's running checkout on that box
  (`shyfox/rogo/_repos` on the box that runs rogo-admin, §1a) is NEVER bound whole. The stack
  binds, per repo it governs there, its three siblings — `<repo>`, `<repo>.git` and
  `<repo>-worktrees` — each made on the host first (the next rule), or no line at all when it
  governs none.
- MAY bind `_local/<repo>` — read-only (`:ro`), the folder and not the file (a file bind pins the
  inode, and a save by rename leaves the container reading the old one). NEVER `_local/` itself,
  NEVER another `_<env>/` (R11).
- MUST use `${ROGO_SOURCE_ROOT}`, not the literal root (R1).
- NEVER bind `${ROGO_SOURCE_ROOT}` itself (R11).
- NEVER bind a path that does not exist on the host — compose creates it root-owned and Rogo
  fails inside it. A product whose folder name is still undecided gets no line.
- A bind that is REMOVED leaves its mountpoint folders behind, empty, in the `source_data`
  volume under `SOURCE_ROOT` (§5) — they show in the container's `ls $SOURCE_ROOT` and hold no
  file. Delete them from the volume when a product moves or leaves the stack.
- What an environment governs is its own database:
  `select clone_path from organization.repositories order by 1;`

Validate before deploying, with every `:?` variable stubbed:
`docker compose -f <files> -f _<env>/mounts.yml config | grep -A2 'source: .*/_repos$'`.

## 7. Procedure — a repo, governed through deployed

### 7.1 Product folder

```
mkdir -p $SOURCE_ROOT/<customer>/<product>/{_repos,_local/{data,backups},_develop/{data,backups,builds},_prod/{data,backups,builds}}
git clone <origin> $SOURCE_ROOT/<customer>/<product>/_repos/<repo>
```

All three environment folders, now (R6). `.env` and `mounts.yml` come with the environment
that needs them (§7.3–7.5).

`scripts/setup-repo/setup-repo` in the rogo repo does exactly this, for either setup — the product
folder is made first, by hand, because which products exist on a box is a deliberate act:

```
scripts/setup-repo/setup-repo $SOURCE_ROOT/<customer>/<product> <origin> <repo> --envs local,develop,prod --govern prod   # A
scripts/setup-repo/setup-repo $SOURCE_ROOT/<customer>/<product> <origin> <repo> --envs local --govern prod                # B
```

`<origin>` is the URL **Rogo** clones with — it becomes the row's `repoUrl`, and its form
decides how Rogo reaches the repo and where a change stops:

| `<origin>` | Git credentials | At the end of a CR |
|---|---|---|
| `https://github.com/…` | the App's token (`needsAuth`) — the repo MUST be in the installation | a PR (`isGitHubRepo` → `GitHubIntegrator`) |
| `git@github.com:…` | the box's ssh key | a PR, through the App |
| any other ssh URL — a `~/.ssh/config` alias included (`git@github-ncratleos:…`) | the box's ssh key, `~/.ssh` mounted read-only (§6); no App | the feature branch pushed, no PR, no merge (`LocalGitIntegrator`); `setup-repo` registers it with `allowDirectMerge` off. Turned on (*Git settings* → Merge approved change requests, or `repo_git_set`), an approved CR lands as one commit on the target branch and is pushed there; a `setup-repo` re-run keeps it on |

Choose by whether the App is installed on the repo's org, not by the host: an alias URL is how a
repo outside the installation is governed (`scripts/setup-repo/README.md`).

It creates the folders, clones, detaches each deploy checkout at its branch and writes the
`.env` skeletons and the repo's `_local/<repo>/.env` (§5) — and, for every Rogo stack on the box
named by `--govern` (required, no default), the mechanical half of §7.2: the preview block in
`ports.md` (§7.2.8), the `_repos` and `_local/<repo>` binds in that stack's file (§6) and the org
tree + repository row in its database (§7.2.1–3, via `apps/api/scripts/register-repo.ts` in the
stack's api container — `--default-branch`, `--env-path`, `--client` / `--project` on a first
registration whose names are not the folders', §7.2.1). It is safe to
re-run, and `--reset` undoes all of it so the script itself can be fixed and run again from
zero (it refuses at uncommitted work, a deployed checkout, a filled-in `.env` or a row with
change requests; `--force` overrides). It does **not** restart a stack, write `_rogo/`, fill
in `.env` values or touch GitHub — those are decisions, and it prints them as a closing list.

**Which steps you need** — §1a decides it:

| | A: governed + deployed | B: governed only |
|---|---|---|
| §7.1 product folder | yes | yes |
| §7.2 governed | yes | yes |
| §7.3 local — the governing Rogo stack's binds | yes | yes |
| §7.4 develop, §7.5 prod | yes | **no** |
| §7.6 verify | all rows | the rows not marked [A] |

(§7.3 is written from Rogo's own stack outward: its steps 1 and 3 configure the Rogo stack,
step 2 is the bind that any governed repo needs. Running a TARGET repo by hand on local is
just its own `.env` in its edit repo — no `ROGO_*` keys, which belong to Rogo alone.)

### 7.2 Governed

1. **The org tree, then the row.** A repository hangs off `client → customer → product →
   project`, each a `POST` with the parent's id (`/api/clients`, `/api/customers {clientId}`,
   `/api/products {customerId}`, `/api/projects {productId}`, `/api/repositories {projectId}`;
   schemas in `packages/api-schemas/src/`). Production seeds `rogo-mvp`'s tree and nothing else,
   and only production governs rogo-mvp; local and develop seed the rig (`rogo-mvp-test`) alone,
   and `sample-repo` only in the e2e stack, which sets `ROGO_SEED_SAMPLE_REPO` (`prisma/seed.ts`); every
   other repo is created through the API,
   the `/org` page or `scripts/setup-repo/setup-repo` (which runs `apps/api/scripts/register-repo.ts` in the
   governing stack's api container: `register` upserts the tree and sets `repoUrl`,
   `defaultBranch`, `clonePath`; `remove` deletes the row and whatever of the tree is left
   empty), never the seed.
   `register-repo.ts` upserts by name and nothing makes `clonePath` unique, so a re-run that
   resolves to another client or project would register a second row on the same path. Client
   and project appear in no path, so `setup-repo` takes them from the row that already owns
   the clone path: it adopts that row's client and project, and refuses a `--client` /
   `--project` that differs (`--reset` moves the row), a row whose customer, product or repo
   is not the folder's, and a clone path two rows claim. The flags matter on a first
   registration only.
2. **`clonePath` is derived from the tree's names when omitted:**
   `slugify(customer.name)/slugify(product.name)/_repos/slugify(repo.name)`
   (`PrismaRepositoryService.create`). So **`customer.name` and `product.name` MUST slugify to the
   folder names on disk**, or the row points at a folder that does not exist. The NCR repos'
   rows and disk both read `ncr/nexus` (customer `ncr`, product `nexus`;
   `_plans/fix-ncr-org-tree.md`). Pass `clonePath` explicitly when the names differ. NEVER null: the fallback is `repos/<uuid>`, outside
   every bind.
3. **Row fields that matter:** `repoUrl` = origin; `defaultBranch` defaults to `develop` — set it,
   Rogo reads `_rogo/` at that branch's tip, CRs branch from it, and PRs target it (a CR's
   `targetBranch` is `input.targetBranch ?? repo.defaultBranch`); `allowDirectMerge` and
   `assuranceLevelPin` are NOT on the API — SQL only.
4. **Branches on origin.** `defaultBranch` MUST exist — `develop` in both setups. `main` is
   needed only in setup A, and only because the deployer's convention is `prod → main` (R8);
   a governed-only repo needs no `main`. Rogo creates every other branch it uses:
   `feature/cr-<n>-<slug>` per CR, `dev/<dev>/cr-<n>-<slug>` per person's worktree. NEVER
   pre-create those.
5. **GitHub.** The repo MUST be inside the App installation whose credentials that stack runs
   with (`GITHUB_APP_INSTALLATION_ID`, a single value per stack) — otherwise Rogo has no token
   and refuses every git operation. A repo in an org the App is not installed on takes an ssh
   alias origin instead (§7.1): no token, the branch pushed, no PR.
   An App carries exactly ONE webhook URL (`GET /app/hook/config`), naming ONE stack, so a box
   running several stacks either shares one App and accepts that the others fall back to the
   reconcile timer (`WEBHOOK_RECONCILE_INTERVAL_MS`, 5 min; settings registry
   `workflow.webhookReconcileIntervalMs`, §5), or gives each its own App. Prefer
   the former: the webhook only wakes a parked CR EARLY — the timer is what guarantees
   convergence — and an App per stack puts an internal deployment name (`rogo-develop[bot]`)
   into every PR it opens on someone else's repo.
6. Bind line in every Rogo environment that governs it — §6.
7. **`_rogo/` on the repo's default branch**, on origin — Rogo reads it from the remote, so a
   change not pushed is not a change: code map + control documents (`/rogo-setup` drafts them),
   and `_rogo/deploy.yaml` for previews (`command:` = a script path INSIDE the worker, today
   `/app/apps/api/scripts/preview/deploy-local.sh`; `env: PREVIEW_PORT_BASE`). The preview URL's
   host is the stack's `ROGO_PREVIEW_URL_HOST` (§5) — `deploy.yaml` MUST NOT name the box (R16);
   `env: PREVIEW_URL_HOST` there is only for a repo whose preview runs on some other machine.
   **`deploy.yaml` is the preview; `deploy.sh` is the deploy (§7.4–7.5).** Different files,
   different jobs — and a setup-B repo has only the first.
   Its keys, all the repo's: `command` (argv, optional) brings the preview up and prints
   `PREVIEW_URL=<url>` last — run by the `preview_deploy` step; `stop` (argv, optional) takes it
   down — run when the CR completes or is cancelled, before its worktree goes, and a failure
   there never keeps the worktree, and needs `command`; `afterMerge` (argv, optional) runs once
   the closer has merged the change — the repo's own step after a merge, such as bringing a shared
   environment to the new commit — and never for a change that ended without merging; `timeoutMs`
   (per run, at most 25 minutes) and `env` apply to all three. A file names `command`,
   `afterMerge` or both. All run in the worktree with the same slot and CR facts as env, so `stop`
   finds what `command` started (`apps/api/src/change-requests/core/domain/deploy-file.ts`). A
   failed `afterMerge` is logged on the change request with its output and changes nothing else:
   the change has landed (`_docs/mvp_design_git_operations.md` → "Merge Flow"). A preview heavier
   than one container MUST name a `stop`; the rig's `apps/api/scripts/preview/stop-local.sh` is
   the one-container example.
   The repo's own formatters and linters MUST exclude the whole `_rogo/` folder (biome
   `"!_rogo"`, `.prettierignore`, eslint `ignores`) — Rogo writes its step files there (git-ignored,
   never committed), and the repo's `lint` would fail on them in the dev gate
   (`_docs/features/document-driven-governance.md`). `pnpm code-map:lint` refuses it otherwise.
8. **The preview is how a change request is verified**, and in setup B it is the only runtime
   the repo has here. Rogo starts the app from the CR's OWN worktree on its own port, mounting
   that worktree and nothing else; the slot (`ROGO_PREVIEW_PORT`, `ROGO_PREVIEW_CONTAINER`) is
   derived in code from `PREVIEW_PORT_BASE` — `crNumber % PREVIEW_BLOCK_SIZE` (20), so a repo's
   previews never leave one 20-port block. `scripts/setup-repo/setup-repo` registers that block in
   `$SOURCE_ROOT/ports.md` (the next free one from 5180, bases 20 apart) and prints the
   `PREVIEW_PORT_BASE` `deploy.yaml` must carry; a hand-picked `--preview-base` is refused when
   it collides with anything already in the file.
   It needs nothing under `_<env>/` and no deploy checkout — which is what makes setup B
   sufficient for a repo this box does not have to run for anyone.
   **What reaches the preview's container.** `deploy.yaml`'s `env` is the command's env, never
   the app's: `deploy-local.sh` starts the container with `PORT` and nothing else of it, and the
   command's env is the worker's whole env besides. A value the app needs MUST be a key of
   `env` and MUST be named in `env: PREVIEW_PASS_ENV` — space-separated names, each passed as
   `-e NAME` when it is set (a listed name the env does not set is left out). Every name MUST
   match `^[A-Z][A-Z0-9_]*$`, MUST NOT be `ROGO_*`, and MUST be a key of that same `env`: the
   deployer sets `ROGO_PREVIEW_REPO_ENV` (the keys of `env`) after the repo's env, so a repo
   cannot widen the list, and a name the worker carries but the repo did not set — a database
   URL, a token — is never handed to a preview. Any other name refuses the deploy, naming it.
   A value MUST NOT be a secret: `deploy.yaml` is committed. A preview that reads a service on
   its own box reaches it as `host.docker.internal` (every preview gets it, host-gateway, on
   OrbStack and Linux alike) — the box's name stays out of the repo (R16). E.g.:

   ```yaml
   env:
     PREVIEW_PORT_BASE: "5300"
     LEDGERLY_SEED_FROM_URL: http://host.docker.internal:7300/api/demo/data
     PREVIEW_PASS_ENV: LEDGERLY_SEED_FROM_URL
   ```
9. Assignments: nothing per repo is required — only `assignments.global` blocks
   (`GET /api/system-status`). A repository-scope override (a human at `integration_review`) is
   optional.
10. Do NOT pre-create `<repo>.git` or `<repo>-worktrees` — Rogo does, on the first CR. If a clone
    already exists elsewhere, `cp -a` it to `<clonePath>.git` and Rogo finds it.
11. **The repo's env file, and a private registry.** When the repo's checks need variables — its
    install a credential (an `.npmrc` reading `${NPM_TOKEN}`), its tests what its own `<envPath>`
    file carries — set them in `<product>/_local/<repo>/.env` (§5), never in the clone (it gets a
    copy) and never in a Rogo stack's env file. `setup-repo` writes the keys empty, records `envPath`
    (`--env-path`, where the repo reads its file: `.env`, or e.g. `service/.env`) and binds the
    folder read-only (§6); its verify FAILs until every `.npmrc` key is set. Without the token the
    dev gate's install fails E401 and the step parks naming that line — it is not sent back to the
    developer as a rejection. Rogo copies the file before every check run, so a value pasted
    later reaches a CR already under way — once the bind is mounted (prod: after its deploy).

Governing writes nothing under the governed product's `_<env>/`: the clone and worktrees go in
its `_repos/`, and the runtime state goes in the governing Rogo stack's own `DATA_DIR`. That is
why setup B needs no environment configured at all.

**Where a change ends up.** Rogo pushes `feature/cr-<n>-<slug>` and opens a PR into the CR's
`targetBranch`; it merges when both `allowDirectMerge` (repo) and `autoMerge` (CR) allow, and
otherwise leaves the PR open and still finishes the CR successfully. **Merge before opening the
next CR:** a CR branches from `targetBranch`'s tip at CREATION time, so two CRs opened before
either merges both start from the same commit and the second conflicts. In setup B `develop` is
where a change comes to rest; in setup A `develop → main` is a release step Rogo does not do.

### 7.3 Local

1. In the edit repo's `.env`: `ROGO_SOURCE_ROOT=<root>`, `ROGO_DATA_DIR=<root>/<c>/<p>/_local/data`,
   `ROGO_GIT_DATA=` the same value.
2. Bind lines in `docker-compose.override.yml` (api and worker). The file is gitignored and
   box-local; on a new box it is written by hand first — its shape is `_docs/deploy.md`, First
   bring-up step 10 — and `setup-repo` refuses to place a bind in a file that is missing.
3. `docker compose up -d`. Confirm from inside `rogo-local-worker-1`:
   `ls $SOURCE_ROOT` lists governed customers only; `ls $SOURCE_ROOT/<c>/<p>/_prod` fails.

### 7.4 Develop — setup A only

Skip this and §7.5 entirely for a governed-only repo (§1a, B). Its `_develop/` and `_prod/`
stay as §7.1 made them: `data/` and `backups/`, empty, with no `.env` and no checkout.

1. `git clone <origin> _repos/<repo>-develop && git -C _repos/<repo>-develop checkout --detach origin/develop`,
   then whatever the repo's `preflight` needs to run its gate in that tree — Rogo: `pnpm install`
   and `pnpm --filter @rogo/api exec prisma generate`; ledgerly: nothing, its preflight runs
   `npm ci` in a container.
2. `_develop/.env` (600) with the keys of §5; for Rogo's own product, `_develop/mounts.yml`.
3. `rogo-deploy <c>/<p> develop --dry-run`, then `rogo-deploy <c>/<p> develop`.

### 7.5 Prod — setup A only

Identical to 7.4 with `prod`: checkout `_repos/<repo>-prod` at `origin/main`, `_prod/.env`,
`rogo-deploy <c>/<p>`. The recipe's `preflight` runs the repo's own gate in that checkout before
building (Rogo: the full `pnpm check`, every stage run and eslint cold — `ROGO_GATE_NO_SKIP=1 ROGO_LINT_NO_CACHE=1` — skipped only for images the admin built and checked —
`_docs/deploy.md`, "Images from the admin"). This is the only step that requires `main` to exist.
After the first deploy, Rogo's own develop and prod are deployed from the admin,
`rogo-admin deploy <env>` (`_docs/deploy.md`, "Everyday commands").

### 7.6 Verify

Rows marked **[A]** need a deployed environment; a governed-only repo skips them and is
proven instead by its first change request reaching a preview and a merged PR.

| Check | Passes when |
|---|---|
| `ls -d $SOURCE_ROOT/<c>/<p>/_*` | `_develop _local _prod _repos` (R6) — both setups — plus any named instance folders (§2) |
| `ls $SOURCE_ROOT/<c>/<p>/_repos` | A: edit repo + one `-<env>` per deployed environment. B: the edit repo alone until Rogo adds `.git` and `-worktrees`. A product may hold governed-only repos (B or C) beside its one deployed repo: each is its edit repo (+ `.git`, `-worktrees`), and the `-<env>` checkouts and `_<env>/.env` files are the deployed repo's — `setup-repo` counts an `_<env>/.env` as a leftover deploy only when no repo of the product has `_repos/*-<env>` |
| **[A]** `rogo-deploy status <c>/<p> [env]` | `current:` is the SHA you deployed |
| **[A]** `rogo-deploy smoke <c>/<p> [env]` | green |
| `docker exec <worker> sh -c 'echo $SOURCE_ROOT $DATA_DIR'` | the box's root; Rogo's own `_<env>/data` |
| `docker exec <worker> ls $SOURCE_ROOT` | governed customers only (an extra name is a removed bind's empty mountpoints, §6) |
| `docker exec <worker> ls $SOURCE_ROOT/<c>/<p>/_<env>` | Rogo's own product, the stack's own `_<env>`: `data` — `.env` and `mounts.yml` absent. Every governed product, Rogo's included: `_local` lists its governed repos' folders (plus `data` on the local stack, for Rogo's own); every other `_<env>` fails — not mounted (R11) |
| `docker exec <worker> ls -ldn $SOURCE_ROOT/<c>/<p>/_repos` | uid 1000, writable |
| `find $SOURCE_ROOT/<c>/<p> -maxdepth 3 -type l` | prints nothing (R12) |
| `docker inspect <worker> --format '{{range .Mounts}}{{.Source}} {{end}}'` | no path under `$HOME` outside `SOURCE_ROOT`, except `~/.ssh` (R13); none under `$ROGO_STORAGE_ROOT` (R17) |

## 8. Preflight — before any deploy

Each of these failed a real deploy on 2026-09-21. Check them first; the deployer finds them
one at a time.

1. **Duplicate keys in `_<env>/.env`.** The last occurrence wins silently.
   `grep -oE '^[A-Z_][A-Z0-9_]*=' _<env>/.env | sort | uniq -d` MUST print nothing.
   (Cause: `SHARED_COMPOSE_PROJECT` twice, stale value last → "network rogo-dev_rogo declared
   as external, but could not be found".)
2. **Every path `_<env>/.env` names exists.** A deleted directory that compose still binds is
   recreated empty and root-owned, silently.
   `grep -oE '=/[^ :,]+' _<env>/.env | cut -c2- | sort -u | xargs -I{} sh -c 'test -e {} || echo MISSING {}'`
   (macOS's `grep` has no `-P`).
3. **The deploy checkout is ON the SHA being deployed, clean.** The recipe refuses otherwise,
   because the gate would test a different tree.
   `git -C _repos/<repo>-<env> checkout --detach <sha>`. If `pnpm-lock.yaml` changed between the
   old SHA and this one, `pnpm install` too. For Rogo, `rogo-admin deploy` and `rollback` do
   this and item 4 before every run (`move-checkout.sh`, refusing a dirty checkout); both items
   are for a hand-typed `rogo-deploy`.
4. **The Prisma client matches the schema at that SHA.** A checkout moved across a schema change
   fails `pnpm check` on columns that exist. `pnpm install` does not fix it — the client is
   generated, not installed. `pnpm --filter @rogo/api exec prisma generate` in the checkout.
   (Rogo only; a repo without Prisma has no equivalent.)
5. **`.deploy/` is gitignored** in the repo. A first deploy otherwise fails on the folder the
   deployer itself just created (`?? .deploy/`).
6. **Every bind target exists** (§6).
7. **`docker-compose.<env>.yml` declares every named volume it references.** A standalone
   file using `extends` does not inherit the base's top-level `volumes:`.
8. **`--dry-run` PASSes.** It resolves paths and the recipe without running hooks. It does not
   fetch: `git -C _repos/<repo>-<env> fetch origin <branch>` first, or it resolves the stale SHA.
9. **A named production instance names its own project and ports** (§2, §5). `_<name>/.env`
   carries `ROGO_ENV=prod`, a `ROGO_PROJECT` that is not `rogo`, and all eleven `PROD_*_PORT`
   keys, none of them a port another stack on the machine publishes. The recipe refuses a
   missing key and names it. It does not check whether a port is free: a taken port fails
   `up` at bind.
   `for k in ROGO_ENV ROGO_PROJECT PROD_PROXY_PORT PROD_POSTGRES_PORT PROD_REDIS_PORT PROD_TEMPORAL_PORT PROD_TEMPORAL_UI_PORT PROD_LOKI_PORT PROD_TEMPO_PORT PROD_TEMPO_OTLP_HTTP_PORT PROD_TEMPO_OTLP_GRPC_PORT PROD_PROMETHEUS_PORT PROD_GRAFANA_PORT; do grep -q "^$k=" _<name>/.env || echo MISSING $k; done`
   `ROGO_INSTANCE_ID` and `ROGO_INSTANCE_NAME` are **not** keys to add: the deployer exports
   them. A rollback of a named instance to a SHA from before named instances runs that SHA's
   compose file, whose ports are fixed (`_prod`'s). On its own machine that works. On a machine
   shared with `_prod` it fails at bind, loudly, in the instance's own project, and never inside
   prod's.

## 9. Moving `SOURCE_ROOT`

1. Every in-flight CR done or cancelled — stored `worktree_path` values are absolute.
2. Stop every stack. Move the folder. Change the value: `ROGO_SOURCE_ROOT` in each env file;
   the deployer derives its own.
3. `git -C <repo>.git worktree repair` in every rogo clone.
4. `update change_requests.change_requests set worktree_path = replace(worktree_path, '<old>', '<new>');`
   and the same on `agent_execution.interactive_tickets`.
5. Start each stack; §7.6.

## 10. The deployer

```
rogo-deploy <customer>/<product> [env] [--sha <sha>] [--dry-run] [--force] [--no-check] [--rebuild] [--box <name>]
rogo-deploy status|logs|smoke|browser-check|rollback <customer>/<product> [env]
```

`--box <name>` is the only remote form: `ssh <name>` running the same command there.

`env` defaults to `prod`. It names an instance folder: `prod`, `develop`, or a named instance
such as `prod-2` (§2). Hooks run in order `preflight build migrate up verify`; a failed
`verify` does not rotate `.deploy/current`, so that record always means "known good".
`rollback` re-deploys `.deploy/previous` — with the recipe at THAT SHA, so a rollback across a
recipe-contract change needs the deployer that matched it.

Rogo's own recipe refuses a `WORKFLOW_VERSION` change or a change under any domain's `infrastructure/temporal/`
while CRs are in flight, unless `--force`. There is no migrate step: the api entrypoint runs
`prisma migrate deploy` on every container start.
