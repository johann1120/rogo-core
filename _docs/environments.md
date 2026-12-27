# Rogo Core environments

Core lives in `shyfox/rogo/_repos/rogo-core` beside `rogo-product` and `rogo-mvp`.
Core local reads its own checkout's `.env`. Set `ROGO_DATA_DIR` and `ROGO_GIT_DATA` to the
same absolute path under `shyfox/rogo/_local/rogo-core/data`. Keep Core's credentials,
volumes and Compose projects isolated from MVP. These are configuration defaults.
Deployments, ingress, provider credentials and machine access are still pending.

| Environment | Compose project | Host ports |
|---|---|---|
| Local | `rogo-core-local` | 19300 web, 19301 API, 19302 inspector, 19303 Postgres, 19304 Redis, 19305 Temporal, 19306 Temporal UI, 19307–19312 observability |
| Develop | `rogo-core-develop` | 19320 web, 19321 API |
| Automated tests | `rogo-core-e2e-1` | 19400 web, 19401 API, 19402 inspector, 19403 Postgres, 19404 Redis, 19405 Temporal |
| Production | `rogo-core-prod` | 19500 proxy, 19501–19510 infrastructure on loopback |

The site API (`/site/v1`) serves a customer's Product site on a separate mutual TLS listener.
It starts when `ROGO_GRANTS=stored`, `SITE_PORT`, `SITE_TLS_CERT_FILE`, `SITE_TLS_KEY_FILE`
and `SITE_TLS_CA_FILE` are set. Stored grants need an initial operator in
`ROGO_ALL_ACCESS_SUBJECTS`. The default `SITE_HOST` is `127.0.0.1`. Compose leaves this
listener unpublished. Each environment reserves a port for it.

| Environment | Site API port |
|---|---|
| Local | 19313 |
| Develop | 19322 |
| Automated tests | 19406 |
| Production | 4503 through the dedicated site tailnet identity only |

Local, tests and production each own a Docker network and storage volumes.
Internal service names, database names and queue names resolve within that project's
infrastructure. Develop uses Core local's network with a separate database, Redis
index and Temporal namespace. Its project setting is `SHARED_COMPOSE_PROJECT=rogo-core-local`.

Start with `pnpm install --frozen-lockfile` and `pnpm check:quick`. These need
no running services or live credentials. The seed leaves production repositories
unregistered by default. Only the explicit `ROGO_SEED_ROGO_REPOSITORIES=true`
setting registers Core itself. Tests use the local sample repository. The editor
bridge runs from this workspace and stores device credentials in
`rogo-core-mcp/credentials` under the user's configuration directory.
The reserved production URL stays inactive until private routing is configured.

## Local Product site

By default, Core reads the site's signing keys from Cloudflare Access. For a local fixture,
`SITE_ACCESS_KEYS_FILE` points to a JSON Web Key Set of public RS256 keys. Core still checks
the client certificate, signature, issuer, audience, token lifetime and stored grants.
Production rejects this setting at startup.

Run [site-local.ts](../apps/api/scripts/site-local.ts) from the Core checkout on the host.
It accepts only a seeded `rogo_site_local_*` database on `localhost` or `127.0.0.1` at
port 19303. With Core local Postgres, Redis and Temporal running and the workspace packages
built, these commands prepare a fresh database using the local Compose defaults and start
the listener.

```sh
(
  set -e
  db="rogo_site_local_$(date +%Y%m%d_%H%M%S)"
  docker compose -p rogo-core-local exec -T postgres createdb -U rogo "$db"
  export DATABASE_URL="postgresql://rogo:rogo@127.0.0.1:19303/$db"
  export REDIS_URL=redis://127.0.0.1:19304/13 TEMPORAL_ADDRESS=127.0.0.1:19305
  export NODE_ENV=development ROGO_SEED_ROGO_REPOSITORIES=false LOG_PRETTY=false
  export ROGO_GRANTS=stored ROGO_ALL_ACCESS_SUBJECTS='auth0|site-local'
  export AUTH0_ISSUER=https://local.invalid/ AUTH0_AUDIENCE=https://core.invalid
  export WEB_ORIGIN=http://127.0.0.1:19300 PROMPT_ROOT="$PWD/_docs/prompts"
  export HEALTH_TOKEN="$(openssl rand -hex 32)" WEBHOOK_RECONCILE_INTERVAL_MS=300000
  pnpm --filter @rogo/api db:migrate:deploy
  pnpm --filter @rogo/api db:seed
  pnpm --filter @rogo/api exec tsx scripts/site-local.ts
)
```

The script creates a private temporary directory, registers the site, enrols three people
and starts `https://127.0.0.1:19313`. It uses the real stores, scripted conversation turns
and a deterministic similar-work judge. Intake stops before launching downstream workflows.

In the Product checkout, set `PRODUCT_DATA=core` and copy the four `CORE_*` values from
`site_local.ready` into the server environment. Run `pnpm test:core-live` before browser
checks. The suite uses `control.sock` beside the client certificate to reset each case
to a fresh product and grants, emit a change or revoke write access.

The socket also takes the owner-controls fixtures, one command per connection, each answering
the current ids. A request id after the command is optional; without one it acts on the seeded
request.

| Command | What it does |
|---|---|
| `submit <id>` | Submits the request's open intake with a proposal of one change request, then tells the work policy |
| `draft <id>` | Links an unstarted draft change request to the request, so the Dispatcher can hold or start it |
| `commit <id>` | Records the first implementation commit on the request's change request |
| `review <id>` | Opens the final review with a preview, parks the change request on it and tells the work policy |
| `propose [sibling]` | A System proposes a bug, into the product or into a sibling product |
| `dispatch` | Answers the Dispatcher's report as `report` |

The listener runs no workflow worker; its task queue is `rogo-site-local`. In its place the
listener answers a change request's verdict itself: it records the closer as merged and completes
the change request, so Release lands and the request reads Finishing. Every other workflow call
goes to Temporal as usual.

For local browser checks, set `CORE_LOCAL_TOKEN_FILE` to the path of `viewer.jwt`,
`requester.jwt` or `owner.jwt` in that directory. Each lasts 30 days. The files
`expired.jwt` and `foreign.jwt` exercise expiry and a different audience. Keep the
directory private. After stopping the fixture, dispose of its temporary files and
dedicated test database.

## Historical MVP reference

The remainder describes the original MVP checkout. Its hosts, paths, commands
and service addresses do not apply to Core.

Four Rogo environments exist on the box — **local**, **develop**, **prod** and
**e2e**. Three of them share a machine and a port *scheme*, and nothing else:
separate compose projects, separate volumes, separate databases. The fourth,
**develop**, is three containers (api, worker, web) that *deliberately* share
**local's** Postgres, Redis, Temporal and observability — see "The develop
environment" below before touching either.

There is no "dev" environment. The three a person works with are **local**,
**develop** and **prod**; **e2e** is the isolated test stack `pnpm e2e:smoke` (and so
`pnpm check:all`) spins up for itself — one stack, `rogo-e2e-1` (`scripts/e2e-stack.sh`;
`--shards 1` is accepted and changes nothing, any other count is refused), built from the
working tree, running the 8 kept e2e files (3 api, 5 web; AGENTS.md, "Verifying work", lists
them and where every other kind of test lives — all of which run in `pnpm check` with no stack);
its api plays every hosted session from a script
(`AGENT_SESSION_SCRIPTED`, `harnesses/scripted/`), never a model. Local's compose project is `rogo-local` — renaming it from
`rogo-dev` meant migrating its named volumes, because a compose project's name
is the prefix of every volume it owns and a bare rename would have left the
database behind in `rogo-dev_pg_data`.
Getting the wrong one is the single most common way to answer a question about
"the data" incorrectly.

The e2e seed explicitly selects `dispatcher.decision: hold` and `dispatcher.stopAfter: none`
for its unattended smoke runs. These create-only global overrides are seeded only when
`ROGO_SEED_SAMPLE_REPO=true` and the local fixture exists; later explicit overrides survive a
seed rerun. Product defaults can therefore change without introducing a person-only release
stop into the smoke pipeline.

Deploy mechanics live in `_docs/deploy.md`; this file is only "what exists and
how do I reach it".

## Verify in dev. Prod is not a test environment

**You prove a change in dev. Prod receives code that is already proven.** A
deploy is how a working change reaches users — never how you find out whether it
works. If the only plan you have for confirming a fix is "deploy it and look",
the plan is wrong, whatever a plan file says.

The trap is a bug that looks prod-only. Almost none are. They are *configuration*
-only, and dev has a switch for the configuration:

| Looks prod-only because | Actually reproduces in dev with |
|---|---|
| dev runs `AUTH_BYPASS=true`, so auth never runs | `AUTH_BYPASS=false docker compose up` (`docker-compose.yml`) — real Auth0 on the HTTP **and** Socket.io paths |
| dev has no Caddy, so the ingress is untested | the dev `tailscale serve` origin on :5443 fronts web + api + `/socket.io` the same way |
| prod builds, dev hot-reloads | `docker compose build` then run the built image |

Before asking anyone to deploy, answer: *what would I learn from prod that dev
cannot tell me?* Usually the honest answer is "nothing", and the real reason is
that dev was down or awkward to configure. Fix dev instead.

Reach for prod only for what is genuinely singular about it: real user data, the
public Funnel ingress, real GitHub App deliveries, and the deploy mechanism
itself. Even then, dev goes first.

Before deployment the operator runs `scripts/prod-browser-check.mjs` against the
dev origin serving the working tree, with a separate `PROFILE_DIR` and
`SHOT_DIR` (command in `_docs/deploy.md`, browser-check section): the app signs
in and renders. Production is only the subsequent operational check. The
browser check is an operator step, not a change request's proof: a change
request never extends `scripts/prod-browser-check.mjs` and never proves planted
failures against it. A UI change proves itself with a component test beside the
page or panel it changes, the api stubbed — a jsdom spec, or a `*.browser.spec.tsx`
(vitest browser mode, a real Chromium) when the change is about layout — that fails
naming the regression and runs in `pnpm check`. The web e2e smoke set does not grow per
change (decision `dm-4-ui-changes-proved-by-component-test`).

Example — this is not hypothetical (2026-09-20): Socket.io handshakes were
rejected in production because `index.ts` handed `setupRealtime` a stub verifier
that always threw. It looked prod-only, since dev's `AUTH_BYPASS` short-circuits
before the verifier. It was not: `AUTH_BYPASS=false` makes dev take exactly that
path. See `_plans/socket-auth-in-production.md`.

## The one thing to know first

**The two clones are not interchangeable**, and neither is the checkout you edit.

| Clone | Role |
|---|---|
| `~/_source/shyfox/rogo/_repos/rogo-mvp` | the editing clone, on branch `develop`; runs **local** (`rogo-local`, bind-mounted, hot reload) |
| `~/_source/shyfox/rogo/_repos/rogo-mvp-develop` | develop's deploy checkout — the one `_repos/*-develop`; detached at the deployed SHA, builds from `_develop/builds/<sha>` |
| `~/_source/shyfox/rogo/_repos/rogo-mvp-prod` | prod's deploy checkout — the one `_repos/*-prod`, which is how `deploy` finds it; sits detached at the deployed SHA, and prod builds from `_prod/builds/<sha>` |

**Repos live in `_repos`, runtime state lives in `_<env>/`.** Deploy checkouts
and the editing clone are repos, so all are under `_repos` — and so are Rogo's
own clone of each governed repo (`<repo>.git`) and its CR worktrees
(`<repo>-worktrees/`), siblings of the edit repo. Everything an environment
accumulates — build worktrees, database dumps, what the harnesses write — is its
`_<env>/`, and never sits beside a checkout: anything under a repo root gets
walked by repo tooling, and eslint has died on a build worktree before.

```
_repos/     rogo-mvp  rogo-mvp.git  rogo-mvp-worktrees  rogo-mvp-develop  rogo-mvp-prod
_local/     data  backups                          (local's .env is in _repos/rogo-mvp)
_develop/   .env  mounts.yml  data  builds/<sha>
_prod/      .env  mounts.yml  data  backups  builds/<sha>
```

The rules behind that shape — one `SOURCE_ROOT` per box, one `DATA_DIR` per
environment, what containers may see, how a repo is added — are the
specification `_docs/repo-management.md`.

Both carry a `.env`, a `docker-compose.override.yml` and a `.deploy/`, so
nothing in a working tree tells them apart, and `docker compose ps` only
answers for the project of the directory it runs in.

Ask Docker, never the filesystem:

