# `scripts/setup-repo/setup-repo` — put a repo on this box and hand it to a Rogo

One command sets a repository up inside a product folder and registers it with the Rogo
stack(s) that will run change requests against it. The spec it implements is
`_docs/repo-management.md` (§2 the tree, §6 the binds, §7 the procedure); this page is the
part you need before you type the command.

```
scripts/setup-repo/setup-repo <product-folder> <git-url> <repo-name> --envs <…> --govern <…>
```

## Decide two things first

### 1. `--govern` — which Rogo works on this repo (required, no default)

This box runs more than one Rogo. They are not interchangeable:

| `--govern`      | Who that Rogo is                                  | Use it for                                  |
|-----------------|---------------------------------------------------|---------------------------------------------|
| `prod`          | The Rogo people use for real work                 | **Every real product repo** (customer repos, NCR, …) |
| `local,develop` | Rogo's own test stacks — where Rogo itself is developed and tested | **Only** a repo that exists to test Rogo: `rogo-mvp-test` |
| `none`          | No Rogo                                           | Folders and a clone, nothing registered     |
| `prod-mac04`    | A **named instance** of Rogo on this box — `_prod-mac04/` beside `_prod/` | The repos that instance governs (e.g. `rogo-demo` on mac04) |

A real product repo is **never** put on local or develop. Those stacks are rebuilt, reseeded
and restarted while Rogo is being worked on; a customer's repo there shows up in the wrong
Rogo, runs on untested code, and is wiped or duplicated by the next reseed.

The flag has no default because a default once did exactly that: three NCR repos landed on
local and develop, and had to be removed row by row (see "Taking a repo off a stack").

**Which containers a stack is** comes from its folder's `.env` in Rogo's product
(`shyfox/rogo/_<stack>/.env`), read the way `_rogo/deploy.sh` reads it: the role from
`ROGO_ENV` (else the folder's name), the compose project from `ROGO_PROJECT` (else `rogo` for
prod, `rogo-develop` for develop), the service names from the role (`api`/`worker` for prod,
`api-develop`/`worker-develop` for develop). So:

| `--govern`   | Its `.env`                                         | api container                | Bind file                     | Recreated here |
|--------------|----------------------------------------------------|------------------------------|-------------------------------|----------------|
| `local`      | — (the edit clone's compose)                       | `docker compose` in the clone | `_repos/rogo-mvp/docker-compose.override.yml` | yes |
| `develop`    | `ROGO_ENV=develop` (or none)                       | `rogo-develop-api-develop-1` | `_develop/mounts.yml`          | yes |
| `prod`       | `ROGO_ENV=prod` (or none)                          | `rogo-api-1`                 | `_prod/mounts.yml`             | no — its next deploy |
| `prod-mac04` | `ROGO_ENV=prod`, `ROGO_PROJECT=rogo-prod-mac04`    | `rogo-prod-mac04-api-1`      | `_prod-mac04/mounts.yml`       | no — `rogo-deploy shyfox/rogo prod-mac04` |

A named stack whose `.env` cannot say which containers it is stops the run before anything is
written — the recipe would refuse to deploy it the same way: no `_<stack>/.env`, a role other
than prod or develop, a develop role in a folder not named `develop`, a named prod instance
without its own `ROGO_PROJECT`, or one set to prod's `rogo`.

### 2. `<git-url>` — how Rogo reaches the origin

Give the URL **you** actually use. The kind of URL decides what Rogo does at the end of a
change request:

| URL                                                          | Access                        | End of a change request |
|--------------------------------------------------------------|-------------------------------|-------------------------|
| `https://github.com/org/repo.git` or `git@github.com:org/repo.git` | Rogo's GitHub App (a token per operation) — the repo must be in the App's installation | Rogo opens a **pull request** |
| Any other ssh URL, host aliases included — `git@github-ncratleos:org/repo.git` | The box's own `~/.ssh` key and `~/.ssh/config` alias, mounted read-only into the containers. No App. | Rogo **pushes the feature branch and stops.** No PR, no merge — a person opens the PR |

For an ssh URL the script registers the repo with `allowDirectMerge` **off**, so a change
request never merges into the target branch and pushes it to the customer's origin on its own.
To have an approved change request land there, turn on **Merge approved change requests** in the
repository's Git settings on the Organisation page (or `repo_git_set` with `allowDirectMerge`).
A re-run leaves a row that is on as it is, and its check reports it on; every other row is set
off and checked off.

Do not swap an ssh URL for https "because it is GitHub". The App is installed on one
GitHub account; another org's repo is invisible to it and every fetch fails with
`Repository not found`.

`--edit-remote` is only for the clones this script makes for people (the edit repo, deploy
checkouts). Leave it out and they use `<git-url>`.

### `--envs` — which environments get a deploy checkout

Independent of `--govern`. `local` means "a person's edit clone only, never deployed".
`--envs local` is right for a repo you work on but do not deploy from this box.

A **named instance** is one more name here, e.g. `--envs local,develop,prod,prod-2`: it gets
`_prod-2/{data,backups,builds}`, a `.env` skeleton and `_repos/<repo>-prod-2`
(`_plans/deploy-instances.md` 1.3). Its branch follows its role, not its name: once
`_prod-2/.env` says `ROGO_ENV=prod` it is cloned at `main`; on a first run, before that file
exists, pass `--branch-for prod-2=main`. The tree check accepts `_<name>/` beside the four
folders only as an instance — a name this run deploys, or a folder holding its own `.env` — and a
checkout of a longer name (`<repo>-eu-prod` beside `_eu-prod/`) never counts as `prod`'s.

### `--env-path` — where the repo reads its env file

Where, inside a checkout of the repo, its own loader reads its env file: `.env`, or, for a
repo whose app lives in a subfolder, e.g. `service/.env`. Rogo copies the repo's
`_local/<repo>/.env` there in every CR worktree (see below). It is recorded on the repository
row as `settings.verification.envPath`.

**Default: the row's current envPath, else `.env`.** A re-run without the flag keeps what the
row says (read from every running governing stack), so nexus-pipeline's `service/.env` survives
a re-run that forgot it. A row naming none, no row yet, or no governing api reachable: `.env`,
and the row is left naming none (the script says which). Two stacks whose rows name different
paths stop the run — pass `--env-path` to set both. Refused unless it is a normalized path inside
the repo: no leading `/`, no `..` or `.` segment, no `//`, no trailing `/`, no backslash.

## What a run does

In order, each step reported as `created` / `exists` / `FAIL`:

1. The product folder's tree: `_repos/`, `_local/`, `_develop/`, `_prod/` (all three, always).
2. The edit clone, `_repos/<repo>` — left alone if it is there (your branch and uncommitted
   work are never touched).
3. Deploy checkouts and `.env` skeletons for `--envs` other than local — and the repo's env
   file for change requests, `_local/<repo>/.env` (see below).
4. A preview-port block of 20 ports **per repo** in `$SOURCE_ROOT/ports.md`
   (`PREVIEW_PORT_BASE` for that repo's `_rogo/deploy.yaml`). When previews run on a
   different host than Rogo, run setup on the preview host with `--govern none
   --preview-only`. It allocates only that host's block and prints its
   `PREVIEW_PORT_BASE` without creating a checkout or registering a stack.
5. For each governing stack, the bind lines in that stack's file:
   `${ROGO_SOURCE_ROOT}/<customer>/<product>/_repos` on its api and worker,
   `${ROGO_SOURCE_ROOT}/<customer>/<product>/_local/<repo>` read-only when step 3 made that
   folder, and — for an ssh URL on a deployed stack — `${HOME}/.ssh`. The files:
   - local: `shyfox/rogo/_repos/rogo-mvp/docker-compose.override.yml`
   - develop / prod: `shyfox/rogo/_develop/mounts.yml`, `shyfox/rogo/_prod/mounts.yml`
   - a named instance: its own `shyfox/rogo/_<name>/mounts.yml`, e.g. `_prod-mac04/mounts.yml`
6. **Makes the bind take.** A container only sees a folder that was mounted when it was
   created, so the script recreates **local's and develop's** api and worker when the mount
   is missing (only then — a re-run restarts nothing). **A prod-role stack is never restarted
   by this script** — `prod`, or a named instance whose `.env` says `ROGO_ENV=prod`: its binds
   take on its next deploy, `rogo-deploy shyfox/rogo` (or `rogo-deploy shyfox/rogo prod-mac04`).
   Until then a change request on the new repo fails at its first clone.
7. The org tree and repository row in each governing stack's database
   (`apps/api/scripts/register-repo.ts`): client → customer → product → project → repo,
   named after the folders, with `repoUrl`, `defaultBranch`, `clonePath` and
   `settings.verification.envPath`.
8. Verify — see below.
9. A closing list of what is left for a person.

**Safe to re-run, always.** Every run converges: missing things are made, existing things
are reported and left. `--reset` clears what the script made and starts over; `--dry-run`
prints every step and runs none.

## The repo's env file — what a change request's checks run with

A change request's checks (`npm ci` / `pnpm install`, lint, typecheck, test) run in the CR's
worktree the way a developer runs them in their own checkout: with **the repo's env file** and
nothing of Rogo's environment. That file is **edited in one place**, per repo:

```
<product-folder>/_local/<repo>/.env        mode 600 — the only copy anyone edits; never at the product root
```

Every other one is a copy of it: Rogo's in each CR and dev worktree, and the edit clone's (below).

Before **every** check run, Rogo copies it into the worktree at `--env-path` (mode 600) and
puts its keys in the checks' environment. That is how `npm ci` gets a registry token: npm
reads `${NPM_TOKEN}` in `.npmrc` from the environment, never from a file. Because it is copied
on every run, a pasted or rotated value reaches a CR already under way with no hand step.
Rogo refuses to place it while git does not ignore `<envPath>` in the repo (the CR's commit
would take it). A repo's variable **never** goes in a Rogo stack's env file.

The script writes it when it is missing, every value **empty**, with required names from:

- the clone's root `.env.checks.example`, if present;
- otherwise the clone's own `<envPath>` file (legacy fallback);
- plus every mandatory `${KEY}` the repo's `.npmrc` reads. Optional `${KEY?}` is excluded.

The dedicated example is the checks' required-key contract. List only keys the checks need;
values in either source are never copied or printed. A dedicated file with no assignments means
no env keys are required, even if the clone has an app/stack `<envPath>`; mandatory `.npmrc`
keys still count. Rogo's `.env.checks.example` declares only `AUTH0_ISSUER`, `AUTH0_AUDIENCE`,
and `HEALTH_TOKEN`: fill checks-only test values, never deployment secrets or Rogo's stack keys.

With no required keys, no folder, file or bind is made (legacy repos with a comment-only
`<envPath>` keep their existing skeleton behaviour). An existing canonical file is never touched,
not even to add a key; verify names every required key missing or empty. A present source
that is unreadable, not a regular file, or fails extraction stops setup with its path; it never
counts as an empty key list. This includes `.npmrc` and the legacy fallback file.

**The edit clone gets a copy**, on every run: the script copies the file to
`_repos/<repo>/<envPath>`, mode 600, so a person's local run reads the same values as a CR's
checks (Rogo never writes the edit repo). Only when git ignores `<envPath>` in the clone, and
only into a folder the clone has. A clone file that **differs** is backed up first to
`_local/backups/<repo>/<envPath with / → __>.<YYYYmmdd-HHMMSS>` (mode 600, outside the clone,
where no `git add .` sees it), then replaced; an identical one is left. So: edit
`_local/<repo>/.env`, then re-run — an edit made in the clone is overwritten at the next run
(it is in the backup). These cases copy nothing, and say so:

- `_local/<repo>/.env` names no key (comments only), so it has nothing to copy;
- `_local/<repo>/.env` was only just written, with empty values, and the clone already has its
  `<envPath>` — put checks-only values in the canonical file first, then re-run;
- `.env.checks.example` exists and the clone's `<envPath>` names any key outside that example
  plus mandatory `.npmrc` keys — it is a separate app/stack environment, preserved byte for byte
  on every re-run. The canonical checks file is still verified and copied to CR worktrees.
  This preserves rogo-mvp's local stack `.env` when its checks also use the default `.env` path.

`--reset` treats a clone file that matches `_local/<repo>/.env` as a copy: it blocks only on
one that differs (and on `_local/<repo>/.env` itself, when it holds values).

Rogo's api and worker see it through a read-only bind of `_local/<repo>/` (step 5). The cost,
accepted: every governed repo's file is readable by every change request's agent in those
containers — as the other repos' worktree copies already are under the `_repos` mount.

**Verify FAILs until the file is right**, naming the file and the key, never a value:

| Row | Meaning — fix, then re-run |
|-----|----------------------------|
| `_local/<repo>/.env exists` | Missing although the required-key source or mandatory `.npmrc` expansions require one. |
| `_local/<repo>/.env is mode 600` | `chmod 600` it. |
| `_local/<repo>/.env sets <KEY>` | A required key from `.env.checks.example` (else `<envPath>`) or `.npmrc` is empty or missing. Fill its checks-only value; checks cannot run without it (`E401` for a registry token). |
| `<envPath> is gitignored in _repos/<repo>` | Add `<envPath>` to the repo's `.gitignore` and push it — until then Rogo refuses to place the file. |
| `_repos/<repo> has <dir>/` | `--env-path` names a folder the repo does not have. |
| `_repos/<repo>/<envPath> is a copy of _local/<repo>/.env` | `differs` or `missing` — re-run to copy (a differing file is backed up first). Skipped, with the reason, when `_local/<repo>/.env` names no key or the dedicated-source guard identifies a separate app/stack file. |
| `<env>: the _local/<repo> bind (read-only) is in …` | The bind line is missing from that stack's file. |
| `<env>: worker can read _local/<repo>/.env` | The governing worker's user cannot read the file — its owner or mode. Pending until the bind is mounted. |
| `<env>: the row's envPath is <path>` | The row names another `envPath` (or it could not be read) — re-run with the right `--env-path`. |

## What "all ok" proves — and what it does not

Verified: the tree, no symlinks, the repo's `_local/<repo>/.env` (mode 600, every required key from
`.env.checks.example` (else `<envPath>`) and mandatory `.npmrc` expansions set, `<envPath>` gitignored in the repo, the clone's
`<envPath>` a copy of it unless the documented copy guard applies). Per governing stack: the ports row,
the `_repos` and `_local/<repo>` binds in the file **and** mounted in the running worker, the
worker can read the env file, the row's fields and `envPath`, `allowDirectMerge` off unless turned on in Git settings (ssh),
`~/.ssh` mounted (ssh), and a real fetch of the origin from inside the api container.

Not verified — do these before calling a repo ready:

- **A push.** Only a fetch is tested. Pushing needs write access with the key in use.
- **`_rogo/`** — the code map and control documents Rogo reads, on `<defaultBranch>` on
  origin. `/rogo-setup` drafts them in the repo.
- **One change request** end to end.
- On prod, or a named prod instance: nothing is mounted until the deploy (step 6).

## Taking a repo off a stack

The script adds; it does not remove a repo from one stack while keeping it on another.
By hand, for each stack:

1. The row (prunes the org tree above it when left empty):
   ```
   # local
   docker compose exec -T api pnpm --filter @rogo/api exec tsx scripts/register-repo.ts \
     remove --client <c> --customer <c> --product <p> --repo <r>
   # develop / prod: docker exec -i <api container> … the same
   ```
2. The bind lines for that product — `_repos`, and `_local/<repo>` — (and `${HOME}/.ssh` if
   nothing else on the stack needs it) from the stack's file (step 5 above).
3. Recreate that stack's api and worker so the mount goes away — local:
   `docker compose up -d --no-deps api worker`; develop: `rogo-deploy shyfox/rogo develop`, or
   the recreate the script does in step 6.
4. **Check the seed.** `apps/api/prisma/seed.ts` runs on every container start. If it names
   the repo, the row is back after the next restart — and a deployed stack runs the seed
   of the commit it was deployed from, so a fix to `seed.ts` only holds there after a deploy.
   Real product repos do not belong in the seed; this script registers them.

## Worked example — the NCR repos (prod)

```
scripts/setup-repo/setup-repo $SOURCE_ROOT/ncr/nexus git@github-ncratleos:ncratleos-swt-banking/nexus-branch-kiosk.git nexus-branch-kiosk --client soltech --project branch-kiosk --envs local --govern prod
scripts/setup-repo/setup-repo $SOURCE_ROOT/ncr/nexus git@github-ncratleos:ncratleos-swt-banking/nexus-model-admin.git  nexus-model-admin  --client soltech --project model-admin  --envs local --govern prod
scripts/setup-repo/setup-repo $SOURCE_ROOT/ncr/nexus git@github-ncratleos:ncratleos-swt-banking/nexus-pipeline.git     nexus-pipeline     --client soltech --project pipeline     --envs local --govern prod --env-path service/.env
rogo-deploy shyfox/rogo        # makes prod's binds take
```

- The product folder `$SOURCE_ROOT/ncr/nexus` is made by hand first — the script does not
  create products.
- ssh alias URL → no PR: a change request pushes `feature/…` to NCR's origin and stops.
- Org tree: client `soltech`, customer `ncr`, product `nexus`, project `branch-kiosk` |
  `model-admin` | `pipeline`, repo = the repo name.
- A re-run adopts the client and project of the row that already owns the clone path, so
  `--client` / `--project` matter the first time only.
- Each repo's `NPM_TOKEN` goes in `ncr/nexus/_local/<repo>/.env`. nexus-pipeline's app reads
  `service/.env`, so its file carries `service/.env`'s keys too, and `--env-path service/.env`
  puts it there.

## Gotchas met so far

| Symptom | Cause |
|---------|-------|
| `EACCES … mkdir …/_source/<customer>` in the fetch check | The container was created before the bind; step 6 now recreates local/develop. On prod: deploy. |
| `remote: Repository not found` | An https/`github.com` URL for a repo outside the App's installation. Use the ssh URL. |
| `ssh: Could not resolve hostname github-<alias>` | The alias is missing from `~/.ssh/config` on this box, or the stack does not mount `~/.ssh`. |
| `no symlinks (R12)` FAIL | The repo itself commits a symlink (NCR's `_docs` did). Remove it in the repo and push. |
| A removed row comes back | The seed re-creates it on container start (see "Taking a repo off a stack", step 4). |
| `npm ci failed on the environment, not the change: npm error code E401` | `_local/<repo>/.env` lacks the registry token the repo's `.npmrc` reads, or the worker cannot see the file (bind not mounted yet — on prod, until the deploy). See "The repo's env file". |
| `--govern prod-mac04` says its api is not running while it is | Before named instances were resolved from their `.env`, the script looked for `rogo-prod-mac04-api-prod-mac04-1`; the container is `rogo-prod-mac04-api-1` (its `ROGO_PROJECT`, prod's service names). Check `_prod-mac04/.env` has `ROGO_ENV=prod` and `ROGO_PROJECT`. |