```bash
docker compose ls                       # every running project, with its config files
docker inspect rogo-api-1 \
  --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}'
```

## The environments

| | local | prod | e2e | develop | copy |
|---|---|---|---|---|---|
| `COMPOSE_PROJECT_NAME` | `rogo-local` | `rogo` | `rogo-e2e-1`, one stack (`scripts/e2e-stack.sh`) | `rogo-develop` | `rogo-copy` |
| Compose files | `docker-compose.yml` + `docker-compose.override.yml` | `docker-compose.yml` + `docker-compose.prod.yml` | `docker-compose.yml` + `docker-compose.e2e.yml` | `docker-compose.develop.yml` alone (`extends` the base) | `docker-compose.yml` + `docker-compose.copy.yml` (`scripts/prod-copy/copy.sh`) |
| Built from | the working tree, bind-mounted, hot reload | a detached worktree at `_prod/builds/<sha>` | the working tree | a built image at a SHA (`apps/api/Dockerfile`, `apps/web/Dockerfile`), no watch | the working tree, bind-mounted, hot reload |
| Postgres volume | `rogo-local_pg_data` | `rogo_pg_data` | its own, dropped by `e2e:stack:down` (`-v`) | **local's** — database `rogo_develop` inside `rogo-local_pg_data` | `rogo-copy_pg_data`, dropped by `copy:down` |
| Branch | `develop` | `main` | whatever is checked out | `develop` (a committed SHA) | whatever is checked out |
| Started by | `docker compose up` in the clone | `rogo-admin deploy prod` | `pnpm e2e:smoke` / `pnpm check:all` / `pnpm e2e:stack:*` | the admin, on every passed build of its tip; `rogo-admin deploy develop` | `pnpm copy:from <instance>` |
| Data | operator's seeded dev data | real | throwaway, re-seeded each run | throwaway; re-seeded on every start, `/cr-*` drives it | a copy of one production instance, rewritten ("A copy of prod" below) |
| Box | mac01 | **mac03** | mac01 | mac01 | mac01 |

A **named instance** is another kind, such as a second production instance `_prod-2/`, made only
by its folders (`_docs/repo-management.md` §2). It has its own compose project (`ROGO_PROJECT`,
never `rogo`), its own ports and its own `_prod-2/{data,backups,builds,admin}`. It is deployed
like prod, through the admin. One exists: `prod-mac04` on mac04
(compose project `rogo-prod-mac04`), the demo instance governing `rogo-demo`
(`_plans/central-admin/second-prod-instance-and-demo-repo.md`, `_docs/new-prod-box.md`).

A named production instance runs `NODE_ENV=production`, so its seed would register Rogo's own
repositories, `rogo-mvp` and `rogo-admin`, as prod's does — and two prods governing `rogo-mvp`
push `feature/cr-<n>-*` branches with independent CR numbers to one origin. So prod-mac04's
`_prod-mac04/.env` sets `ROGO_SEED_ROGO_REPOSITORIES=false`: the seed writes neither, and the
subscription assignments ("The Claude ⇄ GPT pairs" below) go on every repository present instead,
so a repository `setup-repo` registers gets them at the next api start. Unset or `true` is
prod's; outside production the key is ignored (`apps/api/prisma/seed-repositories.ts`).

Prod moved to mac03 on 2026-10-14 (`_plans/prod-to-mac03.md`). Each box also runs one
`rogo-box` project (`docker-compose.box.yml`) for what belongs to the machine rather than an
environment — today the janitor — and its own host check. mac01's `_prod/box` names `mac03`, so
`rogo-deploy status shyfox/rogo` typed on mac01 runs on mac03 (`_docs/deploy.md`). Rogo's admin runs on
mac01, its registry on mac02 beside the storage drive ("Images — built once per SHA" below).
Local, develop and the admin moved from mac02 to mac01 on 2026-12-06 (`_plans/rogo-to-mac01.md`).

`harness-runtimes/` is not bind-mounted in any stack: a harness runtime is installed
into the image for linux, so a change under it (a dsh bump) needs
`docker compose build api` even in dev (`harness-runtimes/README.md`).

### The develop environment

`rogo-develop` runs **only** `api-develop`, `worker-develop` and `web-develop`.
Everything else — Postgres, Redis, Temporal, Loki, Alloy, Tempo, Prometheus,
Grafana — is **local's**, reached over local's network (`rogo-local_rogo`,
joined as external). Six things keep the two apart: its own database (`rogo_develop`),
Redis logical DB `/1`, Temporal namespace `develop`, its own data dir, ports
+30000, and the `-develop` service names (compose publishes every service name
as a DNS alias on the network, so a second `api` would round-robin with dev's).
Traces are the one shared surface with no separation: develop's spans land in
local's Tempo interleaved with local's.

It is a **test** environment shaped like a **deployed** one: `NODE_ENV=development`
(so `AUTH_BYPASS=true` boots, `/api/dev/seeds` exists and the rig repo is seeded)
running a built image at a fixed SHA. **Every `pnpm cr:*` runs here by default**
(`scripts/cr-exec.sh`; `ROGO_CR_ENV=local` opts back to the editing clone), so a
PASS says something about a commit, not about a dirty working tree — and a run
of tens of minutes cannot be interrupted by an edit landing in someone's tree
meanwhile. It follows that cr:test comes *after* the work is merged to `develop`
and develop runs it — the admin deploys each passed build of develop's tip, or
`rogo-admin deploy develop` — never mid-change.

Every develop deploy is followed by the **post-deploy suites** (the design bench first), run by
develop's api as its own child and recorded against the build in the admin; promotion to
`prod-mac04` (and, as a warning, `prod`) reads that verdict. What runs, the run API
(`/api/dev/bench/runs`, never on production), how a newer deploy supersedes it and how to re-run:
`_docs/deploy.md`, "Post-deploy tests".

**A run holds develop.** A deploy recreates `api-develop`, and a `cr:test` running in
it through `docker exec` dies with it; develop's `DEPLOY_GUARDS=off` means nothing on
the box refuses. So the admin does not auto-deploy develop while it is busy: a hold,
change requests in flight, or a `tsx scripts/cr-*` process in
`rogo-develop-api-develop-1`. The `cr-*` skills also set the hold around a run —
`rogo-admin hold develop "<reason>"` before it, `rogo-admin release develop` after,
PASS or FAIL — so the moments between a run's CRs are covered too. A deploy that
waited goes within a minute of the release. An operator deploy into a busy develop
needs `--through-hold`.

**The editing clone can take develop down, and nothing warns.** Develop's
Postgres, Redis and Temporal belong to local's project, so a bare
`docker compose down` typed in the clone takes develop's infrastructure with it,
and `docker compose down -v` (or `pnpm slot rm`) **drops `rogo_develop`** along
with `rogo`. Survivable — the entrypoint re-migrates and re-seeds on the next
start — but a `cr:test` in flight is lost with its CR rows. To reset develop
alone: `docker compose -p rogo-develop -f docker-compose.develop.yml down`, then
`drop database rogo_develop` on dev's Postgres; the `create-db` one-shot and the
entrypoint rebuild it from the seed on the next `up`.

Develop's logs are shipped by **local's** Alloy (`docker/alloy/develop.alloy` plus
`docker-compose.develop-logs.yml`, which local's `.env` lists in `COMPOSE_FILE`),
so develop's observability depends on the local stack being up and on a line in
a gitignored file. Read them with `pnpm logs <cmd> --project=rogo-develop`, or
`rogo-deploy logs shyfox/rogo develop <cmd>`, which passes it for you. The same overlay
mounts develop's run audit into local's Grafana: the `Rogo develop (run audit)` datasource
(database `rogo_develop`) and develop's copy of the run-audit alerts, each over an empty
placeholder file in `docker/grafana/provisioning/` (`_plans/cr-retro/run-audit-service.md`, 4.2).

`COMPOSE_PROJECT_NAME` is required, not defaulted — `docker-compose.yml` fails
loudly without it. It comes from each clone's gitignored `.env`.

A bare `docker compose` typed in the clone is **local**. Prod is only ever
reached through `rogo-deploy <command> shyfox/rogo` — typed, or run by the admin —
whose recipe pins `-p rogo` on every call (`_docs/deploy.md`).

## A copy of prod

To see on mac01 what a production instance shows, and to confirm a fix there before any deploy:

```bash
pnpm copy:from prod              # Rogo's prod (mac03): the drive's newest hourly dump, no ssh
pnpm copy:from prod --fresh      # a pg_dump streamed from the box instead
pnpm copy:from prod-mac04        # a named instance: always pg_dump over ssh
pnpm copy:from <instance> --drive                     # also start the worker; every step on Null
pnpm copy:drive --route splash=<url>[,<key>] --assign developer=<agentId>
                                 # the worker, and a real model for that one step, this run only
pnpm copy:down                   # remove it all
```

It is its own stack, compose project **`rogo-copy`** (`docker-compose.yml` +
`docker-compose.copy.yml`, `scripts/prod-copy/`), never local's database: local's data, its rig
repo and develop (which shares local's Postgres) are untouched. Like local it runs the editing
clone, bind-mounted with hot reload, so a change in the working tree shows on the copy with no
commit and no deploy. Its ports are prod's **+40000** (table above); it is served at
`https://mac01.tail1bf17.ts.net:45443` while it exists. Everything it holds is under
`$SOURCE_ROOT/shyfox/rogo/_copy/` (`data`, `source`, `dumps`, its generated `copy.env` and
`app.env`); `copy:down` removes the project, its volumes, its tailnet origin and `_copy/`.

What it copies: the source's Rogo database (not Temporal's), and for every repository row its
`<repo>.git` and `<repo>-worktrees/` (rsync **from** the source box — nothing is written there),
each worktree repaired onto the copy's paths. Each repository's `origin` and `repo_url` name a
local bare mirror under `_copy/source/_mirrors/`, so a fetch, push or PR from the copy reaches
only that.

**Inert by default.** The api, worker and web load `_copy/app.env` (the clone's `.env` with every
credential, provider route and harness switch removed by name), not `.env`; there are no GitHub
App keys (git auth is the stub), no `~/.ssh` (an empty folder in its place), `AUTH_BYPASS=true`,
and no dispatch sweep, bot hook delivery, reaper, model judgement, merge-conflict proposal,
functional-area refresh or ticket triage sweep (a ticket board connection names a customer's live
Monday boards: `CONNECTOR_SECRET_KEY` is removed from `app.env`, so no stored token opens, and
`rewrite.sql` switches every connection off). No worker runs unless `--drive` is passed; with no `--route`, no provider
has a URL and every step runs on the Null agent. A route and an `--assign` last one `copy:from` or
`copy:drive`: each one first clears every provider URL and puts every step back on Null, then the
seed fills the routed provider's URL at boot and the assigned activity, at every scope, goes to
the agent named.

**Not byte-identical to the source.** After the restore `scripts/prod-copy/rewrite.sql` changes:
every absolute path (any text or JSON column) from the source's `SOURCE_ROOT` / `DATA_DIR` onto
`_copy/`; every `providers.base_url` cleared; every assignment onto the Null agent (System's own
steps kept), panels removed; the database setting overrides that would beat the copy's env
deleted, `dispatcher.acts` among them; bot hook subscriptions off, pending deliveries and outboxes
marked done; every ticket board connection disabled and the `product-tickets.enabled` override
removed (`copy:local` too); attempts `in_progress` → `cancelled`, open runs ended `stranded_reset`, live hosted
sessions parked, every lease dropped. The dev seed runs on every boot and adds what the working
tree's code owns (seeded agents' profiles, the postmortems and operations systems, the
OpenRouter decision entries) — the copy runs today's config on the source's data. It also adds
the rig repo `rogo-mvp-test` and its org tree; `after-boot.sql` removes those after every `up`.
Rows sealed with a key only the source has (`BOT_HOOKS_SECRET_KEY`, and a ticket board's Monday
token under `CONNECTOR_SECRET_KEY`) read as unavailable. A bug in
any of these may not reproduce on the copy.

**Redo and restart work; signals do not** — on the `copy:from` stack. (`pnpm copy:local` brings the
runs along; see "A production instance's data in local".) The source's Temporal history is not
copied to the throwaway stack (its worker would resume prod's workflows). So each copied change request gets a placeholder
workflow `cr-<id>` in the copy's own Temporal, started on a queue no worker polls and terminated
at once, its memo carrying the CR's generation. A redo or restart then finds a closed run and
starts the next generation the usual way (`CrRecovery.redoFrom`), on the copy's worker with
`--drive`. A copied CR waiting on a signal (an answer, an approval) cannot be answered on the copy:
redo it.

`scripts/prod-copy/baseline.sh record|compare` records what the copy must not change (this box's
projects and volumes, local's and develop's CR and work-item counts, the rig's and Rogo's
`_repos/`, each source's dump folder and commit counter) in `copy-baseline.json` beside `_copy/`,
and diffs a fresh reading against it. `scripts/prod-copy/copy.test.sh` (in the post-deploy `tests` suite, `scripts/test-deploy.sh --post-deploy`)
holds the script's decisions to that.

### A production instance's data in local

**`pnpm copy:local <instance>` does all of this, and brings the runs.** Besides Rogo's database and
the governed repos, it dumps the source's two Temporal databases and restores them whole as
`temporal_copy` / `temporal_copy_visibility` on local's Postgres, served by their own Temporal,
`temporal-copy` (`docker-compose.copy-local.yml`, added to `COMPOSE_FILE` in `.env`); local's api and
worker use it while the copy is in place. Assignments, provider routes, open attempts and open runs
are kept as the source had them (`rewrite.sql` with `keep_runs`). So a copied change request carries
on in local: an open question is answered here and its step goes on, a running step is retried on
local's worker. Local's own Temporal, and develop's `develop` namespace on it, are not touched.
`pnpm copy:local back <backup.dump>` restores local's data and points it at its own Temporal again.
Local's worker must poll the source's task queue (`rogo-v<WORKFLOW_VERSION>`); the script warns when
a running copied workflow sits on another. Design: `_plans/copy-local-runs-carry-on.md`. The by-hand
steps below are the data-only copy, without the runs.

To see a production instance at local's own origin (`https://mac01.tail1bf17.ts.net:5443`), restore
its database into **local's** `rogo` database. This **replaces local's data**; develop's
`rogo_develop` and the admin's databases on the same Postgres are not touched. It is done by hand,
in the editing clone, in this order. Example: `prod-mac04`, which governs `rogo-demo`.

1. **Back up local** (the way back):
   ```bash
   B=~/_source/shyfox/rogo/_local/backups/pre-<instance>-copy-$(date +%Y%m%dT%H%M%S).dump
   docker exec rogo-local-postgres-1 pg_dump -U rogo -Fc -d rogo > "$B"
   docker exec -i rogo-local-postgres-1 pg_restore -l < "$B" | grep -c "TABLE DATA"   # > 0
   cp docker-compose.override.yml ~/_source/shyfox/rogo/_local/backups/docker-compose.override.yml.pre-<instance>-copy
   ```
2. **Get the dump.** The one `pnpm copy:from <instance>` leaves in `_copy/dumps/<instance>.dump`, or
   straight from the box (read-only, streamed):
   `ssh mac04 'PATH=/usr/local/bin:$PATH docker exec rogo-prod-mac04-postgres-1 pg_dump -U rogo -Fc -d rogo' > /tmp/<instance>.dump`.
3. **Copy its governed repos** onto mac01 at the same path (local's `SOURCE_ROOT` is the source's,
   `/Users/johann/_source`), repair the worktrees, and point `origin` at a local mirror so nothing
   reaches GitHub — local's containers mount `~/.ssh`:
   ```bash
   R=~/_source/shyfox/rogo-demo/_repos
   rsync -a -e 'ssh -o BatchMode=yes' mac04:$R/rogo-demo.git/ $R/rogo-demo.git/
   rsync -a -e 'ssh -o BatchMode=yes' mac04:$R/rogo-demo-worktrees/ $R/rogo-demo-worktrees/
   for w in $R/rogo-demo-worktrees/*/; do git -C $R/rogo-demo.git worktree repair "${w%/}"; done
   git clone -q --mirror $R/rogo-demo.git $R/rogo-demo-mirror.git
   git -C $R/rogo-demo.git remote set-url origin file://$R/rogo-demo-mirror.git
   git -C $R/rogo-demo.git remote set-url --push origin file://$R/rogo-demo-mirror.git
   ```
4. **Bind the repos into local**: in `docker-compose.override.yml`, beside the rig's `_repos` line,
   under both `api` and `worker`:
   `- ${ROGO_SOURCE_ROOT}/shyfox/rogo-demo/_repos:${ROGO_SOURCE_ROOT}/shyfox/rogo-demo/_repos`.
5. **Restore and rewrite**, with api, worker and web stopped (`DATA_DIR` moves from the source's to
   local's; `SOURCE_ROOT` is the same, so paths under it stay):
   ```bash
   docker compose stop api worker web
   P() { docker exec -i rogo-local-postgres-1 psql -v ON_ERROR_STOP=1 -U rogo "$@"; }
   P -d postgres -qAtc "select pg_terminate_backend(pid) from pg_stat_activity where datname='rogo' and pid<>pg_backend_pid()"
   P -d postgres -qc "drop database rogo" -c "create database rogo owner rogo"
   docker exec -i rogo-local-postgres-1 pg_restore -U rogo -d rogo --no-owner --no-privileges --exit-on-error < <dump>
   P -d rogo -q -v src_root=/Users/johann/_source -v src_data=/Users/johann/_source/shyfox/rogo/_prod-mac04/data \
     -v copy_root=/Users/johann/_source -v copy_data=/Users/johann/_source/shyfox/rogo/_local/data \
     < scripts/prod-copy/rewrite.sql
   P -d rogo -qc "update organization.repositories set repo_url='file://$R/rogo-demo-mirror.git' where clone_path='shyfox/rogo-demo/_repos/rogo-demo'"
   ```
   `rewrite.sql` is the copy's: provider URLs cleared, every assignment on Null, the overrides that
   would make dispatch act deleted, bot hooks off, open runs closed (see "A copy of prod" above).
   Local's seed refills provider URLs from its `.env` at the next start. Local runs agents, so
   `copy:local` then drops the rewrite's Null assignment rows (every scope but a change request's),
   and the seed fills the global ones from local's own policy (`ROGO_DEFAULT_HARNESS`) at boot.
   **Claude Code's transcripts** come next, or a copied session fails its resume with "No
   conversation found": a transcript sits under `<DATA_DIR>/harness/claude_code/projects/<slug(cwd)>/`,
   and the rewrite moved every cwd. `scripts/prod-copy/transcripts.mjs` renames each folder to the
   slug of its rewritten cwd, rewrites the paths inside, and merges it into local's:
   ```bash
   S=~/_source/shyfox/rogo/_local/data/harness/claude_code/.projects-from-<instance>
   rsync -a -e 'ssh -o BatchMode=yes' mac04:<src_data>/harness/claude_code/projects/ $S/
   node scripts/prod-copy/transcripts.mjs $S ~/_source/shyfox/rogo/_local/data/harness/claude_code/projects \
     <src_data> /Users/johann/_source /Users/johann/_source/shyfox/rogo/_local/data /Users/johann/_source
   ```
   `pnpm copy:local` and `pnpm copy:from` do this themselves (`copy_transcripts`, `lib.sh`).
6. **Placeholder workflows**, so Redo and Restart work on the restored change requests (local's
   Temporal has no history for them), then start local:
   ```bash
   P -d rogo -Atc "select cr_id, generation from change_requests.cr where doc ? 'progress'" | while IFS='|' read -r id gen; do
     memo=""; [ "$gen" -gt 0 ] && memo="--memo rogoGeneration=$gen"
     docker compose run --rm --no-deps -T temporal-bootstrap "temporal workflow describe --address temporal:7233 -n default -w cr-$id >/dev/null 2>&1 && exit 0
       temporal workflow start --address temporal:7233 -n default -w cr-$id --type copiedFromSource -t rogo-copy-placeholder $memo >/dev/null &&
       temporal workflow terminate --address temporal:7233 -n default -w cr-$id --reason 'copied from <instance>' >/dev/null" </dev/null
   done
   docker compose up -d --wait --wait-timeout 600 api worker web
   ```
   The `</dev/null` matters: `docker compose run` reads stdin and would eat the loop's input.

Local's seed runs on that start and adds back the rig repo `rogo-mvp-test` and its org tree, so
local still governs the rig beside the restored repos.

**Back to local's own data:** stop api, worker and web; drop and create `rogo`; `pg_restore` the
backup from step 1; put the override back from its backup; start them again. The copied repos under
`~/_source/shyfox/rogo-demo/_repos/` (`rogo-demo.git`, `rogo-demo-worktrees/`,
`rogo-demo-mirror.git`) can then be removed; the editing clone `rogo-demo/` beside them was there
before and stays.

Last done 2026-11-03: `prod-mac04` into local; backup
`_local/backups/pre-prod-mac04-copy-20261103T155641.dump`.

## Temporal limits

One file sets the size and history limits of every Temporal server Rogo runs:
`docker/temporal/dynamicconfig.yaml`, mounted into the `temporal` service by
`docker-compose.yml`. No override file changes that mount, so local, prod and the e2e stack
read the same file. `apps/api/test/unit/shared/temporal-dynamic-config.spec.ts` holds each key
at its value. Why each value is set where it is: `_plans/raise-temporal-limits.md`.

| Key | Value | 1.31 default |
|---|---|---|
| `limit.blobSize.error` / `.warn` | 3.5 MiB / 2 MiB | 2 MiB / 512 KiB |
| `limit.memoSize.error` / `.warn` | 3.5 MiB / 64 KiB | 2 MiB / 2 KiB |
| `system.transactionSizeLimit` | 8 MiB | 4 MiB |
| `limit.historySize.suggestContinueAsNew` | 4 MiB | same |
| `limit.historyCount.suggestContinueAsNew` | 4,096 | same |
| `limit.historySize.error` / `.warn` | 50 MiB / 10 MiB | same |
| `limit.historyCount.error` / `.warn` | 51,200 / 10,240 | same |

- **The blob limit cannot go past 4 MiB.** That cap is not set in config. The frontend's gRPC
  server accepts at most 4 MiB per message (gRPC-go's default; Temporal 1.31 sets no
  `MaxRecvMsgSize`), and no key raises it. The other gRPC ceilings are higher: internode traffic
  allows 128 MB, and the SDK accepts 128 MB of incoming messages (`TEMPORAL_MAX_INCOMING_GRPC_BYTES`
  is left unset). An activity result over the blob limit fails with "Complete result exceeds
  size limit."
- **Step outputs reach the CR workflow only as a projection.** `loadStepOutputsFn` returns the
  four fields the workflow reads of an earlier step's output: `assuranceLevel`,
  `assuranceLevelPinned`, `oneWayDoor` and `depth`
  (`change-requests/core/domain/step-output-projection.ts`). `synthesizePhasesFn` loads the
  planner's whole output itself, by record id. The total size of a CR's outputs therefore never
  reaches a Temporal limit. The size of one step's output still can.
- **Develop has no Temporal of its own.** It runs on local's, in namespace `develop`. Its limits
  are therefore whatever copy of the file the editing clone mounted into local's `temporal`, not
  the file at develop's deployed SHA (`_rogo/deploy.sh`, `shared_infra_up`).
- **A changed file needs a recreated `temporal`.** The server polls the file. But the mount is a
  single-file bind mount, and a write that replaces the file (git checkout, an atomic save) leaves
  the container on the old inode. Check the file inside the container:
  `docker compose exec temporal cat /etc/temporal/config/dynamicconfig/docker.yaml`. If it is
  stale or missing, run `docker compose up -d --force-recreate --no-deps temporal`.
  `pnpm logs grep 'dynamic config'` shows each key as the server loads it. The warn levels are
  logged by the same service (`pnpm logs temporal`).
- **`pnpm temporal:probe -- --mb 1 --mb 3.68`** checks which result sizes a stack's server
  accepts. It runs one throwaway workflow per size on its own task queue against that stack's
  real server, and prints `<n> MB pass` or `<n> MB FAIL <server error>`. Sizes are decimal MB.
  It goes through `scripts/cr-exec.sh` like the `cr:*` scripts, so `ROGO_CR_ENV=local` points it
  at local's Temporal.

## Ports

One scheme, so a number tells you the stack:

- **prod** — the base numbers in `docker-compose.yml`, re-bound to `127.0.0.1`.
- **local** — the same numbers **+10000** (`docker-compose.override.yml`, box-local and gitignored).
- **e2e** — its own block (`docker-compose.e2e.yml`), so a test run can never hit dev or prod. It
  publishes web, api, node inspect, postgres, redis and temporal only: it runs no loki, alloy,
  tempo, prometheus, grafana or temporal UI (their `e2e-off` profile is never enabled), so it has
  no Grafana, `pnpm logs` does not reach it, and its containers are read with
  `docker logs rogo-e2e-1-<service>-1`. A scoped verification stack (`rogo-v-<id>`,
  `ROGO_E2E_PORT_BASE`) takes a 32-port block of its own instead.
- **develop** — prod's numbers **+30000** for the two ports it publishes (`docker-compose.develop.yml`);
  `+20000` is `scripts/slot.sh`'s block, and slot 4's higher bases reach above 30000, so a
  third develop port cannot be assumed free.
- **a named production instance** (`_prod-2/`, `_docs/repo-management.md` §2) — its own block,
  set in its `.env` as the eleven `PROD_*_PORT` keys that `docker-compose.prod.yml` publishes
  (`127.0.0.1:${PROD_<X>_PORT:-<prod's number>}:<port>`). There is no default: the recipe
  refuses a prod-role folder not named `prod` that lacks any of them. Register the block in
  `ports.md` like every other stack.
- **a copy of prod** (`rogo-copy`, "A copy of prod" below) — prod's numbers **+40000**, bound to
  `127.0.0.1` (`docker-compose.copy.yml`, the numbers written by `scripts/prod-copy/copy.sh`).

| Service | prod | local | e2e | develop | copy |
|---|---|---|---|---|---|
| web | (behind proxy) | 13500 | 3600 | **33500** | 43500 |
| api | (behind proxy) | 14500 | 4600 | **34500** | 44500 |
| proxy (Caddy) | 8080 | — | — | — | — |
| postgres | **5436** | **15436** | **5437** | dev's (database `rogo_develop`) | **45436** |
| redis | 6381 | 16381 | 6382 | dev's (logical DB `/1`) | 46381 |
| temporal | 7233 | 17233 | 7234 | dev's (namespace `develop`) | 47233 |
| temporal UI | 8233 | 18233 | — | dev's | 48233 |
| loki | 3501 | 13501 | — | dev's | 43501 |
| tempo | 3502 / 4317 / 4318 | 13502 / 14317 / 14318 | — | dev's | 43502 / 44317 / 44318 |
| prometheus | 9595 | 19595 | — | dev's | 49595 |
| grafana | 3505 | 13505 | — | dev's | 43505 |
| node inspect | — | 19229 | 9230 | not published | 49229 |

Everything is bound to `127.0.0.1`. Tailscale is the only ingress, and the
public internet reaches three funneled paths, all on `:8443` and each checked
against its own signature secret: prod's GitHub App webhook `/api/github/webhook`
on mac03; on mac01 the rig's App webhook `/develop/api/github/webhook` (develop)
and the admin's repo webhook `/hooks/github`.

Grafana's **Audit** folder — the *Run audit* and *Runs* dashboards and the run-audit alert
rules — reads the stack's own Postgres as `grafana_rogo_ro`, which may read the run audit's
views in `run_insights` and nothing else (`rule.grafana-reads-run-audit-only`). The api's entrypoint gives the
role its login from `GRAFANA_ROGO_RO_PASSWORD`; the role is cluster-wide, so local's stack sets
it for develop's database too. Without the key the role has no login and the folder's panels
cannot connect.

The box's ports are also registered in the master registry at
`$SOURCE_ROOT/ports.md` (today `~/_source/ports.md`), alongside the
unrelated projects this box hosts — check there before taking a new one.
Rogo's rows there cover all four stacks and the copy of prod, the admin's two ports (14710, 14711) and the
Tailscale serve/funnel entries, which are what the outside actually reaches.

## URLs

| | local | prod | develop | copy |
|---|---|---|---|---|
| App | `https://mac01.tail1bf17.ts.net:5443` | `https://mac03.tail1bf17.ts.net:4443` (on mac03) | `https://mac01.tail1bf17.ts.net:6443` | `https://mac01.tail1bf17.ts.net:45443`, while a copy exists |
| Fronted by | `tailscale serve --https=5443` | `tailscale serve` → Caddy on 8080 | `tailscale serve --https=6443` (`/` → 33500, `/api` + `/socket.io` → 34500) | `tailscale serve --https=45443` (`/` → 43500, `/api` + `/socket.io` → 44500), set by `copy:from`, removed by `copy:down` |
| Auth | `AUTH_BYPASS=true` — any tailnet device is the operator | Auth0 | `AUTH_BYPASS=true`, same posture as dev | `AUTH_BYPASS=true` |
| Grafana | `:13505` on the box | `https://mac03.tail1bf17.ts.net:3505` | local's (`https://mac01.tail1bf17.ts.net:13505`) — the web's run-time `BROWSER_GRAFANA_URL` | `:43505` on the box |

Prod's values are in `_prod/.env` on the box, develop's in `_develop/.env` (each mode 600,
env and secrets in one file); local's are in the editing clone's own `.env` (gitignored, 600 — where
`docker compose` reads it without being told), with its ports and `_repos` binds in the box-local
`docker-compose.override.yml`. The web reads its browser-facing URLs at run time
(`BROWSER_API_URL`, `BROWSER_GRAFANA_URL`, through `apps/web/src/env.ts` only), so one web image
serves any origin.

## Images — built once per SHA

Develop's and prod's images are built once per commit, on a build box that serves no stack,
by Rogo's admin. The admin is `rogo-admin`, its own repo and a repository of product rogo
(`$SOURCE_ROOT/shyfox/rogo/_repos/rogo-admin`): prod Rogo governs it as it governs rogo-mvp,
through change requests, and the operator deploys it. No Rogo stack binds its running checkout
(`_docs/repo-management.md` §1a C, §6). It administers Rogo only — a governed repo's
previews stay Rogo's (`_rogo/deploy.yaml`).

| | |
|---|---|
| The admin | compose project `rogo-admin` on mac01 (services `admin` and `backups`), run from `$SOURCE_ROOT/shyfox/rogo/_repos/rogo-admin-prod` with `_prod/services/rogo-admin/compose.mac01.yml` (`REGISTRY_API_URL` at mac02); `127.0.0.1:14710`, on the tailnet as `https://mac01.tail1bf17.ts.net:14710` |
| Its ledger and logs | the ledger is database `rogo_admin` on local's Postgres (builds, deploys, holds; joined over `rogo-local_rogo`, as develop is); logs in `$SOURCE_ROOT/shyfox/rogo/_prod/services/rogo-admin/data/`: `builds/<id>.log`, `deploys/<id>.log` |
| The registry | the admin's `registry` service (CNCF Distribution), run on mac02 beside the drive, on `127.0.0.1:14711`, on the tailnet only as `mac02.tail1bf17.ts.net:14711`; its data on the storage root, `<root>/rogo-admin/registry` (`ROGO_STORAGE_ROOT` in the admin's `.env`; the drive is Storage01, an external SSD on mac02 — `_docs/repo-management.md` R17) |
| The build box | `BUILD_BOX` in the admin's `.env`, a tailnet host — moving builds is that one line. It builds in `$HOME/_source/shyfox/rogo/_prod/services/rogo-admin/builds/` |
| The CLI | `rogo-admin`, on mac01: `build`, `builds`, `deploy`, `rollback`, `deploys`, `hold`, `release`, `drop-held`, `status` (`rogo-admin help`) |

**A push to `develop` builds the commit.** A CR merge, the operator's push and a merge on
github.com all reach the admin's webhook. The admin queues the pushed SHA and runs one build at
a time on the build box, over ssh: a worktree at the SHA, `pnpm install`, `pnpm check`, both
images built, labelled and pushed, the two digests recorded, then the images removed from the
build box by ID. The latest is built and the other stopped: a newer push supersedes older queued
tips (a build typed with `rogo-admin build` never is), and any new build — a push or
`rogo-admin build` — stops the one running (another SHA): its ssh ended, its leftovers on the build
box reaped, its row `superseded`. A build still running after 90 minutes is stopped and failed, and
a stopped build whose ssh hangs is let go after 30 s, so nothing holds the builder. Every 10 minutes a sweep queues develop's tip
when no build of it is passed, failed, queued or running — the net for a lost delivery; a red tip
is rebuilt only by `rogo-admin build <sha>`. A build lost to
an admin restart is marked `interrupted`, its leftovers on the build box killed, and queued
again. `rogo-admin builds` lists them, with the stage a failed one stopped at.

**A deploy of a SHA with a passed build runs neither `pnpm check` nor a build.** The admin's
agent pulls both images onto the box by their recorded digests before the deploy, and hands the
two references to it. The recipe itself never pulls and never calls the admin. See
`_docs/deploy.md`, "Images from the admin".

**Develop is deployed without a command.** After a passed build of the newest develop tip, the
admin deploys it to develop once (`AUTO_DEPLOY_DEVELOP`, default `true`), unless develop is busy
("The develop environment", above); a busy count it cannot read counts as busy. A busy
develop gets a `held` deploy, re-checked every minute and deployed when idle; a newer passed tip
takes its place. Prod is never deployed automatically (`AUTO_DEPLOY_PROD`, default `false`). A
refused or failed auto-deploy is not retried; the next tip is a new one. `rogo-admin status` shows, per environment, the SHA it serves, the hold and
what waits.

The behavioural switches among those values (sweep intervals, timeouts, caps — not secrets, URLs
or ports) are declared in the settings registry, one declaration per variable in
`apps/api/src/platform/core/domain/settings/<functional area>.ts`, naming its `env` variable. The
variable stays a layer: code default, then the environment's value, then a database override
saved on the Settings page at global scope. So each environment keeps its own values from its
env file and compose — the e2e stack's 5 s sweeps and `BOT_HOOK_DISPATCH_MS=0`, prod's
`ROGO_DEFAULT_HARNESS=dsh` — and an override beats them in that environment's database alone.

## Can this stack process work? — the system status

`/livez` answers "is the process up". It says nothing about whether the stack
can actually run a change request — a stack with no global activity assignments
looks perfectly healthy and fails at the first request, in a log nobody reads.

`GET /api/system-status` (behind the same `/api` auth as everything else)
answers the other question. It returns one status plus every readiness check,
each with what is wrong and where to fix it:

| Status | Meaning | Work flows? |
|---|---|---|
| `operational` | every check passes | yes |
| `degraded` | something is wrong, nothing blocking | yes |
| `down` | a blocking check failed | no — new work is refused, in-flight work runs on |

Worst wins, and that is the only rule. The **only** blocking check today is
`assignments.global` (every activity has a global assignment — a new activity type, such as
`detailed_design` and its three reviewers, gets its global row from the seed on the next boot,
in every environment); the
infrastructure ones — `probe.db`, `probe.redis`, `probe.temporal`,
`schema.migrations`, `temporal.worker_queue`, `providers`, `workflows.replay` — report `degraded` and never
refuse work, because a one-second probe budget must not stop a pipeline.
`assignments.independence` reports `degraded` too: a configured reviewer that breaks what the
independence policy (`review-and-ship.independence.l1|l2|l3`, default `none`) asks at its scope —
in its producer's model family under `family`, or on its producer's panel under `agent` or
`family`. A save that would do that is refused, so it names a row that got there another way (the
producer's agent changed, a family edited, the seed, the policy raised); the run goes ahead with a
warning on its record (`_docs/mvp_design_agent_system.md` §7, Reviewer independence).

`repos.env` is one aggregate, nonblocking check for every governed repository. It compares the
canonical `<product>/_local/<repo>/.env` with required key names from the repository's tracked
`.env.checks.example` and mandatory `.npmrc` expansions (`${NAME}`); optional `${NAME?}`
expansions are excluded. Without the dedicated example it retains setup-repo's legacy key
source, the edit clone's configured `verification.envPath`. It reads the cached default branch
without fetching, falling back per missing file to the edit clone; unreadable metadata is a
warning, never evidence that no keys are required. Missing and empty names appear per repository
in the status detail and shell disclosure; values never appear. A repository requiring no keys
passes. A failure reports `degraded` and permits work; repair the canonical checks file and
rerun setup-repo to refresh the edit clone's copy.

`providers` asks every model provider this stack runs on. It fails when an enabled provider
with a URL does not answer its probe (`GET <url>/models`, the reason and its class named) or
is keyed and `ROGO_PROVIDER_<ID>_KEY` is not in this box's env. It lists, without failing, a
disabled provider, one with no URL on this box ("set it on the Providers page"), and every
env `ROGO_PROVIDER_<ID>_URL` no provider row has — the seed copied the URLs into the rows
once, so such a value is read by nothing (prod's `ROGO_PROVIDER_OLLAMA_URL`). The list is
the check's detail, passed or not. A provider that is down fails the steps that run on it,
at once and naming it; everything else runs on. To prove one end to end, run
`pnpm provider:check <id>` (`_docs/code-harness-architecture.md`, Gates).

`model_uses` asks, for every model use Rogo calls directly (the Model uses page: Ask's
`ask.<purpose>`, Decide's `decide.<purpose>`), whether one of its refs — the use's entry and
fallbacks; for Ask, else the purpose's model, else `ROGO_ASK_MODEL` — names a provider with a
row, enabled, with a URL and its key on this box, that answers its probe (the `providers`
check's own probes). It fails naming each **required** use (`required` in
`models/core/model-uses/catalog.ts`: `ask.change_impact`, `ask.similar_work`,
`ask.suggest_functional_areas`) as `required <use> resolves to nothing — <why>` (no entry, no URL,
probe down, the use unreadable), and as `required <use> never succeeded — …` when that purpose's
last 5 `models.model_asks` rows all ended other than `ok`, with the count and since when (fewer
than 5: no verdict). Only rows newer than the purpose's newest `no_model` count: a `no_model` was
the configuration then, which the resolution line judges for now, so a fixed route is never failed
on the `no_model`s from before the fix. A use that is not required — every `decide.*` while none acts, so prod's
`typesafe/jev-1.13.0` with no TypeSafe URL — is an informational line and fails nothing.
The retired `ask.overlap_score` declaration is informational: deterministic conflict scoring
replaced its model calls, so its historical failures do not degrade readiness. Change-impact
can reduce oversized evidence through coverage-checked summaries on the pinned Ask execution,
within the existing capacity limits and one shared deadline (`_docs/storage-layer.md`, Ask execution audit).
Non-blocking. A production deploy's `verify()` fails on the first kind only
(`apps/api/scripts/check-model-uses.ts`, reading the running api's report); develop shows it as
`WARN`. Fixed on the Model uses page.

`workflows.replay` reads the invariant monitor's last sweep, which asks every in-flight change
request's workflow whether its task replays (`_docs/observability-framework.md`, the invariant
monitor). It fails, naming each change request with its attempt and Temporal's reason, when the
last sweep found one that cannot — redo it from the step it is at — and when the last sweep is
older than three intervals (the monitor stopped). It passes, saying so, before the first sweep and
where the monitor does not run in the api (`INVARIANT_MONITOR_INTERVAL_MS=0`; the
Temporal-scheduled mode sweeps in the worker, whose sweep the api cannot read). Non-blocking: a
wedged workflow strands its own change request, never the stack.

`dispatch.heartbeat` reads the Dispatcher's sweep loop in the api (`dispatch/core/pulse.ts`, the
record the loop keeps; `dispatch/core/loop.ts`). It fails when the last successful pass is older
than three sweep intervals (`dispatcher.sweepMs`), naming its age and, when the pass after it
failed, that failure (`dispatch.sweep.failed`); before the first pass the age runs from the loop's
start, so a fresh api is given three intervals. `dispatcher.sweepMs=0` creates no timer and reads
as disabled, never stale; a process that runs no loop passes, saying so. Sweep health only: one
customer's failed evaluation inside a completed pass (`dispatch.sweep.customer_failed`) does not
fail it. Non-blocking: a stalled Dispatcher starts and resumes nothing; running work goes on.

`dispatch.held` names, per customer, what holds every start of the Dispatcher — `switched_off`
(`dispatcher.acts` off), `no_new_work` (the system status lets no new work start) or
`hourly_cap` (`DISPATCH_MAX_STARTS_PER_HOUR` reached) — and since when, as `<customer>: <reason>
since <ISO time> (<age>)`. It reads each evaluation's `held` (the one in `dispatch.evaluated`) from
the api's in-process record: the same reason keeps its time across passes, another starts it anew,
a pass with none clears it, and a restart starts the time again from its first pass. Non-blocking.

You never have to curl for it: **the banner in the app's shell says it on every
page**, one line per failed check, each linking to where it is fixed. `down`
keeps auth, the status endpoint and the admin pages open on purpose — that is
what makes a red system correctable.

Per environment:

- **local / develop** — seeded by `prisma/seed.ts` on every container start, so
  they come up `operational`. A `down` local stack almost always means the seed
  did not run (schema behind → `pnpm --filter @rogo/api db:migrate:deploy` in
  the api container, then re-seed).
- **e2e** — the isolated stack seeds itself; `operational` is part of a working
  run.
- **prod** — a first bring-up is `down` by design: nothing is assigned until
  somebody assigns it. Deploy, then open **Activities** at global scope and use
  **Apply the default policy**, which writes every missing global assignment in
  one action.

Two transports, one report: `GET /health` (behind the machine secret) answers
200 only when `operational` and 503 otherwise. **Nothing may adopt `/health` as
a container healthcheck** — compose and `scripts/stack-verify.sh` probe
`/livez`, and they must keep doing so, or a stack that is merely unassigned
gets restarted or rolled back.

Design: `_plans/system-processing-status.md`.

## Which instance, which image — the deployment snapshot

The shell's instance name and its image list come from `GET /api/deployment` (behind `/api`
auth, read-only, a person's only; `page`, `size`, `tracks=own|all`, `webSha`). The api answers it
from a **file**, never from the admin: an instance never connects to rogo-admin
(`_docs/mvp_architecture.md`, "Security boundary"). The admin's agent writes the instance's
snapshot into the instance folder, `_<env>/admin/deployment.json`, replacing it atomically. Compose
binds that `admin/` directory read-only into the api at `/run/rogo/admin`; on local it is
`ROGO_ADMIN_DIR` (`<product>/_local/admin`), and with that unset it is an empty volume.

| Key (api) | Default | What |
| --- | --- | --- |
| `ROGO_INSTANCE_NAME` | unset → `ROGO_STACK` (`rogo-local`) | The name in the header; the deployer hands it over, as `DEPLOY_SHA`. Set, a snapshot naming another instance is refused |
| `ROGO_INSTANCE_ID` | unset | The admin's id; set, a snapshot of another id is refused |
| `ROGO_DEPLOYMENT_FILE` | `/run/rogo/admin/deployment.json` | Where the api reads the snapshot |
| `ROGO_DEPLOYMENT_STALE_SECONDS` | `180` | Older `written_at` = stale: 3× the admin's 60 s auto-deploy loop, which rewrites every deployed instance's snapshot |

What each environment shows:

- **local** — **Working tree**: its `DEPLOY_SHA` is `dev` (or a short SHA), not a full SHA, so no
  image is claimed and no comparison is made (`unavailableReason: working_tree`); the image rows
  are still listed when a snapshot is there. A local whose `DEPLOY_SHA` is a full revision, under
  a snapshot of role `local`, stays a working tree and is compared as that revision.
- **develop, prod** — the running row is marked **Running here** from the api's own `DEPLOY_SHA`
  and the web's, which the web passes as `webSha`. The snapshot never says what runs. Different
  api and web builds are reported (`running.mixed`, status `unknown`) and never highlighted as
  one pair. A running image the snapshot has no row of is still listed, with no build id.
- **e2e, slots** — no snapshot: the name (`ROGO_STACK`) and **Update status unavailable**
  (`no_snapshot`).

Where the rows come from and what "behind" means — all computed by the admin, from its own rows:

- **Instance names.** An instance is a record in the admin's inventory (`rogo-admin instance
  list`): a name (`develop`, `prod`, `prod-2`; `^[a-z][a-z0-9-]{0,30}$`, no customer prefix), a role
  (`local | develop | prod`, which picks behaviour) and a release track (`develop | main`). The
  name is also its folder, `_<name>/`, and the `ROGO_INSTANCE_NAME` the deployer hands over.
- **Descriptions.** A row's description is the commit subject, its position the commit's
  first-parent count on `develop` (`git rev-list --first-parent --count`), both printed by
  `rogo/build.sh` at build time — never read from a webhook. A commit off develop's first-parent
  line has no position; a build from before this has no description until
  `rogo-admin builds backfill` fills it, and shows none rather than a guess.
- **Eligibility.** A `develop`-track instance may run any passed build on develop's line; a
  `main`-track instance only those at or before `origin/main`'s tip, which the admin reads on every
  auto-deploy pass (`rogo-release` only fast-forwards, so one position orders both). Promotion
  needs no rebuild. **Update available** means a newer *eligible* passed build exists — newer by
  position, not by build time, so a late rebuild of an old commit never reads as new, and
  development-only builds never make production look behind. A hold or a rollback does not hide
  a newer image.

A missing, unreadable, malformed (not `version: 1`), stale or other-instance snapshot gives
`status: unavailable` with its reason, never a false up-to-date. The route always answers 200,
and the body carries no path and no address. It is not a readiness check: the system status never
depends on it. The api re-reads the file only when it changes (inode, mtime, size), so a retry is
just another `GET`. The adapter is `platform/infrastructure/data/disk/deployment/`, the service
`platform/core/deployment/`; the snapshot format is `_plans/deploy-instances.md` 3.1.

## Subscriptions — each environment counts its own

A subscription is the operator's own plan on a harness that reaches its vendor itself — Claude
Code, Codex (ChatGPT) and Grok (SuperGrok); design in `_plans/subscription-fallback/design.md`.
The Subscriptions page (Admin → Subscriptions) shows and sets everything below. Each environment's
database holds one row per such harness (the seed creates it, enabled, `maxConcurrent` 6,
`minPercentLeft` 10, and never rewrites it) and counts **its own** leases: every headless run and
every text completion on the subscription holds one while it runs.

**The account sees the sum.** Prod, develop and local each allow `maxConcurrent` at once, so out
of the box one Claude account can be asked for eighteen runs at the same moment. When an environment
is set up, set its limit so the environments together stay inside what the account should run —
for example prod 1, develop 1, local 0 (disabled) on a plan that should not see two at once:

```bash
# this environment's subscriptions, their settings, cooldowns and live leases
curl -s -H "Authorization: Bearer $TOKEN" http://localhost:<api port>/api/subscriptions
# change one setting (enabled, maxConcurrent 1–16, minPercentLeft 0–100, maxAnalysis 0–16,
# planPriceUsdMonthly — USD to the cent, null clears it)
curl -s -X PATCH -H 'content-type: application/json' -H "Authorization: Bearer $TOKEN" \
  -d '{"maxConcurrent":1}' http://localhost:<api port>/api/subscriptions/claude_code
# this month on the plans (or ?month=YYYY-MM): each plan's value at its current price, each
# model's API-equivalent $ per 1M tokens, cache-hit rate and savings at current rates
curl -s -H "Authorization: Bearer $TOKEN" http://localhost:<api port>/api/subscriptions/figures
# bring a subscription back before its cooldown ends (after a re-login, say)
curl -s -X POST -H "Authorization: Bearer $TOKEN" \
  http://localhost:<api port>/api/subscriptions/claude_code/clear-cooldown
# drop every lease held (a reset after a crash; a live run's lease is renewed again within 30 s)
curl -s -X DELETE -H "Authorization: Bearer $TOKEN" \
  http://localhost:<api port>/api/subscriptions/claude_code/leases
```

A run that finds no free slot waits up to five minutes, then fails naming the subscription
(`No subscription slot came free`) and the change request parks; Resume asks again. Hosted chats
(`auto_session`, `user_session`) hold no lease and are not counted.

### Logging in, once per environment

A harness with no plan login here is passed over (`needs_login`), never run to find out. Each
environment logs in on its own; the login lives in its data dir (Codex, Grok) or its `.env`
(Claude), never in the database. Run these in the environment's **api** container (the worker
shares the data dir, so it sees the same login), for example `docker exec -it rogo-local-api-1 sh`:

| Harness | Log in | Counts as logged in |
|---|---|---|
| Claude Code | `claude setup-token` on a machine with a browser; put the token in the environment's `.env` as `CLAUDE_CODE_OAUTH_TOKEN` and recreate api and worker | the variable is set |
| Codex | `mkdir -p $DATA_DIR/harness/codex && CODEX_HOME=$DATA_DIR/harness/codex /app/harness-runtimes/codex/node_modules/.bin/codex login --device-auth` (device-code login must be enabled in ChatGPT's security settings) | `$DATA_DIR/harness/codex/auth.json` holds a ChatGPT login — an API-key login in the same file does not count |
| Grok | `mkdir -p $DATA_DIR/harness/grok && GROK_HOME=$DATA_DIR/harness/grok /app/harness-runtimes/grok/bin/grok login --device-auth` | `$DATA_DIR/harness/grok/auth.json` holds an `https://auth.x.ai::…` plan entry — an `XAI_API_KEY` does not count |

**Re-login** is the same command (Claude: a new token and a recreate). A run that failed on its
login set the subscription cooling down for `needs_login`; after logging in again press **Clear
cooldown** on the Subscriptions page (or `POST …/clear-cooldown`), which refuses while there is
still no login. A run already going is never stopped for any of this.

### The Claude ⇄ GPT pairs — switched on per environment

Four seeded agents, in every environment, in two pairs, each agent the other's subscription
fallback (`_plans/subscription-fallback/four-subscription-pairs.md`):

| # | Agent | Falls back to |
|---|---|---|
| 1 | `…048` Claude Code, Opus 5.5 `xhigh` | Codex, GPT-6.1 Sol `medium` |
| 2 | `…049` Codex, GPT-6.1 Sol `medium` | Claude Code, Opus 5.5 `xhigh` |
| 3 | `…046` Claude Code, Sonnet 5.5 `high` | Codex, GPT-6.1 Sol `medium` |
| 4 | `…04c` Codex, GPT-6.1 Sol `medium` | Claude Code, Sonnet 5.5 `high` |

Pair 3–4 was Sonnet ⇄ GPT-6 Luna `high` (`…04b`) until 2026-10-07; that row stays registered,
assigned nowhere, because history references it. Sol runs at `medium` everywhere since
2026-10-10, at every level (pair 1–2's was `high`, pair 3–4's `low`); a step told L3 runs
at its agent's configured effort, never raised. The two Sol rows stay apart: 4 takes the triages and the L1 design
and plan reviews, 2 the developer and the L2 and L3 design and plan reviews.

With `ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS=true` in the environment's env file (declared in the
settings registry as `assignments.seedSubscriptionAssignments`, for the page only: the seed
reads it before the database, so the env file alone decides it and an override is refused), the
seed assigns
them on the repository that environment governs, or on every repository present on a production
instance with `ROGO_SEED_ROGO_REPOSITORIES=false` ("The environments" above)
(`apps/api/src/agent-execution/core/assignments/subscription-chain-policy.ts`):
1 on `solution_architect`, `detailed_design`, `code_review_l2`, `code_review_l3`, `cr_reviewer`; 2
on `developer`, `design_review_l2`, `_l3`, `detailed_design_review_l2`, `_l3`, `plan_review_l2`,
`_l3`; 3 on `release_planner`, `code_review_l1`; 4 on `design_triage`, `planning_triage`,
`design_review_l1`, `detailed_design_review_l1` and `plan_review_l1`. The two design rows are
panels (`_plans/mvp-rework/09-design-panel.md`): 1 and 4 each do the design on their own and 1
consolidates them (`solution_architect` and `detailed_design` alike); the seed also lists both
types in that repository's `workflow.askPerson.activities`, so their consolidator may ask the
person — `workflow.askPerson.maxPerStep = 0` there is the off switch, which the seed never
writes. Every review is one
agent — one reviewer per level, strictly on its producer's obligation list
(`_docs/mvp_design_agent_system.md` §7, Reviewers):

| Reviews | Producer | L1 | L2, L3 |
|---|---|---|---|
| `design_review_*` | 1 + 4 → 1 | 4 | 2 |
| `detailed_design_review_*` | 1 + 4 → 1 | 4 | 2 |
| `plan_review_*` | 3 | 4 | 2 |
| `code_review_*` | 2 | 3 | 1 |

No person sits on an L3 review. Until `_plans/obligation-list-review-and-scoped-revision.md`
Phase 1 the table also put 4 on the design lenses (`_security`, `_ops`, `_cost`) and made the L2
and L3 reviews panels (design 3 + 2 → 3, plan 1 + 2 → 1, code 1 + 4 → 1); both are removed (its
Phase 5), and past CRs' records show them. Repository rows beat the global ones, so where the switch is on,
the design runs headless as the Opus + Sol-low panel even at assurance level 3 — no design
session in the operator's editor there. 4 sits on the design panels and reviews the designs at
L1; the L2 and L3 reviewer, 2, sits on no design panel (where the independence policy asks
`agent` or `family`, a reviewer on its producer's panel is refused on save, 422 `PANEL_SEAT`,
and warned by `assignments.independence`). A design panel's members take no in-session obligation judge, so
per design round the consolidator's judge is the one extra Codex run; Codex holds one slot by
default, and an Opus member that fails over to Codex waits behind the Sol-low member.

Every design, plan and code review's agent is of the other vendor from its producer's — Sol for
the design and plan, Anthropic for the code — and none is its producer's row. Other vendor is a default, not a rule:
independence is judged between those assigned agents, so when a reviewer's plan is down its
fallback — the producer's vendor — still runs the review; the activity record's `execution.link`
and `execution.family` show that it did. How much independence each level enforces is the
`review-and-ship.independence.*` policy (default `none`). A past
CR's panel whose members all ended up on one family says so on the CR page's Panel section, and
the run audit counts it (`panels.one_family`).

The seed **fills in** the table: on every boot with the switch on, each of its repository rows
that is missing is created, and a row that exists is never changed — an edit on the Activities page
stays, and so does an edit to a model agent's model, effort or fallbacks on the Agents page. A
changed default in code reaches an existing database only through a migration. A row you delete is
filled in again on the next boot. The ask setting is a union: types the operator listed beside the
seeded ones stay. A review takes no new
panel at any scope (422 `PANEL_REFUSED`); a review panel saved before, at any scope, runs as its
consolidator alone. Rows the table does not name are left alone; the design-lens rows a stack
seeded before still had were deleted with the lenses (migration
`20261017120000_retire_old_review_flow_activities`). Turning the switch off removes nothing: delete the
19 repository rows by hand (their members go with them), or point them elsewhere.

| | local | develop | prod |
|---|---|---|---|
| Governed repository | `rogo-mvp-test` | `rogo-mvp-test` | `rogo-mvp` |
| The switch | the clone's `.env` | `_develop/.env` | `_prod/.env` |
| Required? | no (unset = off) | yes — the recipe refuses an env file without it (`.env.prod.example`) | yes, as develop |
| Claude login | `CLAUDE_CODE_OAUTH_TOKEN` in the clone's `.env` | the same in `_develop/.env` | the same in `_prod/.env` |
| Codex login (above), run in | `rogo-local-api-1` | `rogo-develop-api-develop-1` | `rogo-api-1` |
| Claude `maxConcurrent` | 1 | 3 | 3 |

Steps for an environment, in order: set the switch to `true`; make sure the Claude token is in
the env file; deploy (local: recreate api and worker, `docker compose up -d api worker`) — the
seed runs at boot; log Codex in with the device-code command above in that environment's api
container; set Claude's limit (`PATCH /api/subscriptions/claude_code` with `{"maxConcurrent": n}`,
or the Subscriptions page). One Claude account serves all three environments, so the limits add
up — 7 at once with the values above; one ChatGPT account the same for Codex, left at 1 each.

**Is it configured?** System status answers it: its `subscriptions` check fails, naming the
harness (`codex: no login on this box`), while an agent assigned anywhere runs on a subscription
with no login here; the banner shows it on every page. The check is non-blocking — the steps on
the pair park, everything else runs.

## Previews — each environment counts its own

A CR's `preview_deploy` starts a preview from its worktree — for the rig one container
(`apps/api/scripts/preview/deploy-local.sh`); another repo's may be a whole compose stack. rogo-mvp
has none. How a preview starts and stops is the repo's
`_rogo/deploy.yaml` (`_docs/repo-management.md` §7.2, item 7). How many may exist at once is a
**preview lease**: a row in the CR store's `cr_leases` (kind `preview`), held from the moment a preview is about to start
until it is confirmed gone.

**The cap is per environment; the box sees the sum.** The setting
`review-and-ship.previews.maxConcurrent` (default 2, 1–20, global only, live) caps this
environment's held leases, every repository counted together. Prod, develop and local each allow
their own, as for subscriptions, so set them so the sum fits the box:

```bash
# this environment's cap
curl -s -X PUT -H 'content-type: application/json' -H "Authorization: Bearer $TOKEN" \
  -d '{"scope":{"level":"global","id":null},"value":1}' \
  http://localhost:<api port>/api/settings/review-and-ship.previews.maxConcurrent
```

Raising it lets a waiting CR through on its next check; lowering it never takes a lease away —
new previews wait until fewer are held.

**A CR that finds every lease taken waits** at `preview_deploy`, in its workflow — it never fails
or parks for want of a lease. Its page says so on the `preview_deploy` step ("Waiting for a
preview slot — 2 of 2 in use", the holders linked; the step shows as *queued*), also after a
reload. It continues by itself: every release wakes the waiting CRs, and each one also checks
again every 30 minutes in case that signal was lost. Pause, redo and cancel work during the wait.

**What gives a lease back** — only once the preview is gone, never on a guess:

- the CR's worktree cleanup (completed; cancelled only on a workflow from before the
  `cancel-keeps-worktree` marker), after the repo's `stop` succeeded;
- a failed `preview_deploy` (timeouts included), after the workflow ran `stop` and it succeeded;
- the [leftover reaper](#the-leftover-reaper), once no Docker object labelled with the CR is left
  — how a failed CR's lease comes back after its grace period, and how a failed `stop` is retried;
- the reaper's reconcile on the same pass: a held lease whose CR is active, has no containers with
  its exact `rogo.cr-id` label and started its attempt longer ago than the deploy timeout plus 10
  minutes; a waiting lease whose CR is no longer at `final_review`;
- deleting the CR (its `stop` runs before the worktree goes; the row cascades with the CR);
- the operator, for a lease stuck anyway:

```bash
curl -s -X DELETE -H "Authorization: Bearer $TOKEN" \
  http://localhost:<api port>/api/preview-leases/<changeRequestId>
```

A repo with no `_rogo/deploy.yaml` (sample-repo, most governed repos) takes no lease, and neither
does one whose file names only `afterMerge`.

## Querying a database

Container names follow the project, so they are unambiguous:

```bash
# prod
docker exec rogo-postgres-1 sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "select count(*) from change_requests.change_requests;"'

# local  (start it first if it is down)
docker exec rogo-local-postgres-1 sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "select count(*) from change_requests.change_requests;"'
```

Credentials come from the container's own env, so nothing has to be read out
of a `.env` (which is denied to agents by policy).

The registered repositories and their org tree, a common question:

```sql
select c.name client, cu.name customer, p.name product,
       pj.name project, r.name repo, r.repo_url, r.default_branch
from repositories r
join projects pj on pj.id = r.project_id
join products p  on p.id  = pj.product_id
join customers cu on cu.id = p.customer_id
join clients c   on c.id  = cu.client_id
order by 1,2,3,4,5;
```

## Prod lags `develop` — always check

Prod runs a detached build of one SHA. It does **not** follow the working
tree, so a row seeded on `develop` is absent from prod until the next deploy.

```bash
docker exec -u node rogo-api-1 sh -c 'echo $DEPLOY_SHA'   # what prod is actually running
git log --oneline <sha>..develop | wc -l          # how far behind it is
rogo-deploy status shyfox/rogo                    # current/previous SHA, health, in-flight CRs
```

Seeded org trees and repositories live in `apps/api/prisma/seed.ts`, and in
production the seed creates `rogo-mvp`'s tree and **nothing else**. Every other
repo is a row added through the API or the `/org` page — the org names decide
its `clonePath`, so they must match the folders on disk. The procedure, per
environment: `_docs/repo-management.md` §7.

## Where things live on the box

| | Path |
|---|---|
| Prod deploy checkout (the one `_repos/*-prod`) | `~/_source/shyfox/rogo/_repos/rogo-mvp-prod` |
| Develop deploy checkout (the one `_repos/*-develop`) | `~/_source/shyfox/rogo/_repos/rogo-mvp-develop` |
| Editing clone (runs local) | `~/_source/shyfox/rogo/_repos/rogo-mvp` — its `.env` is local's |
| Rogo's own clone of itself + CR worktrees | `~/_source/shyfox/rogo/_repos/rogo-mvp.git`, `…/rogo-mvp-worktrees/cr-<n>-<slug>/` |
| Look-only copies of a CR worktree | `…/<repo>-worktrees/cr-<n>-<slug>.look-only/<id>/` — one per Codex look-only run, beside the CR worktree, sharing the clone's objects; removed after the run, and swept with the worktree when the CR ends (`_docs/code-harness-architecture.md`, "Subscription harnesses") |
| Manual-test target repo (its own product) | `~/_source/shyfox/rogo-mvp-test/_repos/rogo-mvp-test{,.git,-worktrees,-prod}` + `_prod/` |
| Prod build worktrees | `~/_source/shyfox/rogo/_prod/builds/<sha>` |
| Prod data bind-mount | `~/_source/shyfox/rogo/_prod/data` |
| Prod backups | `~/_source/shyfox/rogo/_prod/backups` |
| Prod harness state | `~/_source/shyfox/rogo/_prod/data/harness/<id>` (`dsh` sessions, `claude_code` config); `_prod/dsh` is a leftover, kept only until no pre-A3 SHA is a rollback target |
| Prod deploy records | `…/_repos/rogo-mvp-prod/.deploy/{current,previous,env,env.rogo}` |
| **Prod secrets** | `~/_source/shyfox/rogo/_prod/.env` (mode 600) — beside the environment, NOT in the checkout, so a re-clone cannot lose them |
| Prod's governed-product binds | `~/_source/shyfox/rogo/_prod/mounts.yml` |
| The admin's deployment snapshot, per environment | `~/_source/shyfox/rogo/_<env>/admin/deployment.json`, written by the admin's agent; the folder is bound read-only into that environment's api (local's: `_local/admin`, via `ROGO_ADMIN_DIR`) |
| What the box is, and what it runs | its folders: `$SOURCE_ROOT/<customer>/<product>/{_repos/*-<env>,_<env>}` |
| The deployer | `scripts/deploy` in the repo; `~/bin/rogo-deploy` is a two-line wrapper `exec`-ing the prod checkout's copy |
| Local data | `~/_source/shyfox/rogo/_local/data` — no data of Rogo's lives outside `~/_source` but the cold data on the storage root (below) |
| Read-only checkouts, per environment | `$DATA_DIR/worktrees/cr-intake/<intakeId>/` (an intake's code), `…/run-analysis/<id>/` (a run analysis), `…/conversations/<id>/` (a chat's code) — detached worktrees of the governed repos' bares, removed by their owner ("Disk on the box") |
| Trial workspaces and other-repository checkouts, per environment | `$DATA_DIR/worktrees/experiments/cr-<changeRequestId>/<seat>/<folder>/` and `…/experiments/intake-<intakeId>/main/<repository>/` (what a step or an intake tries: writable, at the pinned commit), `$DATA_DIR/worktrees/cr-siblings/<changeRequestId>/<repository>/` (the other repositories an architect reads: read-only) — removed by their owner ("Disk on the box") |
| Develop data (harness state under it) | `~/_source/shyfox/rogo/_develop/data` — its own, never local's or prod's (the agent-state axis) |
| The host check's schedule and record | `~/Library/LaunchAgents/ai.shyfox.rogo.host-check.plist`, running the prod checkout's `scripts/box-janitor/rogo-host-check`; its log under `~/_source/shyfox/rogo/_prod/data/host-check/` |
| The build-cache cap | `~/.orbstack/config/docker.json`, `builder.gc.policy` ("Disk on the box" below) |
| The storage root — cold data only | `$ROGO_STORAGE_ROOT`, outside `~/_source`: the drive itself on mac02 (`/Volumes/Storage01`), and the same path on mac01, which mounts the whole drive over SMB (`smb://johann@mac02.tail1bf17.ts.net/Storage01`, its mount agent `ai.shyfox.rogo.storage-mount.plist`); `/Volumes` everywhere else, where macOS mounts the drive's share at `/Volumes/rogo` over the Thunderbolt cable. An environment's own folder is `<root>/rogo/<customer>/<product>/_<env>/` — prod's dump copies in `…/shyfox/rogo/_prod/backups/`; the admin's registry is `<root>/rogo-admin/registry`. Its keys are in the box's `_prod/.env` (or `_local/.env` on a box that deploys nothing), its rules `_docs/repo-management.md` R17 |
| The storage mount's schedule | `~/Library/LaunchAgents/ai.shyfox.rogo.storage-mount.plist` on each box that mounts the share: macOS's own `mount volume "smb://rogo-storage@10.77.0.2/rogo"` at login and every 5 minutes, with the password Finder saved. `scripts/storage/rogo-storage-check` says what the box sees; setup `_docs/deploy.md` step 7a |
| The admin, its ledger, the registry and the build folder | "Images — built once per SHA" above |

Everything Rogo relies on **outside** `SOURCE_ROOT` — the `~/bin` wrappers, OrbStack's
`docker.json`, the launchd plists, `~/.ssh`, the Docker socket, the storage root and what
reaches it — is one table, with why each
lives there and how to recreate it: `_docs/deploy.md`, "Box state vs repo state". A new box
is `_docs/deploy.md`, "First bring-up".

The builds, data and backups folders are **siblings** of the repo, never
inside it: the dev stack's own eslint walks everything under the repo root and
dies on a second copy of the source. See `_docs/deploy.md`.

## Disk on the box

Every stack — local, develop, prod, e2e and every CR preview — runs in **one OrbStack VM, on one
Docker daemon**, and the VM's disk is a file on the Mac's disk. What any stack leaves behind
fills the disk prod runs on.

### Activity replay storage

The [activity bench](features/activity-replay-bench.md) keeps private Core data under
`$SOURCE_ROOT/shyfox/rogo/_local/rogo-core/data/activity-replay/`. This is outside the
checkout and the copy project. Each case version has an independent Git pack, scoped
facts, manifest and checksums. Captured development starts can each contain another
workspace. The bench reports free bytes on list and payload bytes on save.

Disable capture and stop active trials before removal. Verify the exact version with
`pnpm activity:bench -- verify NAME@VERSION` and inspect saved scenario and plan references.
Remove only that version's `case-NAME@VERSION` directory after confirming it is disposable.
Retire dependent scenarios and plans separately. The same rule applies to `run-` entries
and their individual trial records. Delete a CR's `starts/<uuid>` only after verifying its
import. The bench has no automatic retention period. Copy teardown leaves this bank intact.
Offline historical images live in `reconstructions/<digest>`. Each restored
`restored/offline-*` directory is an independent copy. The three initial CR-8
images total 522,480,963 bytes before extra restores. Retire a restored directory
only after checking that its worktree is idle and disposable. Retire the named
image separately when its digest is no longer needed.
For interrupted imports, inspect unreferenced `.pending-` directories and confirm ownership
and inactivity before removing them.

### What happens when it fills

On 2026-10-13 the VM's btrfs hit ENOSPC and went **`forced readonly`**. Every stack stopped
writing at once — Postgres, Loki, Temporal, builds, worktrees, prod included — and nothing inside
a stack could say so, because nothing could write. The one place it shows is OrbStack's own VM
log (`~/.orbstack/log/vmgr*.log`), which the host check reads.

Recovery, in order:

1. **Free space on the Mac** (`df -h ~`). The VM's disk grows into the Mac's free space; until
   there is some, a restart goes read-only again.
2. **`orb restart docker`.** It restarts the one daemon, so it is every stack's restart, and it
   SIGKILLs every container after 1 s — an activity in flight on prod dies with it. Outside an
   emergency, check `rogo-deploy status shyfox/rogo` for in-flight CRs first.
3. **Bring the stacks back.** Prod's services, develop's three and local's long-running services
   (`docker-compose.override.yml`) carry `restart: unless-stopped` and come back by themselves;
   develop's api and worker crash-loop until **local's** Postgres, Redis and Temporal are up —
   they are develop's. E2e has **no restart policy**: `pnpm e2e:stack:wait` if the e2e stack
   was running.
4. `/livez` and `GET /api/system-status` (the banner) on every environment.

### What grows, and what keeps it down

| What grows | Kept down by |
|---|---|
| What a change request leaves behind — its preview, the Docker objects labelled for it, its worktree and its developers' worktrees | the **leftover reaper**, in each stack's worker (below) |
| Exited labelled containers no stack's reaper reaches, and unused labelled images | the **janitor sidecar**, one for the whole daemon, in the box's `rogo-box` project (below) — by labels and age alone; it also reports unlabelled `cr<N>-*` images, dangling volumes and the largest images |
| BuildKit's build cache | BuildKit's own GC, under the **cap** in `~/.orbstack/config/docker.json` (below) — least-recently-used first, so the cache a daily build needs stays warm |
| Pre-deploy dumps, `_<env>/backups/pre-deploy-<sha>.dump` | `scripts/deploy`, after a PASS: the newest `DEPLOY_DUMP_KEEP` by mtime (default 10, never below 2). The backup sidecar's daily dumps in the same folder are its own loop's, 14 kept (`_docs/deploy.md`, Backups) |
| Build worktrees, `_<env>/builds/<sha>` | `scripts/deploy`: the current and the previous build, nothing else |
| Deploy images, `rogo-api:<sha>` and `rogo-web:<sha>` on each deploy box's daemon, labelled `rogo.image=rogo` | the recipe's `prune`, after a PASS: by ID, keeping every SHA a `.deploy/current` or `previous` names and the newest 5 (`_docs/deploy.md`, "Images from the admin") |
| The build box's images and worktrees | `build.sh`, at the end of every build: the two images it built, by ID, and its worktree; a lost build's by the admin's restart. Its build cache stays under the box's cap |
| The registry, `<root>/rogo-admin/registry` on the storage root — about 5 GB per SHA uncompressed, far less with shared layers | the admin's **registry prune** (rogo-admin README, "Retention"): after every passed build, daily, and `rogo-admin builds prune` — keeps the newest `BUILD_KEEP` passed builds' images (default 4), every kept build's (`rogo-admin builds keep`) and every build in use (an instance's deployed SHA and its rollback, each box's `current:` / `previous:`, a running or held deploy's SHA); removes the rest and every orphan tag, then runs `registry garbage-collect` (never `--delete-untagged`). A removed build deploys by checking and building on the box. It fills the drive, not the VM's disk |
| The drive's copies of prod's dumps, `<root>/rogo/shyfox/rogo/_prod/backups/` — the admin's `backups` service, hourly | that service, by age: `STORAGE_BACKUP_KEEP_DAYS` in the admin's `.env` (default 90), never the newest 14 dailies or newest `DEPLOY_DUMP_KEEP` pre-deploy dumps, nor a file mac03 still holds. It fills the drive, not the VM's disk |
| Trial workspaces, `$DATA_DIR/worktrees/experiments/` — one per change request seat or intake, made at the first trial — and the other repositories an architect reads, `$DATA_DIR/worktrees/cr-siblings/<changeRequestId>/` | a change request's: with its worktree, when the change request ends (the worktree cleanup removes `cr-<id>` and releases its siblings). An intake's: when the intake closes, is cancelled or is approved, and by the intake checkout sweep at boot and daily for intakes no longer open (`FeatureExperiments.sweep`) — by the open intake ids its own database holds |
| A chat's code, `$DATA_DIR/worktrees/conversations/<id>/` — one read-only checkout per conversation that reads code (Assist, CR assist) | the chat base (`arch.conversations`, Constraint 9): released on close, on a park other than `shutdown`, at the next boot for the sessions the api stopped under, and by the api's sweep of this stack's conversations closed more than 7 days ago — by the conversation ids its own database holds, never by walking the folder |
| The e2e stack, `rogo-e2e-1` — its own `rogo-e2e-1-api` / `-web` images (unlabelled) and volumes, its data in `rogo-e2e-1_git_data` | `pnpm e2e:stack:down`: `rogo-e2e-1` down with `-v`, and any other `rogo-e2e-<n>` an older sharded run left (and the old single `rogo-e2e`); the images stay, rebuilt in place on the next run |
| CR document blobs — `change-requests`, owner `change_request`, role `document` | every retained revision remains until CR deletion — a restart or a stranded reset keeps the earlier runs' revisions (about 1 MB of rows and blobs per kept run, `_plans/activity-data-model.md` 6.5); owner rows and refs are removed in one transaction, then bytes are deleted only when no other ref remains. Included in 14 daily database dumps, up to 10 pre-deploy dumps, and 90 days of drive copies |
| CR evidence blobs — `change-requests`, owner `change_request`, role `evidence` | retained with the CR across generations and runs, removed on CR deletion; shared digests survive while any owner still references them. Same database-dump and drive-copy coverage as document blobs |
| Attachment blobs — `work-tracking`, owner `attachment`, role `content` | the attachment sweep removes unlinked files after the configured retention (default 24 hours), then refs and unreferenced bytes; it recovers dangling refs and removes orphan attachment blobs older than one hour. Included in the same database dumps and drive copies, unlike legacy disk-only attachment bytes |
| Logs, traces, metrics | retention per stack — Loki and Tempo 30 days on prod, 72 h on local and develop; Prometheus 15 days / 500 MB on each; e2e runs none of them (`_docs/observability-framework.md`) |
| Free space, a read-only VM, a missing cache cap | nothing removes anything — the **host check** raises the alarm (below) |

Nothing removes an **unlabelled** Docker object (an agent's that ignored the standard, or one made
before the labels), a worktree made before the locks, a base image, or anything of another
project on the box. Those wait for a person. (The e2e stack keeps its data in its own
volumes, so an `e2e:stack:down` no longer strands a chat's checkout in local's data folder.)

### Ownership — labels and locks, never names

All stacks share one daemon and one `SOURCE_ROOT`; local and develop govern the same rig repo
from separate databases with independent CR numbers. So a preview name
(`rogo-preview-<slug>-<n>`) or a worktree path (`<repo>-worktrees/cr-<n>-<slug>`) names no stack,
and **nothing is ever removed by its name or by walking a folder**. Ownership is written down when
the object is made and proved before it is removed; an object whose owner cannot be proved is
never touched.

- **Docker objects carry four labels**: `rogo.stack` (the compose project, `$ROGO_STACK`),
  `rogo.repo-id` (the repository's id), `rogo.cr-id` (the CR's id) and `rogo.cr` (its number, for
  people). Every preview object has them (`apps/api/scripts/preview/deploy-local.sh`). An id
  that cannot be resolved is left
  empty (or off), which matches no CR. An agent's own objects follow `_rogo/standards/docker-objects-in-a-change-request.md`.
  The reaper removes only what is labelled with **this** stack and an eligible CR of **this**
  stack's database; another stack's label, an unlabelled object, or a CR id the database does not
  have is left alone.
- **Worktrees are locked at creation**, `git worktree add --lock --reason "rogo:<stack>:<crId>"`,
  developers' worktrees too. The reaper removes only the path this stack's own row records, when
  its lock names this stack and that CR, and only when it holds nothing staged, unstaged,
  untracked or unpushed — any inspection that fails keeps the tree.
- **A chat's and an intake's read-only checkouts are locked too**: `rogo:<stack>:conversation:<id>`
  and `rogo:<stack>:cr-intake:<id>`. Their release removes a tree only when the lock names this
  stack and that id (an unlocked intake checkout from before the locks is removed as before), and
  never runs a bare-wide `git worktree prune` — local and develop share the bares, and a prune from
  one would drop the other's registrations.
- **A worktree made before the locks carries none and is never reaped.** Clean it up by hand.
- **A locked worktree needs `--force` twice**: removing a Rogo worktree by hand is
  `git worktree remove --force --force <path>`.
- A completed CR whose branch was squash-merged and deleted reads as unpushed, so its worktree is
  kept — by hand again.
- `apps/api/scripts/preview/stop-local.sh` removes a `deploy-local.sh` preview only when its name
  **and** its `rogo.stack` label are this stack's. An unlabelled preview container left by the
  old `deploy-local.sh` blocks a redeploy of that CR until it is removed by hand.

### The leftover reaper

`apps/api/src/change-requests/core/cleanup/leftover-reaper.ts`, started by every stack's worker
(the process holding the Docker socket and the source volume): one pass at boot, then one per
interval. It skips the pass when the worker has no Docker socket (e2e's) and never runs for the
stack `unknown`. A CR is eligible (`eligibility.ts`) when it is:

- **ended** — `completed` or `cancelled`;
- **failed past the grace period** — its failure time, the status change in `event_log`, strictly
  older than the grace. A failed CR whose failure time is unknown is never eligible;
- **force-killed** — the row says an active status while Temporal reports its workflow closed or
  no longer knows it.

A `draft` never is. For an eligible CR it runs the preview's own `stop` from `_rogo/deploy.yaml`
while the worktree still has it, then removes this stack's labelled containers, then volumes and
networks, then images, then the worktree and the developers' worktrees. One refusal is logged and
the pass goes on; the next pass retries it. The workflow's own one-shot cleanup still runs on
completion; the reaper catches what it never reaches — failed and cancelled CRs after their grace,
terminated workflows, and labelled objects with no `stop`.

Its settings are in the registry (`apps/api/src/platform/core/domain/settings/workflow.ts`):

| Setting | Env | Default | Effect |
|---|---|---|---|
| `workflow.leftoverReaperMode` | `CR_REAPER_MODE` | `delete` (or `report-only`) | live, next pass |
| `workflow.leftoverReaperFailedGraceDays` | `CR_REAPER_FAILED_GRACE_DAYS` | `7` (failed and cancelled CRs); `0` keeps every failed and cancelled CR's leftovers | live |
| `workflow.leftoverReaperIntervalMs` | `CR_REAPER_INTERVAL_MS` | `3600000` (1 h); `0` turns the reaper off | worker restart |
| `workflow.leftoverReaperForceKilled` | `CR_REAPER_FORCE_KILLED` | `on` | live |

Set one in the stack's env file and recreate the worker (`docker compose up -d worker`: it is not
watched, and `pnpm worker:restart` does not re-read env), or override it on the Settings page at
global scope.

**`report-only` is the brake.** The reaper's first pass on a stack removes, at once, every
leftover of every ended CR and of every failed CR older than the grace. To look before it does,
set `CR_REAPER_MODE=report-only` first: each pass then logs what it would remove and removes nothing.
`pnpm logs grep cr.reaper` reads it — one `cr.reaper.pass` per pass with its counts (`eligible`,
`removed`, `wouldRemove`, `kept`, `failed`, `unknownCrIds`), and one
`cr.reaper.removed` / `would_remove` / `kept` / `failed` per object.

### The janitor sidecar

`docker/janitor/janitor.sh`, the `janitor` service of `docker-compose.box.yml` (project
`rogo-box`): one per daemon, so one per box whatever environments it runs, in the official `docker:<version>-cli` image with the host's
socket — a container loop like `backup`, a pass at start and then one a day. It reads no CR
status: an object whose removal needs one (a labelled object of an ended or failed CR) is the
reaper's. Its own rules need only the object, and it removes nothing else:

- **Exited containers** labelled `rogo.stack` **and** `rogo.cr-id` (any stack's — every
  `rogo.stack` on the daemon is Rogo's), more than 24 h after they **exited** (`State.FinishedAt`,
  not creation), that belong to **no compose project**. A stopped compose stack, a preview's
  included, is never the janitor's.
- **Images** labelled `rogo.stack` **and** `rogo.cr-id` that no container, running or not, uses,
  created more than max(7 days, the failed-CR grace) ago — so a failed CR's image outlives its
  grace. By each tag, never forced: one a container took up since is Docker's refusal, logged.

Never an unlabelled object, a base image, another project's object, a volume, a network, the
build cache; never a `prune`. Every rule is checked again on `inspect`, not trusted to Docker's
filter. One object's failure is logged and the pass goes on; an object already gone is fine.

It **reports**, removing nothing: images named `^(rogo-)?cr[0-9]+-` without a `rogo.cr-id`
label (an agent's that ignored the standard), dangling volumes with their sizes, and the ten
largest images. Those are the operator's call.

Its knobs are env values on the sidecar (it cannot read the settings registry), optional, from
the shell or a `.env` beside `docker-compose.box.yml`; the compose file passes each with its
default:

| Env | Default | Meaning |
|---|---|---|
| `JANITOR_MODE` | `delete` | or `report-only`; any other value is report-only |
| `JANITOR_INTERVAL_SECONDS` | `86400` | between passes, at least 60 |
| `JANITOR_EXITED_HOURS` | `24` | exited containers older than this go |
| `JANITOR_IMAGE_DAYS` | `7` | unused labelled images older than this go … |
| `JANITOR_FAILED_GRACE_DAYS` | `CR_REAPER_FAILED_GRACE_DAYS`, else `7` | … and never sooner than the reaper's grace |

A knob is read at start: change it, then recreate the service from the prod checkout —
`docker compose -f docker-compose.box.yml up -d --force-recreate`. The same after a change to
`janitor.sh`: no deploy touches `rogo-box`.

**`report-only` is the brake**, as for the reaper: each pass logs `would-remove …` and removes
nothing. To look without changing the sidecar, one report-only pass from any checkout:

```bash
docker run --rm --network none -v /var/run/docker.sock:/var/run/docker.sock \
  -v "$PWD/docker/janitor/janitor.sh:/janitor.sh:ro" --entrypoint /bin/sh \
  docker:29.4.0-cli /janitor.sh --dry-run
```

It logs one line per action — `removed`, `would-remove`, `gone`, `failed`, `keep <why>` — and per
report, then a `pass done` summary with its counts, to stdout: `docker logs rogo-box-janitor-1`, or
Loki with `project="rogo-box", service="janitor"` — every stack's Alloy ships the box's
project too (`docker/alloy/box.alloy`). Its tests (`docker/janitor/test/run-tests.sh`)
stub `docker` and the clock and run every rule's both sides.

### The build-cache cap

BuildKit evicts least-recently-used cache entries once a rule's limit is passed, so a cap keeps
today's cache warm, where a time-based `docker builder prune` would throw it away. The cap is
`builder.gc.policy` in **`~/.orbstack/config/docker.json`** — box state, not repo state; the
block, and how to apply it, is in `_docs/deploy.md` ("First bring-up", step 4).

It has to be an explicit `policy`. OrbStack deep-merges `docker.json` into the daemon's
`/etc/docker/daemon.json`, but it also injects a `policy` of its own (`until=720h` plus a
`keepStorage` of about 17.9 GiB), and moby ignores the `defaultKeepStorage` /
`defaultMaxUsedSpace` / `defaultReservedSpace` keys whenever a policy exists. That is why the
box's earlier `defaultMaxUsedSpace: 30GB` never reached BuildKit while the cache grew to 43 GB.
An explicit list is the fix: a 512 MB rule each for `source.local` and `source.git.checkout`,
OrbStack's 720 h age rule kept, and the total held at 25 GB with 10 GB reserved. `docker buildx inspect` prints `Max Used Space` on the rules once it applies.

### The host check

`scripts/box-janitor/rogo-host-check` watches what no container can see. Installed once per box
as a launchd agent, it runs the **prod checkout's** copy daily at 09:00. Three independent
checks: free space on the Mac under 60 GB, a new `forced readonly` in OrbStack's VM log, and no
`Max Used Space` in `docker buildx inspect` (the cap missing) — and a fourth, `storage`, on a box
whose env file sets `ROGO_STORAGE_ROOT`: the root mounted, marked and writable
(`scripts/storage/rogo-storage-check`). A dead or read-only daemon is itself an alarm and does
not stop the others. An alarm is a macOS notification plus an `ALARM` line in
`_prod/data/host-check/host-check.log`. It removes nothing and never blocks a build or a deploy.
What each check means, its knobs and the launchd install: `scripts/box-janitor/README.md`.

## History

The dev-on-ml01 setup and its rationale are in
`_plans/_archive/dev-stack-on-ml01.md` (completed). Prod's design is
`_plans/production-deploy.md`.

### API runtime metrics

`API_METRICS_PORT` defaults to4502 and changes after an API restart. Compose pins4502 on
local/develop/copy so the Prometheus target agrees. This bare `/metrics` listener is reachable
only on the compose network; no host mapping or public Express route exposes it. Worker runtime
snapshots remain at its existing4501listener. Scrapes read snapshots and perform no diagnostic SQL.

### Database pool capacity

`DATABASE_POOL_MAX` is a positive integer, default 10, resolved once at startup by the shared
API/worker database runtime. Restart each process to change it. Every API, worker, replica and
concurrent script runtime also owns one diagnostics connection, capped independently at 1.
For A API replicas and W worker replicas, application plus diagnostics allowance is
`(A + W) × (DATABASE_POOL_MAX + 1)`; one API and one worker at the defaults allow 22 connections.
Count other database clients (Temporal, administration and scripts) separately against PostgreSQL
capacity. Runtime snapshots and metrics report the actual configured application limit.
Changing the limit does not replace safe transaction disposal or batched Git evidence reads.
Production configuration remains the operator's separate action.

Develop's API/worker inherit the same internal metrics ports from the base composition. Local's
optional develop-logs overlay also supplies Prometheus's attached target file; it scrapes
`api-develop:4502` and `worker-develop:4501` on the shared network. Production and standalone
copies use their own `api:4502`/`worker:4501` targets and have no attached develop target file.
