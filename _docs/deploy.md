# Production deploy runbook

Design doc: `_plans/deploy-per-repo-recipes.md`. The guard and verify rationale
it inherited is in `_plans/_archive/production-deploy.md`. This is the
operator-facing "how do I actually do it" version.

What exists on the box at all — the dev / prod / e2e stacks, their compose
projects, ports, volumes and databases, and which clone each runs from — is
`_docs/environments.md`. Read that first if the question is "which stack is
this" rather than "how do I deploy".

## Three concerns, three files

A deploy is three things that change for different reasons, so they live in
three places. The old `scripts/deploy.sh` was all three in 505 lines, hardcoded
to Rogo and to one box, which meant a second product could only be served by
copying the file.

| Concern | Lives | Holds |
|---|---|---|
| How to deploy **anything** | `scripts/deploy` — **in this repo**, reached as `~/bin/rogo-deploy` | SHAs, build worktrees, hook order, `.deploy/current`/`previous`, the pre-deploy dump, rollback, build and dump pruning |
| How to deploy **Rogo** | `_rogo/deploy.sh` — **in this repo** | compose files and project, the guards, migrations, health checks, logs, smoke |
| What this box **runs** | its folders — `$SOURCE_ROOT/<customer>/<product>/` | the deploy checkout `_repos/<repo>-<env>/` and the environment `_<env>/` |
| Its env and secrets | `_<env>/.env`, mode 600 | the product's whole env, plus `PUBLIC_HOST` and the optional `DEPLOY_DUMP_*` the deployer itself reads |

The deployer knows nothing about compose, Prisma or Caddy. The recipe knows
nothing about SHAs or records. **A product is a folder, and that folder is the
whole configuration** — there is no `~/deploy/` and no list of products: adding an
environment is adding `_<env>/` and a `_repos/*-<env>` checkout beside it, and
nothing else changes anywhere (repo-managment D2/D6).

Above the three sits Rogo's admin, `rogo-admin`, in its own repo. It builds each
`develop` commit's images once and keeps them in its registry, and it is where
Rogo's deploys and rollbacks are typed. It does not replace the deployer: it
runs `rogo-deploy` on the box over ssh. What it is and where it runs:
`_docs/environments.md`, "Images — built once per SHA".

`SOURCE_ROOT` is never typed: the deployer derives it from its own resolved
path, five levels up from `<root>/<customer>/<product>/_repos/<repo>/scripts/deploy`
(D7).

Three consequences worth stating outright, because each of them changes how you
work:

**1. It runs ON the box it deploys to.** No ssh in the local path, no bare repo,
no push. The code arrives by `git worktree add` from the clone that is already
on the machine. The images arrive from the admin's registry, pulled by digest,
from the admin's passed build of the SHA; without them the deploy is refused, never built here
("Images from the admin" below). The admin reaches the box the way `--box` does,
over ssh, and runs `rogo-deploy` there. `--box <name>` is the only remote form and it is literally
`ssh <name> rogo-deploy <same args>` — whatever makes `ssh <name>` work is the
operator's (a config stanza, a key, an agent); no user, host or key appears in
the deployer. An environment that moved to another box leaves a one-word
`_<env>/box` file behind (`mac03`): every command for it then goes there as if
`--box` had been typed, so `rogo-deploy status shyfox/rogo` always reaches prod, from
whichever box you type it on, and can never start a second prod here. It works the
same for every environment (`_develop/box` moves develop). A file naming this very
box means "runs here", so each environment can say where it lives and a move is a
one-word edit. An explicit `--box` wins; removing the file also means "runs here".

**2. The recipe is read from the build worktree at the deployed SHA**, never
from the box's checkout. That is the point of it living in the repo: a recipe
change ships with the commit that needs it, and a rollback gets back the recipe
that matched the code it is rolling back to.

**3. Therefore a rollback to a SHA from before the recipe existed is
impossible.** The deployer refuses and names the missing file. There is no flag
for it; the commit genuinely does not say how to deploy itself. In practice this
bit once, at the cutover: the first deploy on the new machinery could not be
rolled back, because the SHA underneath it carried no `_rogo/deploy.sh`. The
second recipe-carrying deploy is the first one with a working rollback.

## Topology

```
                         Tailscale (TLS terminates here)
                                    │
     4443 (tailnet-only) ───────────┤──── 8443 /api/github/webhook (funneled, public)
                                    │
                             127.0.0.1:8080
                                    │
                              proxy (Caddy)
                    ┌───────────────┴───────────────┐
              /api/*, /socket.io/*,             everything else
              /livez, /health
                    │                                 │
                   api                                web
                    │
                 worker  (Temporal worker — no published port)
                    │
        postgres · redis · temporal (+ UI on :8233, tailnet-only)
        loki · alloy · tempo · prometheus · grafana (:3505, tailnet-only)
        backup  (daily pg_dump sidecar)
```

Beside it, not in it: the box's own `rogo-box` project (`docker-compose.box.yml`), today the
janitor — daily Docker cleanup for the whole daemon (_docs/environments.md).

One origin: web, the API, and the Auth0 callback all share `PUBLIC_URL`
(`PUBLIC_HOST` in `_<env>/.env`). The app port is 4443 rather than bare 443 because
the `:443` root is deliberately left free (mac02, where prod started, hosts unrelated projects). The
only thing the public internet can reach on this box is the one signature-checked webhook
path, on a non-443 port. Every funneled path, on every box: `_docs/environments.md`, "Ports".

## URLs (mac03)

Prod runs on **mac03** since 2026-10-14 (`_plans/prod-to-mac03.md`). mac01 keeps local,
develop, e2e, the admin and its own `rogo-box` since 2026-12-06 (`_plans/rogo-to-mac01.md`);
its `_prod/box` says `mac03`, so `rogo-deploy status shyfox/rogo` typed on mac01 runs on mac03. The admin names the same box in
its own `.env` (`DEPLOY_BOX_PROD`); `rogo-admin status` says when the two disagree.

| What | URL |
|---|---|
| App (web + api, tailnet) | `https://mac03.tail1bf17.ts.net:4443` |
| GitHub webhook (public, funneled) | `https://mac03.tail1bf17.ts.net:8443/api/github/webhook` |
| Grafana (tailnet) | `https://mac03.tail1bf17.ts.net:3505` |
| Temporal UI (tailnet) | `https://mac03.tail1bf17.ts.net:8233` |

The webhook URL is **derived**, not configured: the recipe strips the port off
`PUBLIC_HOST` and puts `:8443` on, so a box that moves needs no edit.

## Everyday commands

Rogo's deploys and rollbacks are typed as `rogo-admin`, on the admin's box (mac01), from any
folder. A release is two commands — `~/bin/rogo-release` and `~/bin/rogo-admin` are short
wrappers:

```
rogo-release shyfox/rogo    # develop -> main, and the deploy checkouts moved to it (never deploys)
rogo-admin deploy prod      # origin/main on prod's box: its checkout moved, then rogo-deploy there
```

`rogo-release` is what puts the commit on `main`, on every box an environment runs on (its step
5b moves mac03's checkout too). Its README: `scripts/rogo-release/README.md`.

All through the `/deploy` skill (deploy, rollback) and `/deploy-status` (status, logs, smoke,
browser check), or directly:

```
rogo-admin deploy <env> [<sha>]     # develop | prod; default origin/develop | origin/main (full SHA only)
rogo-admin deploy <env> --dry-run   # names the box, moves nothing, runs rogo-deploy … --dry-run there
rogo-admin rollback <env>           # the box's previous:, its checkout moved there, then rogo-deploy rollback
rogo-admin deploys [<env>]          # every deploy and rollback: state, the hook it stopped at, the reason
rogo-admin status                   # per environment: SHA served, known good, hold, last deploy; the last build
rogo-admin builds                   # the last builds: state, failed stage, build box, log
rogo-admin build <sha>              # queue a build of one commit (a full 40-character SHA)
```

A `rogo-admin deploy` takes the admin's lock for that environment, then, on the box, runs
`move-checkout.sh` — fetch, `checkout --detach <sha>`, `pnpm install --frozen-lockfile` and every
`db:generate`; it refuses a dirty checkout and never commits or stashes — and then
`rogo-deploy shyfox/rogo <env> --sha <sha>`. The output streams to the terminal and to the
deploy's log in the admin. `--force` and `--no-check` are passed on only when typed;
the admin never adds one. A held develop — or one with CRs in flight or a `cr-*` run going —
refuses an operator deploy, which then needs `--through-hold`; prod checks only its hold. Develop
is also deployed without a command, on every passed build of its tip:
`_docs/environments.md`, "Images — built once per SHA".

**Use rogo-admin for every deployment and rollback.** Check `rogo-admin instance list` first.
If the target is missing or the admin is unavailable, stop. The box script requires the
instance ID and name supplied by the admin, including for dry runs. Direct read commands remain available.

```
rogo-deploy status shyfox/rogo               # recorded SHAs + container health + in-flight CRs
rogo-deploy logs shyfox/rogo errors          # trailing args pass through to the recipe
rogo-deploy smoke shyfox/rogo                # the public origin, unauthenticated
rogo-deploy browser-check shyfox/rogo        # a real browser signing in
rogo-deploy <cmd> rogo --box <name>   # = ssh <name> rogo-deploy <cmd> rogo …
                                      #   (implied when _<env>/box names a box)
```

Anything that is not one of the deployer's own flags is passed verbatim to the
delegated hook — `rogo-deploy logs shyfox/rogo errors --since=1h` is the recipe's `logs`
being asked for the last hour, and the deployer has no business parsing it. The
commands that take no such arguments (`deploy`, `rollback`, `status`) reject a
stray word rather than ignoring it, because a typo there would deploy something
you did not ask for.

One deploy per environment at a time. `deploy` and `rollback` hold `_<env>/.deploy/lock`, a
folder with their pid, while they run, so the admin, `rogo-release` and a hand-typed
`rogo-deploy` never race on one environment. A held lock refuses. So does a lock whose pid is
gone — a deploy died holding it: read what it left (`rogo-deploy status`), then
`rm -r` the folder. A dry run reports the lock and takes nothing. The admin holds a lock of its
own per environment on top. A held lock also refuses a checkout move: `move-checkout.sh` and
`rogo-release` never move the checkout of an environment whose lock is held on its box, and
`rogo-release` checks every checkout it moves on this box before it moves any of them.

`logs`, `smoke` and `browser-check` run against the **currently deployed**
build, never a new one. `status` and `logs` do not need the secrets file;
everything that actually runs the product does.

`--dry-run` prints every step and runs none of them. Every side effect in the
deployer goes through one `run()` helper, so the dry run is the same list as the
real run rather than a second description that drifts out of date. It is the
right first move against a SHA or a box you have not deployed before.

### Smoke and the browser check are not part of `verify`

A green deploy proves the **stack**: containers healthy, `/livez`, the worker's
own liveness, the GitHub App pointing here, and an authed route answering 401 on
`127.0.0.1:8080`. It proves nothing about TLS, the Tailscale `serve` mapping or
the Auth0 round trip, because it never leaves the box.

That is what `rogo-deploy smoke shyfox/rogo` and `rogo-deploy browser-check shyfox/rogo` are for, and
they are separate commands on purpose: a red smoke after a green deploy is an
ingress or Auth0 problem, not a bad build, so rolling back would be the wrong
reflex. Run both after a deploy that matters. `smoke` checks the public origin
unauthenticated (livez, 401, the signed-out page, the `/auth/login` redirect,
and that Auth0 *accepts* the authorize request rather than bouncing it).
`browser-check` signs in with `SMOKE_EMAIL`/`SMOKE_PASSWORD` from
`_<env>/.env`, loads `/change-requests` and `/change-requests/new` — the page
that server-side mints an access token, and the one the opaque-token bug
(dc3879c) broke while every server-side check stayed green. Exit 2 means "no
credentials configured", which is a gap in the box's secrets rather than a
broken deploy; screenshots land in `.deploy/browser-check/`.

The browser check is an operator pre-deploy step. The operator runs it against
the local stack before deploying, from the worktree whose web code the stack
serves, to see that the app signs in and renders. Use local's origin from
`_docs/environments.md` (the example below fronts web, api and Socket.io):

```bash
PUBLIC_URL=https://mac01.tail1bf17.ts.net:5443 \
PROFILE_DIR=/tmp/rogo-local-browser-profile \
SHOT_DIR=/tmp/rogo-local-browser-check \
HEADLESS=1 node scripts/prod-browser-check.mjs
```

With local's `AUTH_BYPASS=true`, no smoke credentials are needed. For real auth,
set `SMOKE_ENV_FILE` to the local smoke user's credentials file, or omit
`HEADLESS=1` to sign in once and keep the session in `PROFILE_DIR`. Keep the
local profile separate from production's profile.

It is not a change request's proof. A change request never extends
`scripts/prod-browser-check.mjs` and never proves planted failures against it.
A UI change proves itself with a component test beside the page or panel it
changes, the api stubbed — a jsdom spec, or a `*.browser.spec.tsx` (vitest
browser mode, a real Chromium) when the change is about layout — that fails
naming the regression and runs in `pnpm check`; the web e2e smoke set does not
grow per change (decision `dm-4-ui-changes-proved-by-component-test`).

The script's other read-only steps (`tenant switcher:`, `change request page:`,
`page height:` and `model uses help:` lines) print `ok`, named `skipped` or
`FAIL` lines; any FAIL exits 1, and screenshots land in `SHOT_DIR`.

### CR-3 layout rollback

There is no data migration. Revert the phases in this order, or revert the
whole layout change together:

1. Revert CR-3's `page height:` step in `scripts/prod-browser-check.mjs` and
   the CR-3 `design/traceability.md` protocol. Leave the browser-check text in
   this runbook and `_docs/environments.md` as it is: it no longer carries
   CR-3's detail (decision `dm-4-ui-changes-proved-by-component-test`). The old
   browser check is back when it has no `page height:` lines and still prints
   its `change request page:` lines.
2. Revert `apps/web/src/work-tracking/features/work-items/WorkItemsPage.tsx`,
   `apps/web/src/change-requests/components/cr-detail/base-conflict/MergeConflictTool.tsx`,
   `apps/web/app/(authed)/(work-tracking)/work-items/[ref]/intake/[n]/page.tsx`,
   `apps/web/src/change-requests/features/cr-intake/IntakeWorkspace.tsx`,
   `apps/web/src/change-requests/components/cr-detail/CrLiveView.tsx`,
   `apps/web/src/change-requests/components/cr-detail/DetailPlanSplit.tsx`,
   `apps/web/src/change-requests/components/WorkflowGraph/WorkflowGraph.tsx` and
   `scripts/lint-style.sh` together with
   `apps/web/src/change-requests/components/cr-detail/CrLiveView.spec.tsx`,
   `apps/web/src/change-requests/components/cr-detail/CrLiveView.browser.spec.tsx`
   (which took over the e2e `workflow-graph.spec.ts`'s layout cases),
   `apps/web/test/e2e/change-requests/change-requests/waiting-for-human.spec.ts`,
   `apps/web/test/e2e/work-tracking/work-items/intake.spec.ts` and
   `apps/web/src/shared/components/layout/Shell.browser.spec.tsx` (which took over
   the e2e `layout/long-content.spec.ts`); remove its additions to the browser-mode
   page-height specs (`apps/web/app/(authed)/page-height.browser.spec.tsx`,
   `apps/web/src/work-tracking/features/work-items/WorkItemsPage.browser.spec.tsx`).
3. Revert `apps/web/app/(authed)/layout.tsx`,
   `apps/web/src/shared/components/ui/fitted-page.tsx`,
   `apps/web/src/dispatch/features/in-flight/DashboardPage.tsx` and
   `apps/web/src/dispatch/features/in-flight/AreasView.tsx` together with
   `apps/web/test/browser/layout.ts` (the measures of the old e2e
   `_helpers/pageHeight.ts`) and
   `apps/web/src/dispatch/features/in-flight/DashboardPage.browser.spec.tsx` (the
   Dashboard cases of the old e2e `layout/page-height.spec.ts`).
4. Run `rogo-admin rollback prod` to return to the previous known-good
   deploy ("Rollback" below), then run the browser check and confirm the app signs in and renders
   with no `page height:` lines.

## Images from the admin

Every Rogo image is named after its commit: `rogo-api:<sha>` (the api and the worker) and
`rogo-web:<sha>`, in `docker-compose.prod.yml` and `docker-compose.develop.yml`, with
`pull_policy: never` — compose never pulls behind the recipe's back. Each is labelled
`rogo.image=rogo`. How a commit gets its images built: `_docs/environments.md`, "Images —
built once per SHA".

**An instance never calls the admin** (`_plans/deploy-instances.md`, "Security boundary"): no
URL of the admin is configured in any `_<env>/.env`, and `_rogo/deploy.sh` makes no request to
it or to its registry. The admin's agent on the box does the admin's part. When the admin
deploys a SHA that has a passed build, the agent first pulls both images onto the box by the
digests it recorded, tags them `rogo-api:<sha>` and `rogo-web:<sha>`, and then runs the deploy
with the two references in its environment:

```
ROGO_INSTANCE_ID=<id> ROGO_INSTANCE_NAME=<name> \
ROGO_API_IMAGE_REF=<registry>/rogo-api@sha256:… ROGO_WEB_IMAGE_REF=<registry>/rogo-web@sha256:… \
  rogo-deploy shyfox/rogo <name> --sha <sha>
```

That is the **pull** delivery, every box's default. A box that may open no connection to the
tailnet (mac04, publicly exposed) is a **push** box instead: the admin reads both images from its own
registry by the same digests, streams them over the deploy's ssh into the box's `docker load`,
tags them, and hands over each image's ID beside its reference — a loaded image carries no
registry `RepoDigests`, so the digest alone cannot prove it:

```
ROGO_API_IMAGE_ID=sha256:<64 hex> ROGO_WEB_IMAGE_ID=sha256:<64 hex>    # docker image inspect -f '{{.Id}}'
```

The ID is what the box's daemon reports after the load: the config digest on the classic image
store, the platform manifest's digest on the containerd store (OrbStack's). The admin checks it
is one of the two, both hashed from its registry and chained from the recorded digest, and only
a push that worked hands it over. Pull boxes never get the IDs.

`scripts/deploy` passes the references and the IDs through to the recipe, and to the far box with
`--box`. The first thing `preflight` does is `images_resolve` in `_rogo/deploy.sh`:

1. Both references must be `<registry>/rogo-{api,web}@sha256:<64 hex>`, and an ID, when handed
   over, `sha256:<64 hex>`. An ID without its reference proves nothing: the reference stays the
   build's identity.
2. Each local image must carry exactly its digest (`docker image inspect … RepoDigests`), or else
   have exactly the handed-over ID (`… {{.Id}}`). It prints which held — `rogo: rogo-api:<sha> is
   <ref> (registry digest)` or `(image id sha256:…)` — and, both proven, `rogo: images for <sha>
   are the admin's passed build — skipping pnpm check`. Only the check is skipped: `HEAD == SHA`,
   the clean tree, the `.env` keys and every guard still run.

Trust is the digest the admin recorded from the build box's own push, never a tag or a label:
the registry takes pushes from anything on the tailnet. On a push box the admin read the images
by that digest itself, so the ID it hands over carries the same trust. A local build has no
registry digest and an ID no admin handed over, so it never skips a later check.

**A deploy never builds an image.** The admin waits for a queued or running build of the SHA and
refuses when none passed. The recipe refuses too, before its gate and on every environment, when the
two images are not on the box (`rogo: REFUSED no images of <sha> on this box`), and on `--rebuild`;
`--force` and `--no-check` do not change that. Bring the images with `rogo-admin deploy`.

**Images on the box without proof.** No passed build of the SHA, a reference that is not a digest reference, an ID that is not one or
comes without its reference, a failed push, or local images that carry neither proof: each
prints one `rogo: WARNING … — pnpm check runs here` line, and images already on the box under the
SHA's name run after `pnpm check` passes there. The recipe never pulls or loads.

**The gate the recipe runs is the full one.** It is `ROGO_GATE_NO_SKIP=1 ROGO_LINT_NO_CACHE=1
pnpm check`: every stage runs, even one the checkout's `.check-all/results/` records as passed on
the same inputs (`scripts/check.sh`), and eslint lints cold, because a cached pass can be stale on
type-aware rules (`scripts/lint.sh`). It runs with `ROGO_ADMIN_URL` and `ROGO_ADMIN_TOKEN` unset,
so `scripts/check.sh`'s `GET /gate-passes/<key>` lookup cannot run. That lookup belongs to a
developer's machine and a developer's shell only. `scripts/deploy.test.sh` asserts all of it, and
that no command of a deploy reaches an admin URL.

The recipe's `build` step only confirms both images are on the box, and `up` runs with
`--no-build`.

After a PASS and its record, `prune` removes this daemon's `rogo.image=rogo` images by ID,
keeping every SHA any `.deploy/current` or `previous` of the product names, and the newest one.
It is the one pruner of deploy images on a daemon; the build box removes only the images it just
built. A prune that fails never fails the deploy. Because the previous SHA's images are kept, a
rollback between two SHAs that carry this recipe builds nothing; a rollback to an older SHA runs
that SHA's own `build()`.

### The browsers in the api image

The api image (api and worker alike) carries Chromium for the Playwright this repository locks,
in `/ms-playwright`, and sets `PLAYWRIGHT_BROWSERS_PATH` to it. The browser provisioner owns that
folder (`PlaywrightBrowserProvisioner`, `_plans/browser-provisioner-service.md`): before a change
request's checks it reads the revision the worktree's own Playwright needs, and installs it there,
as `node`, only when it is missing. So a fresh worker runs `pnpm run test` and browser-smoke
without a download, and a worktree on another Playwright still gets its own revision. Nobody
installs a browser by hand in a container, and an agent never asks a person to (prod CR-23).
`scripts/browser-image-check.sh` proves it on mac01 before a deploy: it builds the image, and runs
one web browser spec through the real runner as `node` with an empty home (`--drop-baked` empties
`/ms-playwright` first, so the runner must install it; `--image-ref <ref>` builds another commit).

## Post-deploy tests

### Core stable

The Core admin instance is `core-develop` on mac01. It tracks `develop` with automatic
deployment enabled. Check `rogo-admin builds` for the trigger and `rogo-admin deploys core-develop`
for the image deployment. The GitHub push hook and the admin tip sweep feed the builder.

The admin's design run for a deployed build starts with a sample CR. The API checks the stack,
namespace and build SHA. It registers a temporary file-backed sample repository in the existing
`rogo-mvp-test` project of the `shyfox` customer (it never creates a client, customer, product or
project), then creates a draft directly through the development CR endpoint. The sample carries the
calculator requirements from an approved assessment. It creates no work item or intake.
The driver checks the repository's effective assignments against the production policy and
inherits the model and human assignments. The agents use real subscriptions. Only the
disposable CR's inactive remote CI step changes. A system handler runs the named Node regression
test locally and rejects skipped or reused results. No remote CI result is claimed.

The driver checks the target before starting. It releases its own repository policy stop once
and approves its own integration review once the model and verification evidence is there; no
person is needed. It rejects Null agents, missing model evidence for
design, planning, implementation or review, and missing local verification. The run has a
90-minute limit and allows 15 minutes without activity progress.
Success requires completed phases and a single squash commit changing the calculator and
its regression test, with no feature branch remaining. The report retains model names and
the landed SHA after cleanup.
A failed check or failed cleanup stops the design run and fails the build's post-deploy check.

Use `rogo-admin post-deploy show <sha>` for the run ID. The design report at
`GET /api/dev/bench/runs/<run-id>/report` includes the sample result in `json.smoke`.
A successful smoke allows the remaining design checks to run. Each scenario needs a registered repository and
seed judge credentials. A missing repository fails the design check before a scenario CR starts. Manual design comparisons and local runs skip the sample CR.

### Suite lifecycle

A develop deploy is followed, unattended, by the **post-deploy suites** on that build — the design
bench first (`pnpm design:bench`, `_plans/post-deploy-bench.md`), then the **`tests` suite** (the
api's real-process specs, its sim and the slow box-script suites, which left `pnpm check`, `_plans/fake-only-build-gate.md`) —
and each build carries the verdict in the admin. Promotion to a higher environment reads it. The
bench costs real subscription usage and runs on a deployed stack, so it never joins `check:all`.

**What runs, and where.** After a PASS of a develop deploy, rogo-admin's post-deploy service
starts every configured suite through **develop's own api**: `POST /api/dev/bench/runs` with an
idempotency key, the build id, the SHA and the image digests. The api runs
`apps/api/scripts/design-bench.ts` as its own child (`CliBenchRunner`), records the run in
`run_insights.bench_runs` and its report under develop's `$DATA_DIR/bench/<run-id>/`
(`report.{json,md}`, and the child's output in `run.log`). Which environment runs suites is the
admin's `ENV_POLICY.postDeploy` (develop yes, prod no); the admin's `postdeploy` loop polls each
running suite every minute up to a ceiling (past it the attempt is `error`). A post-deploy run never
fails or rolls back the deploy itself.

**The `tests` suite, on the build box.** It needs a source tree, not a stack, so it does not go
through develop's api: the admin runs `rogo/post-deploy-tests.sh` (rogo-admin's, sent over ssh like
`build.sh`) on `BUILD_BOX`, and reads it through the same run contract (`SshBuildBoxTests`). The
script starts a detached job under `…/rogo-admin/builds/tests/<run-id>/` that takes the build
folder's lock (`kind` = tests), adds a worktree of the deployed SHA, installs it and runs that
tree's `scripts/post-deploy-tests.sh` — `test:real` (the files in
`apps/api/test/_helpers/real-process-specs.ts`), then `test:sim`, then the slow box-script suites
(`scripts/test-deploy.sh --post-deploy`: deploy, release, setup-repo, janitor and prod copy, each
past a minute on a loaded build box), one after the other — which
writes one verdict (`green` / `red`, each suite's counts and failed files); a verdict file is the
attempt's report. The job waits (`queued`) while a build holds the lock, and a build that finds
the job holding it preempts it (the attempt ends `superseded`): a build never waits or fails for
it, and the two never share the box, whose contention is why these specs left the gate. A SHA from
before the suite has no `scripts/post-deploy-tests.sh` and ends `error`. Without `BUILD_BOX` the
suite is neither started nor required. By hand: `scripts/post-deploy-tests.sh --out <file>` on a
checkout runs the same thing.

**The run API** (served by every stack but production, where `/api/dev/bench` is a 404):

| Call | Answer |
|------|--------|
| `POST /api/dev/bench/runs` `{ suite: 'design', idempotencyKey, buildId?, sha?, digests?, profile?, label?, requiredBy? }` | `201 { run }` new, `200 { run }` for a key already used — never `409`: a second run waits `queued` |
| `GET /api/dev/bench/runs?limit=&status=` | `{ runs }`, newest first |
| `GET /api/dev/bench/runs/:id` | `{ run }` — `status` queued / running / done / cancelled / superseded / error, `verdict` green / red / skipped / error, `decidedBy`, `reason`, `crIds`, `intakeIds` |
| `GET /api/dev/bench/runs/:id/report` | `{ json, markdown }`, each null until written |
| `POST /api/dev/bench/runs/:id/cancel` `{ reason?: superseded \| cancelled }` | `{ run }`; idempotent on a finished run |

It takes `Authorization: Bearer <ROGO_BENCH_TOKEN>` — the api's env key (in `_develop/.env`, at
least 16 characters) and the admin's own `ROGO_BENCH_TOKEN`, which must hold the same value — or a
person through the api's auth (`rogo.view` to read, `rogo.admin` to start or cancel; on develop's
`AUTH_BYPASS` every caller is the operator). The admin reaches each instance's api at its inventory
column `Instance.apiUrl`: `rogo-admin instance set develop --api-url <url>` (for the admin
container, `http://host.docker.internal:34500/api` is the suggestion — check that it reaches it).
The same runner is the `bench_start`, `bench_status`, `bench_report`, `bench_compare` and
`bench_cancel` tools on the `rogo-local` / `rogo-develop` MCP servers.

**One run per stack.** Whoever starts it — the admin, a tool, a person's `pnpm design:bench` — a
stack runs one bench at a time; a second is `queued` and starts when the first ends. None starts
while a person's `cr:test` / `cr:drive` run or a design bench the api did not start is going (the
api reads the container's processes): it waits, `reason: waits: …`, and tries again every 30 s.
When the api restarts, every open row ends `error` (`api restarted`); a bench child still alive is
stopped (only when its command line names that run id) and its CRs and intakes cancelled.

**A newer deploy supersedes it.** Every develop deploy first supersedes the running bench — the
admin calls `cancel` with `reason: superseded` and records that attempt `superseded` — and only
then checks whether develop is busy. A cancel stops the run's own process group (SIGTERM, SIGKILL
after 10 s) and then cancels exactly the change requests and intakes the run announced as it made
them (`ROGO-BENCH {"event":"cr"|"intake",…}` from each `cr-test --bench-run <id>` child) — never
by the `[cr:test <stamp>]` title, which a seed copies into every CR made from it. The busy probe
ignores `cr-test` children carrying `--bench-run`, so a bench never holds a develop deploy.
Known gap: a develop **rollback** does not supersede a running bench (it may need
`--through-hold`).

**How promotion reads it.** A build is green only when every required suite's newest attempt is —
the bench and, with `BUILD_BOX` set, `tests`. Each instance has `requiresPostDeploy: off | warn | green` (the
migration sets `prod-mac04` to `green` and `prod` to `warn`; every other instance `off`, whose
output is unchanged). With `green`, a deploy of a build whose develop post-deploy run is not green
— missing counts as not green — refuses with one line, `rogo: REFUSED post-deploy <status> for
<sha>`, and on the operator's path the admin writes a `refused` row; a `--dry-run` prints the same
line and exits 1. With `warn` the line is printed and the deploy goes on. The auto-deployer holds a
promotion while the build's bench is still running. A rollback is not gated: it returns to a build
that was already deployed.

**Reading and re-running.** `rogo-admin status`, `deploys` and `builds` show each build's
post-deploy status; `rogo-admin post-deploy show <sha>` shows its attempts and
`rogo-admin post-deploy run <sha>` starts a new attempt (refused for a build develop no longer
serves). `rogo-admin instance set|add <name> --requires-post-deploy off|warn|green` sets the gate.
From an editor: `bench_status`, `bench_report { runId }`, `bench_compare { baseline, candidate }`.

## What preflight refuses, and how to get past it

Preflight runs **before anything changes** — before the build, before the dump,
before any container is touched. A refusal there has cost you nothing, which is
the whole point of it being first.

Every refusal ends with one `rogo: REFUSED <reason>` line, after the lines that say why: the
deployer's own (no `_<env>/.env`, no deploy checkout, a `--sha` that is not a commit, no recipe
at the SHA or one missing a hook, a rollback with no previous deploy recorded, the deploy lock),
preflight's below, and those of `move-checkout.sh` and `rogo-release` when they will not move a
checkout. That line is how the admin tells a refusal from a failure: a non-zero exit with it is
a `refused` deploy, with its reason; anything else non-zero is `failed`. The admin never retries
with `--force`. Auto-deploy goes once per SHA: a SHA whose deploy to an environment was refused
or failed is never auto-deployed there again (an operator's `rogo-admin deploy` ships it once the
cause is fixed), and the next passed tip is a new candidate.

| Refusal | Why | What to do |
|---|---|---|
| `.env is missing` | the environment's real env lives beside it, not in the checkout | create `_<env>/.env`, mode 600 |
| `no deploy checkout at …/_repos/*-<env>` / `<sha> is not a commit in <repo>` / `<repo> does not carry _rogo/deploy.sh at <sha>` / `… defines no <hook>()` | the deployer's own, before any recipe runs: there is nothing here to deploy that SHA from, or that SHA carries no complete recipe | clone the checkout (detached); fetch it, or name the right SHA; a commit that wants deploying carries the recipe |
| `<path>/.env is missing keys .env.prod.example requires` | the example is read **at the deployed SHA** — a commit that adds a key says so before its code runs | add the named keys to `_<env>/.env`. Missing-only: extra keys are yours. Also check for **duplicate keys** — the last wins silently (`_docs/repo-management.md` §8) |
| `<product> <env> is locked by pid <n>` / `has a stale lock` | one deploy per environment ("Everyday commands") | wait for it; a stale lock (a deploy that died holding it — a Ctrl-C, a dropped ssh): read what it left, then `rogo-admin clear <env>`, which removes it only when its pid is not running (with the admin down: `rm -r _<env>/.deploy/lock` on the box) |
| `deploying <sha> but <repo> is at <head>` | `pnpm check` runs on the box's checkout, so a different tree would test something other than this deploy. A `rogo-admin` deploy moves the checkout first, so this is a hand-typed deploy's | `git -C <REPO_DIR> checkout --detach <sha>`, or `--no-check` |
| `<repo> is not clean` | same reason; `move-checkout.sh` refuses it too | commit or stash on the box. **Never** commit on someone's behalf |
| `pnpm check` red | the gate (skipped for the admin's images, whose build ran it; otherwise every stage, lint cold) — a failure, not a refusal; the summary names each red stage and its log under `.check-all/check/` | fix it, or `--no-check` if you have already run the gate elsewhere and know why |
| `REFUSING — WORKFLOW_VERSION changed` | the new worker serves `rogo-v<N>`; the CRs it lists are pinned to `rogo-v<N-1>` and would never move again | let them finish or cancel them, then deploy — or `--force` to strand them. See "Worker restart guard" below |
| `REFUSING — <n> CR(s) in flight and this deploy touches …/temporal/` | a non-version-bumping temporal change is *meant* to be replay-safe | confirm it is (`pnpm test:replay` is part of `pnpm check`), then `--force` |
| `REFUSING — prisma/migrations differ` (rollback only) | migrations are forward-only, so the old code would meet a newer schema | `--force` if you accept that, but the pre-deploy dump is the real undo |

One of these has a trap worth knowing in advance.

**The check gate assumes the box's `node_modules` match the deployed commit.**
It does not install anything. A stale Prisma client fails `pnpm check` on a
column that demonstrably exists in the schema, which reads as a real test
failure and is not one:

```bash
pnpm --filter @rogo/api exec prisma generate
```

Run that on the box after checking out a commit that changed the schema, before
deploying. A `rogo-admin` deploy does it every time (`move-checkout.sh` runs `pnpm install`
and every `db:generate`); a hand-typed one leaves it to you. Related: run `deploy` from a shell where `pnpm` works. The box's
login shell has an old Node, which pnpm 11 refuses — that is also why
`rogo-deploy logs shyfox/rogo` calls the build worktree's `scripts/logs.sh` directly instead
of going through `pnpm logs`.

## When a deploy fails

The stages are `preflight → build → dump → migrate → up → verify`, in that
order, and where it stopped tells you what state the box is in.

- **preflight** — nothing changed. Fix and re-run.
- **build** — both `rogo-*:<sha>` images reused when they are on the box ("Images
  from the admin"), else `docker compose build api web proxy` from the build worktree. The
  running stack is untouched; the old containers are still serving. The `web`
  image bakes in no URL — it reads `BROWSER_API_URL` / `BROWSER_GRAFANA_URL` at
  run time — so changing the public origin is a restart, not a rebuild.
- **dump** — `rogo-backup pre-deploy <sha>`, onto the storage drive as `pre-deploy-<sha>.dump`,
  before anything migrates; a deploy that cannot write it is refused (Backups, below). Skipped on a
  first deploy (there is nothing to dump) and when `_<env>/.env` names no `DEPLOY_DUMP_SERVICE`.
- **migrate** — a **documented no-op for Rogo**. `apps/api/docker-entrypoint.sh`
  runs `prisma migrate deploy` on every container start, so `up` performs the
  migration and a second `migrate deploy` here would only run it twice. The
  ordering the hook exists to guarantee still holds, because the dump precedes
  `up`.
- **up** — `docker compose up -d --wait --wait-timeout 600 --no-build`. **A failed
  migration surfaces here**, not in `migrate`: it kills the api container, which
  reads as a `--wait` timeout. Look at the api container's own logs first
  (`docker logs rogo-api-1`), not at the deployer's output.
- **verify** — stack health + the GitHub webhook check + the 401 + on a production box the
  `model_uses` readiness check naming no required model use that resolves to nothing
  (`_docs/environments.md`, the system status; develop shows it as `WARN`). A failure here
  **does not rotate `.deploy/current`**: that record means "known good", so a
  build that came up wrong must not claim it. The box is running the new,
  broken build and a rollback still targets the last good SHA. Say
  so, and stop.

`rogo-admin deploys` names the hook a deploy stopped at, and its reason.

### A failed migration

A migration that fails is recorded as failed in `_prisma_migrations`, and from then on every
`prisma migrate deploy` refuses with **P3009** — so every api start fails the same way, and
restarting the container does not recover it. A migration that wraps itself in one transaction
(`20261019235000_schemas_by_domain`, which moves every table to its domain's schema, holds every
statement between `BEGIN` and `COMMIT` under a 30 s `lock_timeout`) leaves nothing half-done:
the failure rolled it back. To recover:

1. Read the failed record and the cause:
   `docker exec rogo-postgres-1 psql -U rogo -d rogo -c "select migration_name, started_at, logs from _prisma_migrations where finished_at is null and rolled_back_at is null"`
   and the api container's log (`docker logs rogo-api-1`). For a migration with its own `BEGIN` …
   `COMMIT` neither names the cause: the record's `logs` is empty and the api log says only
   `current transaction is aborted` (Prisma's own write of the failure runs inside the aborted
   transaction). The cause is in Postgres' log: `docker logs rogo-postgres-1 2>&1 | grep -A2 ERROR`
   around the record's `started_at`.
2. Confirm nothing moved — for the schemas-by-domain move, `\dn` still lists the old feature
   schemas and `public` still holds the tables.
3. Remove the cause (a long transaction holding a lock: an old container still running; an
   object a later change left in a schema the migration drops).
4. Mark it rolled back: `docker exec -u node rogo-api-1 pnpm --filter @rogo/api exec prisma migrate
   resolve --rolled-back <migration name>`. (When the api container is not running — after a
   failed migration it has exited — use `docker compose run --rm --no-deps --entrypoint "" api …`
   with the same command; without `--entrypoint ""` the image's entrypoint runs `migrate deploy`
   first and stops on P3009 before the command.)
5. Restart (`docker compose up -d --wait`): the entrypoint applies the migration again.

Deploy a release that carries a migration of every table with no change request in flight:
nothing guards it, and an old worker querying while the `ALTER`s wait is what times them out.

## Rollback

`rogo-admin rollback <env>` reads `previous:` from `rogo-deploy status` on the box, moves the
box's checkout to that SHA (`move-checkout.sh`), then runs `rogo-deploy rollback`. The deployer re-deploys `.deploy/previous` through the same
`preflight → build → … → verify` path, with `DEPLOY_ROLLBACK=1` set so the
recipe's migration guard knows the direction. It refuses across a
`prisma/migrations` boundary (compared by file name, either direction) unless
`--force` — and if you force it, the **pre-deploy dump** from the original
deploy is the real undo, not the rollback command. It is on the
storage drive (Backups, below).

Its one hard limit is the one above: the target SHA must carry
`_rogo/deploy.sh`. A commit from before the recipe existed cannot be deployed by
this machinery at all, and never will be. Whether it builds: "Images from the admin".

## The run audit in Grafana

Prod's Grafana reads the run audit (`_plans/cr-retro/run-audit-service.md`) from prod's own
Postgres as `grafana_rogo_ro`, through the run audit's views in `run_insights` only. `GRAFANA_ROGO_RO_PASSWORD` is
required in `_prod/.env` (no exemption): the api's entrypoint gives the role that login at every
start, and Grafana's `Rogo (run audit)` datasource uses it. There is no admin service and no
audit overlay any more; the audit facts stay in Loki as structured logs.

## Ingress is provisioning, not deploy

Tailscale `serve`/`funnel` is set up **once per box**, by hand, and is not a
recipe hook — it does not change from deploy to deploy, and a deploy that
re-asserted it every time would be re-doing box setup on every commit. On the
box:

```bash
sudo tailscale set --operator=$USER          # once, so serve needs no further sudo

tailscale serve  --bg --https=4443 http://127.0.0.1:8080
tailscale funnel --bg --https=8443 --set-path /api/github/webhook \
                 http://127.0.0.1:8080/api/github/webhook
tailscale serve  --bg --https=3505 http://127.0.0.1:3505    # Grafana, tailnet-only
tailscale serve  --bg --https=8233 http://127.0.0.1:8233    # Temporal UI, tailnet-only
```

Local's and develop's tailnet origins, and develop's funneled webhook path, are
set up the same way: First bring-up, step 8. The admin's and its webhook path on mac01, its
registry's on mac02: "The admin", step 3.

Never `tailscale serve reset` on a box that hosts other projects: a
blanket reset wipes serve config they set up themselves. Each `--https=<port>`
call touches only that port. `tailscale serve status` is the source of truth for
what is currently mapped.

## `.env` keys

`.env.prod.example` is the checked-in template — every key prod can take, mac03's
non-secret values already filled in. The box's real
`_prod/.env` is never committed and never copied off the box.
Preflight compares **keys only**, never reads or copies values, and reads the
example at the deployed SHA so a commit that needs a new key refuses before its
code runs. It refuses a missing key, never an extra one: the storage root's keys
(`ROGO_STORAGE_*`, `_docs/repo-management.md` §5) sit in `_prod/.env` for the host
scripts, and the example leaves them out because no stack reads them.

Secrets the operator fills by hand, once, on the box:

| Key | Where it comes from |
|---|---|
| `HEALTH_TOKEN` | `openssl rand -hex 32` |
| `AUTH0_DOMAIN`/`AUTH0_CLIENT_ID`/`AUTH0_CLIENT_SECRET` | same Auth0 app as dev — copy from dev `.env` |
| `AUTH0_ISSUER`/`AUTH0_AUDIENCE` | same tenant as dev — copy from dev `.env` |
| `AUTH0_SECRET` | **fresh** `openssl rand -hex 32` — never reuse dev's |
| `GITHUB_APP_ID`/`GITHUB_APP_INSTALLATION_ID`/`GITHUB_APP_PRIVATE_KEY` | the prod GitHub App (its own App, not the dev rig's) |
| `GITHUB_WEBHOOK_SECRET` | set on the same App's webhook config |
| `CLAUDE_CODE_OAUTH_TOKEN` | Claude credential — the operator's subscription (`claude setup-token`); there is no Anthropic API key |
| `GRAFANA_ADMIN_PASSWORD` | operator's choice |
| `GRAFANA_ROGO_RO_PASSWORD` | `openssl rand -hex 24` — the run audit's read-only role `grafana_rogo_ro`: the api's entrypoint gives the role this login, prod's Grafana reads the run audit's views in `run_insights` with it (no exemption: every box sets it) |
| `SMOKE_EMAIL`/`SMOKE_PASSWORD` | a dedicated user in the Auth0 tenant, for the browser check |

`SMOKE_*` live here with the rest because they are a real login — credentials,
not repo content.

## One clone, two stacks

Full picture, including the e2e stack and every port: `_docs/environments.md`.

Prod deploys from its own checkout, `_repos/rogo-mvp-prod`, and develop from
`_repos/rogo-mvp-develop`. The edit clone, `_repos/rogo-mvp` — its working tree,
its root `.env` and its gitignored `docker-compose.override.yml` — belongs to
**local** (compose project `rogo-local`). Prod never touches any of them:

- **build context** — a detached worktree of the deployed SHA at
  `_<env>/builds/<sha>`, under the ENVIRONMENT folder, never the repo, created by the deploy and
  pruned to the current and previous ones (rollback re-ups the previous, so both
  are kept). `docker compose build` runs from there, so a half-finished edit in
  the working tree can never reach prod. It lives outside the repo on purpose: a
  build worktree is a second full copy of the source, and the dev stack's own
  tooling walks everything under the repo root — eslint descended into one and
  died on a tsconfig it could not resolve from a tree with no `node_modules`.
- **env** — `_<env>/.env`, plus the generated `.deploy/env`. The
  deployer writes the values it owns (`DEPLOY_SHA`, `PUBLIC_HOST`,
  `BACKUP_DIR`, `DATA_ROOT`, `SECRETS_FILE`); the recipe appends Rogo's own
  paths, which `docker-compose.prod.yml` guards with `:?`.
- **harness state** — under `ROGO_DATA_DIR/harness/<id>/`; a harness's runtime is in
  the image (`harness-runtimes/`), so nothing else on the box is a harness's.
- **project** — every prod compose call is pinned to `-p rogo` via
  `COMPOSE_PROJECT_NAME`/`COMPOSE_FILE`/`COMPOSE_ENV_FILES`, set by the recipe,
  with the compose files named by absolute path in the build worktree. Naming
  `COMPOSE_FILE` explicitly is also what stops compose auto-loading
  `docker-compose.override.yml`, which is the **dev** overlay. A bare
  `docker compose` typed in that folder is the dev stack, never prod.

## Worker restart guard

A deploy that touches `apps/api/src/shared/infrastructure/temporal/` while CRs are in
flight is refused unless `--force`.

A deploy where `WORKFLOW_VERSION` changed moves the worker to a new task queue
(`rogo-v<N>`). Every CR in flight is pinned to `rogo-v<N-1>`, which no worker
serves after the deploy, so those CRs would never move again. The guard counts
them:

- **None in flight** — the deploy goes through.
- **Some in flight** — refused, listing each one. Let them finish or cancel them
  (`rogo-deploy status shyfox/rogo` shows the count), then deploy.
- **`--force`** — the deploy goes through and warns with the list. Those CRs are
  stranded: terminate each workflow (`cr-<id>`) and set its row `cancelled`
  (CLAUDE.md → "Workflow code edits").

The deploy has no way to keep the old code running for them: the commented
`worker-prev` service builds from the same worktree as `worker`, so on a deploy
it would run the new code on the old queue.

## Backups + restore drill

**Backups are written to the storage drive and nowhere else.** `scripts/storage/rogo-backup` is the
one writer. It streams `pg_dump -Fc` out of the Postgres container straight into
`$ROGO_STORAGE_ROOT/rogo/$ROGO_STORAGE_BACKUPS/`, reads the file back with `pg_restore`, and only
then gives it its name; nothing is written on the box, and there is no local fallback.
Develop is backed up the same way, to `shyfox/rogo/_core-develop/backups`, before each deploy. Its
database is in the project `SHARED_COMPOSE_PROJECT` names, and the script reads it there.

- **Daily:** the launchd agent `ai.shyfox.rogo.backup` runs `rogo-backup daily` every hour; it takes
  a `rogo-<UTC time>.dump` when the newest on the drive is over 23 h old.
- **Before a deploy or a rollback:** the deployer runs `rogo-backup check` before it changes
  anything, and `rogo-backup pre-deploy <sha>` before the new version starts. When either fails the
  run is **refused**: `BACKUP FAILED: <why>`, then `rogo: REFUSED DEPLOY STOPPED: …`, which the admin
  records as the deploy's reason. `--force` does not pass it.
- **When a backup fails** it is said in four places: that output, the system status banner on every
  page of Rogo (`backup`: `BACKUP FAILED: <why>`, or `BACKUP NOT RUNNING` after 3 h without a
  report), a macOS notification on the box, and `_<env>/data/backup/status.json`, which the banner
  reads.

The admin's `backups` service, on mac01, prunes the drive: it keeps every dump for
`STORAGE_BACKUP_KEEP_DAYS` (default 90) and never removes the newest 14 dailies.
`rogo-admin status` prints its `backups prod:` line, with `FAILED` when the last pass failed or the
newest daily on the drive is over 26 h old (the admin's README, "The backups service").

A `FAILED` that names a dump (`last pass failed: <name>: pg_restore: error: …`) is a dump on
mac03 that does not read through — every other file is still copied, and the pass fails every
hour until that file is gone, either by mac03's own retention or by removing it there (only an
empty or unreadable dump: check it first, `pg_restore -l <file>`). `docker restart
rogo-admin-backups-1` on mac01 runs a pass at once instead of waiting for the hour; it touches
nothing else of the admin. Seen 2026-10-22: a 0-byte `rogo-20261015T014136.dump` kept every pass
`FAILED` until it was removed.

Restore drill (done once, repeat whenever the recipe needs re-proving):

```bash
# 1. Dump the running database (read-only, non-disruptive)
docker compose exec -T postgres pg_dump -U rogo -d rogo -Fc -f /tmp/drill.dump
docker compose cp postgres:/tmp/drill.dump ./drill.dump

# 2. Restore into a THROWAWAY container, never the running one
docker run -d --name restore-drill -e POSTGRES_USER=rogo -e POSTGRES_PASSWORD=rogo \
  -e POSTGRES_DB=rogo pgvector/pgvector:pg18
docker cp ./drill.dump restore-drill:/tmp/drill.dump
docker exec restore-drill pg_restore -U rogo -d rogo --no-owner --no-privileges /tmp/drill.dump

# 3. Verify, then tear down
docker exec restore-drill psql -U rogo -d rogo -tAc \
  "select count(*) from information_schema.tables where table_schema not in ('pg_catalog','information_schema','public')"
docker rm -f restore-drill
```

From a drive copy instead, on mac02 or mac01: skip step 1 and bind the copy read-only in step 2 —
`docker run -d --name restore-drill … -v <root>/rogo/shyfox/rogo/_prod/backups/<name>.dump:/tmp/drill.dump:ro
pgvector/pgvector:pg18` — then restore and verify as above. Compare the count with the same
query run read-only on prod (`set default_transaction_read_only=on;` first); a migration
shipped after the dump makes them differ legitimately. Drilled 2026-10-21 from
`rogo-20261021T014214.dump`: 142 tables, prod 142.

## Box state vs repo state

Everything under `_repos/<repo>-<env>` is a git checkout — disposable, and the
build worktrees are replaced wholesale on every deploy. What is not in git is
the box's own, and it is one of two kinds.

### Outside `SOURCE_ROOT` — the complete list

This table is the one list of what Rogo relies on outside `SOURCE_ROOT`.
`_docs/repo-management.md` R13 points here; adding such a thing means adding a
row here. **Nothing else of Rogo's is outside `SOURCE_ROOT`** — apart from
Docker's own images, volumes (every stack's Postgres, Loki, Tempo and
Prometheus data, `source_data`, and rogo-analyst's and rogo-bots' Hermes homes,
`<project>-hermes-home` — `_docs/repo-management.md` §4) and build cache, which live inside the OrbStack
VM's disk and are reached only through `docker`.

Every row is **per box**: a second box gets its own copy, made by its own
First bring-up. The admin's rows are only on the boxes they name (the admin's box is mac01),
the storage root's rows say which boxes carry them (the drive is on mac02, mac01 mounts the
whole drive, every other box mounts its share), and the repo webhook is GitHub's, on no box.

| Path | What it is | Why it lives there | Source in git | (Re)create | Without it |
|---|---|---|---|---|---|
| `~/bin/rogo-deploy` | a two-line wrapper that `exec`s the **prod checkout's** `scripts/deploy` | a command on PATH from any folder; pinned to the prod checkout so a deploy never follows an edit branch (R15) | the wrapper's text is R15 in `_docs/repo-management.md`; the deployer is `scripts/deploy` | First bring-up step 6 | `rogo-deploy` is not found; `$SOURCE_ROOT/shyfox/rogo/_repos/rogo-mvp-prod/scripts/deploy <args>` does the same |
| `~/bin/rogo-release` | a two-line wrapper that `exec`s the **edit clone's** `scripts/rogo-release/rogo-release` | as above; the edit clone's copy because a release runs before the prod checkout has the new code (R15) | `scripts/rogo-release/` | step 6 | the same script by its full path |
| `~/.orbstack/config/docker.json` | the Docker daemon's config; holds the build-cache cap, `builder.gc.policy` | OrbStack reads the daemon's config only from there, and one daemon serves every stack on the box | `docker/orbstack/builder-gc.json` (the `builder` key — the one source of the cap) | step 4 | BuildKit's cache grows unbounded (it reached 43 GB) toward the full disk that made the VM read-only on 2026-10-13; the host check alarms `cache-cap` |
| `~/Library/LaunchAgents/ai.shyfox.rogo.host-check.plist` | launchd's hourly schedule for the prod checkout's `scripts/box-janitor/rogo-host-check` | launchd loads a user's agents only from that folder; the check runs on the host, outside Docker, because it has to alarm when Docker itself is dead, hung or read-only | `scripts/box-janitor/ai.shyfox.rogo.host-check.plist` (a template: `@SOURCE_ROOT@` is filled in at install) | step 15 (`scripts/box-janitor/README.md`) | **only** the daily alarm (free space, a read-only VM, a missing cache cap, and the storage root where the box's env file sets it) — nothing else depends on it. Its log and marker are inside `SOURCE_ROOT`, under `_prod/data/host-check/` |
| `~/Library/LaunchAgents/ai.shyfox.rogo.backup.plist` | launchd's hourly schedule for the prod checkout's `scripts/storage/rogo-backup daily` | launchd loads a user's agents only from that folder; it runs on the host because no container may bind the storage share (R17) | `scripts/storage/ai.shyfox.rogo.backup.plist` (a template: `@SOURCE_ROOT@` is filled in at install) | the host check's steps, `scripts/box-janitor/README.md`, with this file | no daily backup; the banner says `BACKUP NOT RUNNING` |
| `~/.ssh` | the box's ssh key and `~/.ssh/config` host aliases. On the admin's box also the admin's key, `~/.ssh/rogo-admin`, and `~/.ssh/rogo-admin.known_hosts` (the host keys of every box it reaches). On the build box (mac01), mac02, mac03 and mac04, the admin's public key in `authorized_keys`, with Remote Login on | where ssh looks; `docker-compose.yml` binds it **read-only** into local's and e2e's api and worker (`/home/node/.ssh`), and `setup-repo` adds the same bind to a deployed stack's `mounts.yml` for an ssh-origin repo. The admin's two files bind read-only into the admin's container | none — the keys are the operator's | step 2 (`mkdir`); the key and aliases by the operator; the admin's: "The admin", step 2 | an ssh-origin repo (`_docs/repo-management.md` §7.1) cannot fetch or push. A missing folder is created by Docker on the first `up`. Without the admin's key on a box, or with Remote Login off, the admin cannot reach it: no build, no sweep, no deploy there |
| `/var/run/docker.sock` | OrbStack's Docker socket | the one daemon; bound into every stack's worker (local through `docker-compose.override.yml`), into the box's `janitor` (`rogo-box`) and into Alloy | none — OrbStack's | installing OrbStack (step 2) | no preview starts, the leftover reaper skips every pass, the janitor cannot run, and no container's logs reach Loki |
| `~/.orbstack/log/vmgr*.log` | OrbStack's VM log, **read** by the host check, never written | OrbStack writes it | none | OrbStack | the host check's `vm-log` check alarms that it is blind |
| Tailscale's serve and funnel mappings | the box's tailnet origins and the one public webhook port. On the admin's box also the admin (`:14710`) and its registry (`:14711`), tailnet only, and the admin's funneled `/hooks/github` on `:8443` | tailscaled keeps them in its own state, not in a file you edit | the commands: "Ingress is provisioning, not deploy" above, step 8, and "The admin", step 3 | those steps; `tailscale serve status` / `tailscale funnel status` show them | no browser reaches any stack; GitHub deliveries fail (the 5-minute reconcile timer still converges). Without the admin's: the admin's pull step cannot reach its registry (no box ever reaches the admin itself), so deploys check and build on their box, and no push reaches the builder (the 10-minute sweep still builds develop's tip) |
| The storage root, `$ROGO_STORAGE_ROOT` (`/Volumes/Storage01` on mac02, `/Volumes` on a client, whose share is `/Volumes/rogo`), and its two markers, `<root>/.rogo-storage-root` and `<root>/rogo/.rogo-storage-root` | the drive for cold data (`_docs/repo-management.md` R17). On the admin's box (mac02) it is Storage01, the external SSD, and holds the registry's data (`<root>/rogo-admin/registry`, every image pair the builder pushed) and the share `<root>/rogo/`, where the admin's `backups` service keeps its copies of prod's dumps. On every other box the share is mounted the way Finder mounts it, at `/Volumes/rogo` | off the boot disk the VM grows into; a pull happens only during a deploy, so the drive's speed costs deploy seconds. `<root>/rogo/<customer>/<product>/_<env>/` is the box's own folder on every box. The markers prove what is mounted: an unplugged macOS volume leaves `/Volumes/<name>` writable on the boot disk | the layout and its rules are R17; the admin's `docker-compose.yml` (`ROGO_STORAGE_ROOT`) and `docker/registry/entrypoint.sh`; `scripts/storage/` | "The admin", step 1 (the drive, its markers, the key in the admin's `.env`); step 7a on every other box (the Finder connect, the mount agent, the keys in its env file) | the admin's `registry` and `backups` refuse to start and say why (they come back by themselves within a minute of the drive) — with OrbStack's grant missing, their bind hangs instead; every deploy then checks and builds on its box. On any box `rogo-storage-check` fails and the host check alarms `storage`; no stack notices |
| The SMB share `rogo` and its account, `rogo-storage` (the admin's box) | macOS File Sharing of the drive's `rogo/` folder alone, read/write to one standard account with an SMB hash (`pwpolicy … SMB-NT on`), no guest | the other boxes reach the drive only through it. Only `rogo/` is shared: the volume ignores ownership, so sharing the whole of it would let every client read and delete everything on it, the registry included | none — macOS's; the share's and the account's names are the defaults of `ROGO_STORAGE_SHARE` / `ROGO_STORAGE_USER` | "The admin", step 1 | no other box mounts the share: `rogo-storage-check` fails there and the host check alarms `storage`; nothing on the admin's box changes |
| The Keychain password of `rogo-storage` (each box that mounts the share) | the item Finder saved at the one Connect to Server with *Remember this password* ticked, in the login user's login Keychain | macOS's own mount (`mount volume`, what the mount agent runs) reads it without a prompt; nothing secret goes on disk. An item made by hand with `security add-internet-password` does not work — macOS's mount asks before reading it — and blocks Finder's from being saved | none — the password is the operator's | step 7a, 2 | the agent's mount waits on a dialog and the share stays unmounted; `rogo-storage-check` fails |
| The Thunderbolt Bridge addresses: `10.77.0.2` mac02, `10.77.0.3` mac03, `10.77.0.1` mac01 | a static IPv4 address on each Mac's Thunderbolt Bridge network service (`networksetup -setmanual`), one Thunderbolt cable from each Mac Studio to mac02 | the share is mounted over the cable only — far faster than the LAN or the tailnet; static, because the mount agent names mac02 as `10.77.0.2` | none — macOS's network settings; the mount agent's plist and each client's env file name mac02's address | "The admin", step 1 (mac02); step 7a, 1 (each client) | no share on that box: there is no fallback link. `rogo-storage-check` fails and the host check alarms `storage` |
| `~/Library/LaunchAgents/ai.shyfox.rogo.storage-mount.plist` (each box that mounts the share) | a launchd agent running `osascript -e 'mount volume "smb://rogo-storage@10.77.0.2/rogo"'` at load and every 5 minutes | macOS has no setting that keeps a network share mounted; this is macOS's own mount, run in the login session (a `gui/<uid>` agent — from ssh the same command waits on an unseen dialog), so the share comes back after a reboot (the boxes log in automatically), a sleep or a pulled cable. A mounted share is left as is | `scripts/storage/ai.shyfox.rogo.storage-mount.plist` (a template: `@SERVER@` is filled in at install) | step 7a, 3 | the share is mounted only by hand, and a dropped one stays so; the host check alarms `storage` |
| OrbStack's Files and Folders grant for removable volumes (the admin's box, whose `registry` and `backups` bind the drive) | a macOS privacy grant to OrbStack | macOS grants it per app; OrbStack's VM cannot bind a removable volume (the drive) without it | none — macOS's | "The admin", step 1 | a container's bind of the root hangs — the registry's did on 2026-10-20 until the grant. No container binds the SMB share on a client (step 7a, 6) |
| The build box's build folder, `$HOME/_source/shyfox/rogo/_prod/services/rogo-admin/builds/` (holding the `rogo-mvp` clone, the lock and one worktree per build), and its toolchain (Node 24, pnpm 11.3.0, OrbStack's docker) | where the admin's `build.sh` builds every commit | the path is fixed in `build.sh` and the admin's sweep, whatever the box's `SOURCE_ROOT`; no Rogo stack mounts `_prod/` (`_docs/repo-management.md` R11), so no change request's agent can edit a tree before it is built. `build.sh` arrives in a non-login ssh shell and sets its own PATH (`~/bin`, `~/.orbstack/bin`, `/opt/homebrew/opt/node@24/bin`, Homebrew) | the admin's `rogo/build.sh` | steps 2 and 4, then "The admin", step 5 | every build fails, at stage `toolchain` or `install`; the sweep cannot read develop's tip |
| rogo-mvp's repo-level push webhook (GitHub, no box) | the trigger of every build: a push to `develop` reaches the admin's `/hooks/github` | its own secret, not a GitHub App's, so a build never depends on a Rogo stack being up | none — GitHub's; its secret is `BUILD_HOOK_SECRET` in the admin's `.env` | "The admin", step 4 | a push is built only when the 10-minute sweep finds it |
| `~/bin/rogo-admin` (the admin's box) | a two-line wrapper that `exec`s the admin's prod checkout's `bin/rogo-admin` (`$SOURCE_ROOT/shyfox/rogo/_repos/rogo-admin-prod/bin/rogo-admin`), which runs the CLI inside the admin's container (`docker exec`) | a command on PATH from any folder; the CLI shares the server's code, environment and ledger | the admin's `bin/rogo-admin` | "The admin", step 6 | `rogo-admin` is not found; `docker exec -i rogo-admin-admin-1 node dist/src/main.js <args>` does the same |
| The login shell's PATH (`~/.zprofile`) | Node 24, pnpm 11, Homebrew's bash, `~/bin` | `rogo-deploy` runs `pnpm check` in the shell it is started from, and pnpm 11 refuses an older Node | `.nvmrc`, `package.json` (`engines`, `packageManager`) | step 2 | preflight's `pnpm check` fails; `setup-repo` fails under macOS's bash 3.2 |
| Playwright's Chromium (`~/Library/Caches/ms-playwright/`) | the browser `@playwright/test` drives, and the headless shell (`chromium_headless_shell`) the web unit suite's vitest browser-mode project (`*.browser.spec.tsx`, `@vitest/browser-playwright`) launches — so it is needed wherever `pnpm check` runs: the editing clone, each deploy checkout, the build box and a change request's Linux worker. `pnpm check` installs the headless shell itself when it is missing (`scripts/check.sh`; `PLAYWRIGHT_BROWSERS_PATH`, when set, is where it goes) | Playwright installs its browsers per user | the `@playwright/test` version in `pnpm-lock.yaml` | step 3 (`pnpm exec playwright install chromium` installs both) | `rogo-deploy browser-check` and the web e2e specs cannot launch a browser, and `pnpm check`'s `test:web` stage fails |
| `~/bin/rogo-mcp` | a two-line wrapper that `exec`s the **edit clone's** `apps/api/node_modules/.bin/tsx` on `apps/api/src/platform/features/mcp/editor/cli.ts`, both by absolute path, with Node's bin folder put on PATH | the command the person's own Claude Code and Codex run as the `rogo-local`, `rogo-develop` and `rogo-prod` MCP servers (this repo's `.mcp.json`; `[mcp_servers.rogo-*]` in `~/.codex/config.toml`): Rogo's read tools and the `answer_*` tools behind the question skills (`_docs/features/agent-interface.md` §6.8). Absolute paths, Node included, because a Codex app started from the Dock has no shell PATH; `tsx` directly, not `pnpm`, because pnpm's banner on stdout would break stdio | the bridge is `apps/api/src/platform/features/mcp/editor/`; the wrapper's text is step 6 | step 6 | the harnesses show the three servers as failed and the skills say so; `pnpm rogo-mcp -- <command> --env <env> --client <client>` in the edit clone does the same by hand (not as a harness's server: pnpm's banner). The bridge reads `@rogo/api-schemas` from its built `dist/`, so after a pull that changes that package the bridge fails to start (a missing export) until `pnpm --filter @rogo/api-schemas build` or `pnpm check` rebuilds it |
| `~/.config/rogo-core-mcp/credentials/<hash>.json` (folder 0700, file 0600; `$XDG_CONFIG_HOME` moves it) | the refresh token of a person's `rogo-mcp login` on a `device` profile (prod, `local-auth`), one file per api URL (`{ apiUrl, refreshToken, savedAt }`, the name the URL's hash); the access token stays in the bridge's memory | a private file, as Claude Code (`~/.claude/.credentials.json`) and Codex (`~/.codex/auth.json`) keep theirs. Not the macOS Keychain: over SSH (VS Code Remote-SSH, where the harnesses start `rogo-mcp serve`) the login Keychain is locked and `security` answers "User interaction is not allowed". A write goes to a 0600 temp file renamed over the old one. Login writes, logout and refresh share a lock beside the credential across harnesses and temporary directories (transient, taken over when 30 s stale) | `editor/file-store.ts`, `token.ts`; the Auth0 Native application it signs in to is in step 1 and `editor/profiles.ts` | `rogo-mcp login --env <env> --client <client>`, per person, per box; one login serves both clients | `rogo-prod` (and `local-auth`) answer `UNAUTHENTICATED` with the line `I need you to: rogo-mcp login --env <env>`; `rogo-mcp logout` deletes the file and revokes the token |

Not Rogo state, but needed by one mode: a `user_session` step opens the
person's own editor over VS Code Remote-SSH (`ROGO_SSH_HOST`), so that person
needs ssh access to the box (macOS Remote Login) and their harness installed in
their account. The `rogo-*` authoring skills reach `~/.claude/skills/` through
wrappers (`_docs/features/code-map.md`, §5) — an authoring convenience, not
something any stack reads. Codex reads a person's skills from `~/.agents/skills/`,
a copy of `~/.claude/skills/` (a copy, never a link: R12), kept equal by
`~/.claude/bin/skills-sync` on each session's start once
`_plans/mvp-rework/14-skills-for-my-sessions.md` step 2.1 is in place (until then, by
hand). This repo's own skills are in git in both forms: `.claude/skills/` is the
source, `.agents/skills/` the copy `pnpm skills:sync` writes, and `pnpm lint:skills`
(inside `pnpm lint`) fails on any difference. Codex's MCP servers for `rogo-mcp` are
`[mcp_servers.rogo-local|rogo-develop|rogo-prod]` in the person's
`~/.codex/config.toml`, each running `~/bin/rogo-mcp` by absolute path with
`--client codex` — the person's harness config, as `.mcp.json` is Claude Code's.

### Inside `SOURCE_ROOT` but not in git

The full layout and its rules: `_docs/repo-management.md`.

- `_<env>/.env` — the environment's env and secrets, mode 600. They live beside
  the environment, not in a checkout, for exactly this reason: a checkout you
  can re-clone must not be the only copy of a secret.
- `_<env>/mounts.yml` — the per-product `_repos` binds this environment's
  containers get
- `_repos/rogo-mvp/.env`, `_repos/rogo-mvp/docker-compose.override.yml` and
  the working tree — LOCAL's (project `rogo-local`); both files are gitignored
  and nothing in the repo templates the override (step 10 gives its shape)
- `_<env>/data` (`ROGO_DATA_DIR`) — prompts, fixtures, cr-test seeds, harness
  state, the host check's record (`_prod/data/host-check/`), and the
  `rogo-preview` keypair under `preview/` that `apps/api/scripts/preview/deploy-ssh.sh`
  uses for a repo whose preview runs on another machine. **Not** clones or
  worktrees — those are under `SOURCE_ROOT` (`_repos/<repo>.git`,
  `_repos/<repo>-worktrees/`), reached through the `mounts.yml` binds
- `_<env>/builds/<sha>` — the detached build worktrees
- `_repos/<repo>-<env>/.deploy/{current,previous,env,env.rogo}` — the deploy
  record plus the two compose interpolation files, regenerated every run
- `_<env>/.deploy/lock` — present only while a deploy or rollback runs ("Everyday commands")
- the admin, a repository of product rogo, on the admin's box: `shyfox/rogo/_repos/rogo-admin`
  (edit clone), `shyfox/rogo/_repos/rogo-admin-prod` (what it runs from — no Rogo stack binds it,
  `_docs/repo-management.md` §1a C), and its runtime `shyfox/rogo/_prod/services/rogo-admin/`:
  `.env` (mode 600), `data/` (`builds/<id>.log`, `deploys/<id>.log`) and `builds/` (the build
  folder); its ledger is database `rogo_admin` on local's Postgres.
  Its README is the detail
- `$SOURCE_ROOT/ports.md` — the box's port registry (step 5); `setup-repo`
  allocates preview blocks from it
- Registered repositories, activity→agent assignments — rows in each stack's
  database (a Docker volume), set after the first deploy through the UI/API
  where the seed does not make them

A cutover to a new box carries the database (`pg_dump`/restore) and re-generates
everything else fresh — the rogo clones under `SOURCE_ROOT` re-clone on first
use, the preview keypair is regenerated, not copied, and every row of the table
above is made again by First bring-up.

## First bring-up (a new box)

How a brand-new Mac becomes a box running Rogo's stacks — prod, local, e2e,
develop, and the CR previews they start. It is not automated (there is one box
today, and a bootstrap script for a population of one is a guess), so this list
**is** the procedure: top to bottom, in order, every command on the box. Each
step names the file that owns its detail. Where a value cannot come from the
repo — a secret, an account, a choice — the step says **(operator)** and where
the value goes.

The order is forced in four places: the build-cache cap goes in before the
first image is built (applying it restarts the daemon); the storage share's
mount (step 7a) comes after the env file that names it; local comes up before
develop (develop runs on local's Postgres, Redis and Temporal, and its deploy
refuses while they are missing); the host check comes after the first prod
deploy (it runs the prod checkout's copy and writes into `_prod/data/`).

### 0. What you choose

Nothing below names a particular machine. Decide these first; the steps use the
names on the left.

| Input | What it is | Where it ends up |
|---|---|---|
| `$SOURCE_ROOT` | the one folder everything of Rogo's on this box lives under (R1), an absolute path — e.g. `$HOME/_source` | every step; `export` it in the shell you work in. Written literally only into the `~/bin` wrappers, the launchd plist, the edit clone's `.env` and `_develop/.env` |
| `<host>` | the box's full tailnet name, `<machine>.<tailnet>.ts.net` | `PUBLIC_HOST`, `DEVELOP_ORIGIN`, `DEV_GRAFANA_URL`, the override's origins, the GitHub App webhook URLs, Auth0's URLs |
| `<preview-host>` | the name a browser resolves this box by, for a CR preview's URL (the short tailnet name works on the tailnet) | `ROGO_PREVIEW_URL_HOST` in each env file |
| `<ssh-host>` (optional) | the box as a person's `~/.ssh/config` names it, for `user_session` VS Code links | `ROGO_SSH_HOST` |
| `<docker-gid>` | the gid of the Docker socket **inside the OrbStack VM** (step 7 prints it) | `ROGO_DOCKER_GID`, the override's `group_add` |
| The tailnet ports | prod `4443`, local `5443`, develop `6443`, Grafana `3505`, Temporal UI `8233`, the funneled webhook `8443` | step 8. `8443` is fixed: the recipe derives every webhook URL as `<host>:8443/…`, and Funnel accepts only 443, 8443 and 10000. The others are defaults — 4443 rather than 443 because a box may host other projects — and move only with `PUBLIC_HOST` / `DEVELOP_ORIGIN` and the override's origins |
| Model routes | the providers this box's harnesses reach, `ROGO_PROVIDER_<ID>_URL` (and `_KEY` when keyed) | each env file. The URLs in `.env.example` / `.env.prod.example` name other machines on today's tailnet — use the ones this box can reach (operator) |
| Which environments | whether this box runs prod, develop, local, e2e — all four is what this list does | a box that runs a subset skips the steps of the rest; see "A second box" below for what that changes |

### 1. Accounts and secrets (operator)

None of these can come from the repo. Have them before step 7.

| What | For | Goes into |
|---|---|---|
| Write access to `github.com/johann1120/rogo-mvp` and `github.com/johann1120/rogo-mvp-test` — `gh auth login`, then `gh auth setup-git`, on the box | the clones; `rogo-release` pushes `develop:main` | git's credential helper |
| **Prod's GitHub App**: its ID, private key, installation ID and webhook secret. Installed on `rogo-mvp` — production's seeded row clones it over https, so the App's token is how prod reaches it (`_docs/repo-management.md` §7.1). Webhook `https://<host>:8443/api/github/webhook`, subscribed to `push` | prod | `_prod/.env`: `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_WEBHOOK_SECRET` |
| **The rig's GitHub App** — a second App, because an App has one webhook URL. Installed on `rogo-mvp-test`; webhook `https://<host>:8443/develop/api/github/webhook`, `push` | develop, and local (which receives no deliveries and converges on the reconcile timer) | the same four keys in `_develop/.env` and the edit clone's `.env` |
| An Auth0 tenant and application: domain, client ID and secret, issuer, audience. Add `https://<host>:4443/auth/callback` and a matching logout URL to the application (`.env.prod.example`) | prod's sign-in; `env.ts` requires the `AUTH0_*` keys in every environment, even under `AUTH_BYPASS` | `AUTH0_*` in each env file; `AUTH0_SECRET` is generated fresh per environment (`openssl rand -hex 32`) |
| A dedicated smoke user in that tenant | `rogo-deploy browser-check` | `SMOKE_EMAIL`, `SMOKE_PASSWORD` in `_prod/.env` |
| Optional: an Auth0 **Native** application in that tenant, made once, not per box (a Native application has no secret). Its settings, all four needed: Application Type **Native**; Advanced Settings → Grant Types **Device Code** and **Refresh Token** ticked (without Device Code, `/oauth/device/code` answers `unauthorized_client: Unauthorized or unknown client`, exactly as for an id that does not exist); refresh-token rotation on; only connections with closed sign-up enabled. On the API (`https://api.rogorails.com`) **Allow Offline Access** on (without it the sign-in succeeds but `login` stops with "offline_access refused") | `rogo-mcp login` (the device flow) on prod and `local-auth`, so a person's own editor reads and acts as that person | its client id as `ROGO_MCP_AUTH0_CLIENT_ID`, with `AUTH0_ISSUER` and `AUTH0_AUDIENCE`, in the editing checkout's gitignored `.env` (or the process environment); never in source. Unset, `login` says so |
| A Claude subscription token — `claude setup-token` on any machine with a browser; there is no Anthropic API key | every Claude agent | `CLAUDE_CODE_OAUTH_TOKEN` in each env file |
| The model routes of step 0 and any `_KEY` they need | dsh, the default headless harness, and the `providers` check | each env file |
| A Tailscale account with this box on the tailnet, HTTPS certificates enabled and Funnel allowed for the box (the tailnet's admin settings) | every ingress | — |
| Optional: Codex and Grok plan logins | the subscription pairs | `_docs/environments.md`, "Logging in, once per environment" (step 14) |

### 2. Tools on the Mac

1. **Homebrew** (brew.sh). It installs the Xcode Command Line Tools, which also
   carry the `python3` that `pnpm logs` uses.
2. `brew install git gh jq bash node@24`:
   - `bash` — `scripts/setup-repo/setup-repo` uses associative arrays and
     `mapfile`, which macOS's `/bin/bash` 3.2 lacks. Homebrew's bash must come
     first on PATH (the scripts start `#!/usr/bin/env bash`).
   - `jq` — merges the build-cache cap (step 4).
   - Node 24, 24.22.1 or later (the 2026-10-21 security fixes) — `.nvmrc` names the exact
     version, `engines` `>=24.22.1 <25` in `package.json`, and `engineStrict` makes pnpm refuse
     an older one; the images pin the same version (`node:24.22.2-slim`/`-alpine`). `node@24`
     is keg-only: put `$(brew --prefix node@24)/bin` first on PATH (nvm or fnm
     reading `.nvmrc` does the same job).
   - pnpm 11 — `corepack enable` (Corepack ships with Node 24) makes `pnpm` the
     version `packageManager` pins.
3. **PATH**, in `~/.zprofile`: Homebrew, Node 24's bin, then `$HOME/bin` (macOS
   does not put `~/bin` on PATH). Open a new shell and check `node -v` (v24.22.1 or later),
   `pnpm -v` (11), `bash --version` (5). Every later step runs in such a shell —
   `rogo-deploy` runs `pnpm check`, and pnpm 11 refuses an older Node.
4. **OrbStack** — `brew install --cask orbstack`, open it once and let it finish.
   `docker version`, `docker compose version` and `docker buildx version` must
   all answer, and `command -v docker` must print `/usr/local/bin/docker` or a
   path under `/opt/homebrew/bin` — the host check's launchd job sees only
   those. Start no stack yet.
5. **Tailscale** — the Mac app, signed in to the tailnet. `tailscale version`
   must show the CLI and the app at the same version: a mismatch has served a
   bad Funnel certificate and broken GitHub deliveries.
6. `mkdir -p ~/.ssh && chmod 700 ~/.ssh`. Put the box's key and `~/.ssh/config`
   aliases there when a governed repo uses an ssh origin (operator).
7. Optional: `brew install shellcheck`, needed only to change the shell scripts.

### 3. The product folder and the three checkouts

```sh
export SOURCE_ROOT=<your choice>          # step 0
ROGO=$SOURCE_ROOT/shyfox/rogo
mkdir -p $ROGO/{_repos,_local/{data,backups},_develop/{data,backups,builds},_prod/{data,backups,builds}}
mkdir -p $ROGO/_local/data/cr-test/seeds  # develop binds it (ROGO_CR_SEEDS, step 13)

git clone https://github.com/johann1120/rogo-mvp.git $ROGO/_repos/rogo-mvp            # the edit clone — runs local
git -C $ROGO/_repos/rogo-mvp checkout develop
git clone https://github.com/johann1120/rogo-mvp.git $ROGO/_repos/rogo-mvp-prod       # prod's deploy checkout
git -C $ROGO/_repos/rogo-mvp-prod checkout --detach origin/main
git clone https://github.com/johann1120/rogo-mvp.git $ROGO/_repos/rogo-mvp-develop    # develop's deploy checkout
git -C $ROGO/_repos/rogo-mvp-develop checkout --detach origin/develop

for d in rogo-mvp rogo-mvp-prod rogo-mvp-develop; do
  (cd $ROGO/_repos/$d && pnpm install --frozen-lockfile && pnpm harnesses:install \
     && pnpm --filter @rogo/api exec prisma generate && pnpm exec playwright install chromium)
done
(cd $ROGO/_repos/rogo-mvp && pnpm check)   # the toolchain works: typecheck, lint, tests on fakes
```

All three environment folders exist from the start (R6); the layout is
`_docs/repo-management.md` §2. The deploy gate (`pnpm check`) runs in each deploy
checkout and installs nothing itself, which is why they are installed here;
`rogo-release` re-installs them on every release. `.deploy/` is already in
`.gitignore` (R10), and `main` exists on origin (R8). No symlinks anywhere (R12).

### 4. The build-cache cap — before anything is built

Applying it restarts the one Docker daemon every stack shares. Merge the repo's
`docker/orbstack/builder-gc.json` (its `builder` key — the file is the one
source of the cap; change it there) into OrbStack's daemon config, keeping a
copy, from the edit clone:

```sh
cd $ROGO/_repos/rogo-mvp
mkdir -p ~/.orbstack/config
[ -s ~/.orbstack/config/docker.json ] || echo '{}' > ~/.orbstack/config/docker.json
bak=~/.orbstack/config/docker.json.bak-$(date +%F)
cp ~/.orbstack/config/docker.json "$bak"
jq -s '.[0] * .[1]' "$bak" docker/orbstack/builder-gc.json > ~/.orbstack/config/docker.json
orb restart docker
docker buildx inspect | grep 'Max Used Space'    # one line per rule
```

It has to be `policy`: OrbStack injects a policy of its own, and moby ignores
the `defaultMaxUsedSpace` / `defaultReservedSpace` / `defaultKeepStorage` keys
whenever one exists. `keepDuration` is not a key, and a rule dockerd cannot read
stops it from starting — that is what the copy is for (`cp "$bak"
~/.orbstack/config/docker.json`, `orb restart docker`). On a box already running
stacks, `orb restart docker` kills them all: `_docs/environments.md`, "Disk on
the box", says how to bring them back.

### 5. The port registry

`$SOURCE_ROOT/ports.md` is the box's register of every host port — Rogo's and
any other project's. `setup-repo` creates it if missing and allocates each
governed repo's 20-port preview block from it, counting every number already
written there as taken. Write Rogo's own rows into it **before** step 12, so no
block is ever handed out on top of them: the four stacks' ports
(`_docs/environments.md`, "Ports") and the tailnet ports of step 0. rogo-mvp has
no preview, so it takes no block.

### 6. The commands on PATH

```sh
mkdir -p ~/bin
cat > ~/bin/rogo-deploy <<EOF
#!/bin/sh
exec $ROGO/_repos/rogo-mvp-prod/scripts/deploy "\$@"
EOF
cat > ~/bin/rogo-release <<EOF
#!/bin/sh
exec $ROGO/_repos/rogo-mvp/scripts/rogo-release/rogo-release "\$@"
EOF
chmod +x ~/bin/rogo-deploy ~/bin/rogo-release
rogo-deploy --help

# rogo-mcp: Rogo's read tools in a person's own Claude Code or Codex (agent-interface.md §6.8)
cat > ~/bin/rogo-mcp <<EOF
#!/bin/sh
PATH="$(dirname "$(command -v node)"):\$PATH" exec $ROGO/_repos/rogo-mvp/apps/api/node_modules/.bin/tsx $ROGO/_repos/rogo-mvp/apps/api/src/platform/features/mcp/editor/cli.ts "\$@"
EOF
chmod +x ~/bin/rogo-mcp
rogo-mcp tools --env local --client claude_code   # once local is up (step 10)
```

Files, never symlinks. `rogo-deploy` names the **prod** checkout, never the edit
clone, or a prod deploy would follow whatever branch someone is working on;
`rogo-release` names the edit clone on purpose (R15), and so does `rogo-mcp`: the
bridge is the edit clone's code, run by `tsx` with Node's bin folder baked in when
the wrapper is written, because a harness started from the Dock (the Codex app) has
no shell PATH, and a `pnpm` banner on stdout would break the MCP stdio stream. The deployer derives
`SOURCE_ROOT` from its own resolved path, so nothing else tells it where
anything is.

### 7. Prod's env file and binds

```sh
cp $ROGO/_repos/rogo-mvp-prod/.env.prod.example $ROGO/_prod/.env && chmod 600 $ROGO/_prod/.env
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock alpine stat -c %g /var/run/docker.sock   # <docker-gid>
```

Then edit `_prod/.env`:

- **Keep every key** `.env.prod.example` has. The recipe refuses a file missing
  any of them — it compares keys only, so an empty value passes. That includes
  `PUBLIC_URL`, whose value is dead: compose takes `PUBLIC_URL` from
  `PUBLIC_HOST` (the recipe writes it into `.deploy/env.rogo`, which wins).
- **The secrets** — the table under "`.env` keys" above, from step 1.
- **The box's facts.** The example's filled-in values name today's machines;
  replace each: add `PUBLIC_HOST=https://<host>:4443` (scheme and port; the
  deployer refuses without it), `ROGO_PREVIEW_URL_HOST=<preview-host>`,
  `ROGO_DOCKER_GID=<docker-gid>` (on OrbStack the host's own `stat` of the
  socket answers wrongly), and the `ROGO_PROVIDER_*_URL` lines of step 0.
- **The deployer's keys:** `DEPLOY_DUMP_SERVICE=postgres`, `DEPLOY_DUMP_USER=rogo`,
  `DEPLOY_DUMP_DB=rogo`, so it dumps before every deploy, and
  `ROGO_STORAGE_ROOT` and `ROGO_STORAGE_BACKUPS`, the drive and the folder the dumps go to.
- **Optional brakes:** `JANITOR_*` (the janitor sidecar) and `CR_REAPER_*` (the
  leftover reaper) — `_docs/environments.md`, "Disk on the box". A new box has
  nothing to remove, so the defaults are fine; `report-only` is the brake for a
  box that already carries leftovers.
- **Never** `DEPLOY_ROOT`, `DATA_ROOT`, `REPO`, `BRANCH`, `RECIPE` or any
  `ROGO_*` root — derived (`_docs/repo-management.md` §5).

`_prod/mounts.yml` — prod governs `rogo-mvp`, so its clone and worktrees must
land in `_repos` on the host, not in a Docker volume:

```yaml
services:
  api:
    volumes:
      - ${ROGO_SOURCE_ROOT}/shyfox/rogo/_repos:${ROGO_SOURCE_ROOT}/shyfox/rogo/_repos
  worker:
    volumes:
      - ${ROGO_SOURCE_ROOT}/shyfox/rogo/_repos:${ROGO_SOURCE_ROOT}/shyfox/rogo/_repos
```

Every other product prod governs gets its lines from `scripts/setup-repo/setup-repo
… --govern prod` (`_docs/repo-management.md` §6–7). Then **preflight the file**
(`_docs/repo-management.md` §8): duplicate keys, every path it names, the
checkout's SHA and Prisma client. Each of those cost a deploy attempt on
2026-09-21.

### 7a. The storage root — reaching the drive

The storage root (`_docs/repo-management.md` R17) is one drive, Storage01, attached to mac02;
"The admin", step 1 sets it up there, and mac02 skips this step. Every other box mounts the
drive's shared `rogo/` folder over SMB, over a Thunderbolt cable to mac02, **the way Finder does**:
at `/Volumes/rogo`, with the password Finder saved in the login Keychain. A small launchd agent
runs macOS's own `mount volume` at login and every 5 minutes, so the share comes back by itself
after a reboot (these boxes log in automatically), a sleep or a pulled cable. There is no mount
script and no fallback link: no cable, no share. A box that keeps no cold data skips this step.
Set up and proven on mac01 and mac03, 2026-10-21.

1. **The cable** (operator). A Thunderbolt cable from this box to mac02. Then this box's
   address on the Thunderbolt Bridge — `10.77.0.3` mac03, `10.77.0.1` mac01 (mac02 is
   `10.77.0.2`); no sudo needed:

   ```sh
   networksetup -setmanual "Thunderbolt Bridge" 10.77.0.3 255.255.255.0   # this box's address
   ping -c1 10.77.0.2 && nc -z -G 5 10.77.0.2 445                          # mac02 and its SMB port
   ```

2. **Connect once in Finder** (operator, at the box's screen): Go → Connect to Server,
   `smb://rogo-storage@10.77.0.2/rogo`, the account's password, **Remember this password in my
   keychain** ticked. It mounts at `/Volumes/rogo`. From an ssh session, `open
   "smb://rogo-storage@10.77.0.2/rogo"` puts the same dialog on the box's screen.

   Only Finder's own Keychain item works. An item made by hand with `security
   add-internet-password` is one macOS's mount will not read without a dialog, and while one exists
   for the address Finder's "Remember" does not replace it — delete every such item first:
   `while security delete-internet-password -a rogo-storage >/dev/null 2>&1; do :; done`.

3. **The mount agent** — `~/Library/LaunchAgents/ai.shyfox.rogo.storage-mount.plist`, from the
   template `scripts/storage/ai.shyfox.rogo.storage-mount.plist`, mac02's address filled in:

   ```sh
   mkdir -p ~/Library/LaunchAgents
   sed 's|@SERVER@|10.77.0.2|g' scripts/storage/ai.shyfox.rogo.storage-mount.plist \
     > ~/Library/LaunchAgents/ai.shyfox.rogo.storage-mount.plist
   launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.shyfox.rogo.storage-mount.plist
   ```

   It runs `osascript -e 'mount volume "smb://rogo-storage@10.77.0.2/rogo"'` at load and every 5
   minutes; on a share already mounted it does nothing. It must run in the login session (a
   `gui/<uid>` agent): the same command from an ssh session waits on a dialog no one sees.
   **Proven** 2026-10-21: the share unmounted by hand on mac01 and mac03 came back by itself within
   5 minutes on both.

4. **The keys**, in this box's env file — `_prod/.env` (step 7) on a box that has one; on a box
   that deploys nothing, `_local/.env`, mode 600, holding these keys alone
   (`_docs/repo-management.md` §2, §5) — read by name, never sourced:

   ```sh
   ROGO_STORAGE_ROOT=/Volumes          # the share is <root>/rogo = /Volumes/rogo
   ROGO_STORAGE_SERVER_TB=10.77.0.2    # names the link in the check's output
   ```

   No stack reads these keys, which is why `.env.prod.example` does not list them; the host check
   does (its `storage` check).

5. **Check it**: `scripts/storage/rogo-storage-check`. Every line passes — the env file, the share
   mounted at `/Volumes/rogo` over `thunderbolt (10.77.0.2)`, the share's marker, a probe written
   and removed under this box's own folder (`/Volumes/rogo/<customer>/<product>/_<env>/`), free
   space. `--dry-run` skips the probe.

6. **No container binds the share.** An SMB share bind-mounted into an OrbStack container can hang
   OrbStack itself (orbstack/orbstack#822): on mac03, 2026-10-21, a container's listing of the
   share hung, the container could not be killed and the share could not be unmounted until
   OrbStack was restarted — which restarts every stack on the box. What needs the drive's data
   reads it on the host, or on mac02, where the drive is local.

### 8. Ingress — once per box

Prod's mappings are "Ingress is provisioning, not deploy" above. Local's and
develop's tailnet origins front web, api and Socket.io on one origin each
(`_docs/environments.md`, "URLs"); develop's webhook is a second funneled path
on `8443`:

```bash
# local — https://<host>:5443
tailscale serve --bg --https=5443 http://127.0.0.1:13500
tailscale serve --bg --https=5443 --set-path /api       http://127.0.0.1:14500/api
tailscale serve --bg --https=5443 --set-path /socket.io http://127.0.0.1:14500/socket.io
# develop — https://<host>:6443
tailscale serve --bg --https=6443 http://127.0.0.1:33500
tailscale serve --bg --https=6443 --set-path /api       http://127.0.0.1:34500/api
tailscale serve --bg --https=6443 --set-path /socket.io http://127.0.0.1:34500/socket.io
tailscale funnel --bg --https=8443 --set-path /develop/api/github/webhook \
                 http://127.0.0.1:34500/api/github/webhook
# local's Grafana, which develop's web links to (DEV_GRAFANA_URL, step 13)
tailscale serve --bg --https=13505 http://127.0.0.1:13505
tailscale serve status; tailscale funnel status
```

Point prod's App webhook at `https://<host>:8443/api/github/webhook` and the
rig's at `https://<host>:8443/develop/api/github/webhook` (step 1). A deploy's
`verify` checks each against GitHub.

### 9. The first prod deploy

```sh
rogo-admin deploy core-prod <sha> --dry-run
rogo-admin deploy core-prod <sha>
```

It runs `pnpm check` in the prod checkout, builds api, web and proxy, takes no
dump (there is nothing to dump yet), starts the stack — the api's entrypoint
migrates and seeds — and verifies. Then:

1. **Fix what is red.** A first bring-up comes up `down` — nothing is assigned
   yet — and that is deliberate: the api is what serves the pages that fix it,
   so it never refuses to boot, and `verify` never fails on the status (it probes
   `/livez`, see `scripts/stack-verify.sh`) — save one line of it: a required model
   use that reaches no model (`model_uses`). Open `https://<host>:4443`: the
   banner names every failed check and links to its fix. For the blocking one,
   **Activities → global scope → Apply the default policy** writes every
   missing global assignment in one action (`_docs/environments.md`, "Can this
   stack process work?").
2. `rogo-deploy smoke shyfox/rogo` and `rogo-deploy browser-check shyfox/rogo`,
   both green.
3. The box's janitor is up (step 16): `docker logs rogo-box-janitor-1` shows a
   pass. No deploy starts or restarts it.

### 10. Local

The edit clone's `.env` (gitignored, mode 600) is local's whole env:

```sh
cd $ROGO/_repos/rogo-mvp
cp .env.example .env && chmod 600 .env
```

then set or add:

| Key | Value |
|---|---|
| `COMPOSE_PROJECT_NAME` | `rogo-local` — required; `docker-compose.yml` refuses without it |
| `COMPOSE_FILE` | `docker-compose.yml:docker-compose.override.yml:docker-compose.develop-logs.yml` — the last ships develop's logs into local's Loki and its run audit into local's Grafana |
| `DEVELOP_COMPOSE_PROJECT` | `rogo-develop` — required by that overlay |
| `ROGO_SOURCE_ROOT` | `$SOURCE_ROOT`, written out |
| `ROGO_DATA_DIR`, `ROGO_GIT_DATA` | both `$SOURCE_ROOT/shyfox/rogo/_local/data`, written out — equal (R4) |
| `AUTH_BYPASS` | `true` — local's posture; any tailnet device that opens it is the operator |
| `AUTH0_*`, `HEALTH_TOKEN` | the tenant values of step 1, a fresh `AUTH0_SECRET`; `HEALTH_TOKEN` from `openssl rand -hex 32` |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_WEBHOOK_SECRET` | the rig's App (step 1) — all three App keys or none |
| `CLAUDE_CODE_OAUTH_TOKEN`, `ROGO_DEFAULT_HARNESS`, `ROGO_PROVIDER_*` | step 1 and step 0 |
| `ROGO_PREVIEW_URL_HOST` | `<preview-host>` — the rig's previews run on this box |
| `LOKI_RETENTION_PERIOD`, `TEMPO_BLOCK_RETENTION`, `RUN_RECORD_LOG_RETENTION_HOURS` | keep the example's `72h`, `72h`, `72` — develop's logs live here too |
| `GRAFANA_ROGO_RO_PASSWORD` | any value; develop's env repeats it (the role is cluster-wide) |
| optional `CR_REAPER_*`, `ROGO_SSH_HOST`, `ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS` | `_docs/environments.md` ("The leftover reaper", "Subscriptions") |

`docker-compose.override.yml` — gitignored and box-local, and nothing in the repo
templates it. It moves every published port to prod's +10000 (without it, local
would bind prod's ports), names local's tailnet origin, and gives the worker the
Docker socket that previews and the leftover reaper need. Its shape, with step 0's
values filled in:

```yaml
services:
  postgres:
    ports: !override ["127.0.0.1:15436:5432"]
  redis:
    ports: !override ["127.0.0.1:16381:6379"]
  temporal:
    ports: !override ["127.0.0.1:17233:7233"]
  temporal-ui:
    ports: !override ["127.0.0.1:18233:8080"]
  api:
    ports: !override ["127.0.0.1:14500:4500", "127.0.0.1:19229:9229"]
    environment:
      WEB_ORIGIN: https://<host>:5443
      APP_BASE_URL: https://<host>:5443
    extra_hosts:
      - "host.docker.internal:host-gateway"
  worker:
    group_add: ["<docker-gid>"]
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
    environment:
      APP_BASE_URL: https://<host>:5443
    extra_hosts:
      - "host.docker.internal:host-gateway"
  web:
    ports: !override ["127.0.0.1:13500:3500"]
    environment:
      BROWSER_API_URL: https://<host>:5443
      BROWSER_GRAFANA_URL: https://<host>:13505
      APP_BASE_URL: https://<host>:5443
      WEB_ORIGIN: https://<host>:5443
  loki:
    ports: !override ["127.0.0.1:13501:3100"]
  tempo:
    ports: !override ["127.0.0.1:13502:3200", "127.0.0.1:14318:4318", "127.0.0.1:14317:4317"]
  prometheus:
    ports: !override ["127.0.0.1:19595:9090"]
  grafana:
    ports: !override ["127.0.0.1:13505:3000"]
```

The governed products' `_repos` binds go under `api:` and `worker:` — step 12
adds the rig's. Then:

```sh
docker compose config >/dev/null      # every required variable resolves
docker compose up -d
curl -s http://127.0.0.1:14500/livez
curl -s http://127.0.0.1:14500/api/system-status    # "operational": the seed ran
```

Local has no restart policy: after a daemon restart it is `docker compose up -d`
again (`_docs/environments.md`, "Disk on the box").

### 11. e2e

```sh
cd $ROGO/_repos/rogo-mvp
pnpm e2e:smoke > /tmp/e2e-smoke.log 2>&1    # minutes — run it in the background and read the log
```

It builds and seeds its own stack, `rogo-e2e-1` (the one stack of `scripts/e2e-stack.sh`;
`docker-compose.e2e.yml`, its own ports, database and data volume; api, worker, web, postgres,
redis and temporal, no observability services), and runs the 8 kept e2e files (3 api, 5 web)
against it. The stack stays up between runs; `pnpm e2e:stack:down` removes it with its volumes,
and any other `rogo-e2e-<n>` an older sharded run left.

### 12. The rig — `rogo-mvp-test`, governed by local and develop

The rig is setup B (`_docs/repo-management.md` §1a): its own product, governed
only, never deployed. `scripts/setup-repo/setup-repo` puts it on the box and
writes its binds into local's override and develop's `mounts.yml`; it refuses a
bind file that is missing or has no `api`/`worker` service, so develop's gets
its two service names first:

```sh
RIG=$SOURCE_ROOT/shyfox/rogo-mvp-test
mkdir -p $RIG/_repos
git clone https://github.com/johann1120/rogo-mvp-test.git $RIG/_repos/rogo-mvp-test
grep PREVIEW_PORT_BASE $RIG/_repos/rogo-mvp-test/_rogo/deploy.yaml     # its committed preview block
printf 'services:\n  api-develop:\n  worker-develop:\n' > $ROGO/_develop/mounts.yml

cd $ROGO/_repos/rogo-mvp
scripts/setup-repo/setup-repo $RIG https://github.com/johann1120/rogo-mvp-test.git rogo-mvp-test \
  --envs local --govern local,develop --preview-base <that PREVIEW_PORT_BASE> --dry-run
# read it, then the same without --dry-run
```

It leaves the existing clone alone, registers the preview block in `ports.md`,
recreates local's api and worker so the bind takes, and checks the rig's row
(the seed already made it on local). Develop's rows and mounts read FAIL or
pending until step 13 — re-run it then. Before step 13 the two service names in
`_develop/mounts.yml` must carry a `volumes:` list each (the script's `_repos`
bind): a service named with nothing under it is not valid compose. Options and
every verify row: `scripts/setup-repo/README.md`.

### 13. Develop

`_develop/.env` is develop's whole env. The recipe checks it against the same
`.env.prod.example`, so start from it:

```sh
cp $ROGO/_repos/rogo-mvp-develop/.env.prod.example $ROGO/_develop/.env && chmod 600 $ROGO/_develop/.env
```

Fill the same keys as prod's (step 7), with develop's values — `NODE_ENV`,
`AUTH_BYPASS` and the database are set by `docker-compose.develop.yml` whatever
the file says — and add:

| Key | Value |
|---|---|
| `PUBLIC_HOST` | `https://<host>:6443` — the webhook URL `verify` expects is derived from it |
| `DEVELOP_ORIGIN` | `https://<host>:6443` too — the web's run-time `BROWSER_API_URL` |
| `DEV_GRAFANA_URL` | `https://<host>:13505` — local's Grafana, which holds develop's logs |
| `SHARED_COMPOSE_PROJECT` | `rogo-local` |
| `ROGO_CR_SEEDS` | `$SOURCE_ROOT/shyfox/rogo/_local/data/cr-test/seeds`, written out — local's seed library, shared |
| `DEPLOY_GUARDS` | `off` — develop's CRs are throwaway (never in prod) |
| `ROGO_DOCKER_GID` | `<docker-gid>` |
| `GITHUB_APP_*`, `GITHUB_WEBHOOK_SECRET` | the rig's App |
| `GRAFANA_ROGO_RO_PASSWORD` | local's value |
| `ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS` | `true` or `false` — required, so the choice is written down |

No `DEPLOY_DUMP_*`: develop's database lives in local's Postgres, not in
develop's project. Then, with local up:

```sh
rogo-admin instance list
rogo-admin deploy <registered-develop-instance> <sha>
```

Develop seeds itself and comes up `operational`. Re-run step 12's `setup-repo`
line (without `--dry-run`): every row reads `ok`.

### 14. Subscriptions (optional)

To run the Claude ⇄ GPT pairs: the switch, the logins and each environment's
`maxConcurrent` — `_docs/environments.md`, "Subscriptions — each environment
counts its own". One Claude account serves every environment, on every box, so
the limits add up.

### 15. The host check

Last, because it runs the **prod checkout's** copy and keeps its record in
`_prod/data/host-check/`. From the prod checkout,
`scripts/box-janitor/rogo-host-check --dry-run`, and read every line; then
install its launchd agent, `~/Library/LaunchAgents/ai.shyfox.rogo.host-check.plist`
— **`mkdir -p ~/Library/LaunchAgents` first**: a fresh Mac has no such folder,
and without it the plist is never written and `launchctl bootstrap` fails with
`5: Input/output error`. The plist, the commands, the notification permission
it needs and how to prove it fires: `scripts/box-janitor/README.md`, "Installing
it on the box". Where the box's env file sets `ROGO_STORAGE_ROOT` (step 7a, or
"The admin", step 1 on mac02), it also runs a `storage` check — `rogo-storage-check`'s
facts, with `--dry-run` still writing nothing.

### 16. The box stack — `rogo-box`

From the prod checkout: `docker compose -f docker-compose.box.yml up -d`. One per box, whatever
environments it runs — today the janitor (`_docs/environments.md`, "The janitor sidecar");
`docker logs rogo-box-janitor-1` shows its first pass. No deploy touches it: after a change to
`docker-compose.box.yml` or `docker/janitor/janitor.sh`, run it again with `--force-recreate`.

### 17. Verify the box

| Check | Passes when |
|---|---|
| `docker compose ls` | `rogo`, `rogo-local`, `rogo-develop` (and `rogo-e2e-1` if left up) |
| `rogo-deploy status shyfox/rogo` | `current:` is the SHA deployed, every service running and healthy |
| `rogo-deploy smoke shyfox/rogo`, `rogo-deploy browser-check shyfox/rogo` | green |
| prod's banner at `https://<host>:4443` | no blocking check (`operational`, or `degraded` with a reason you accept) |
| `docker exec -e NODE_OPTIONS= rogo-api-1 pnpm --filter @rogo/api exec tsx scripts/harness-smoke.ts --harness dsh` | reaches the box's model route |
| `curl -s http://127.0.0.1:14500/api/system-status`; `https://<host>:5443` | local `operational`; the page loads |
| `rogo-deploy status shyfox/rogo develop`; `curl -s http://127.0.0.1:34500/api/system-status` | develop healthy and `operational` |
| `/manual-test-ready` (the skill) | the rig's checklist green: funnel, webhook verdict, Rogo → GitHub fetch |
| `pnpm e2e:smoke` | green (step 11) |
| `docker buildx inspect \| grep 'Max Used Space'` | one line per rule |
| `tail -n 5 $ROGO/_prod/data/host-check/host-check.log` | the install run's lines, `ok` for `disk`, `vm-log`, `cache-cap` — and `storage` where the env file sets the root |
| `scripts/storage/rogo-storage-check` (step 7a; on mac02, "The admin", step 1) | every line passes: on mac02 the root local and marked; elsewhere the share mounted at `/Volumes/rogo` over `thunderbolt (10.77.0.2)`, its marker present, the probe written and removed; `launchctl list | grep storage-mount` shows the agent loaded |
| `pnpm logs grep cr.reaper` | a `cr.reaper.pass` from each stack's worker |
| `_docs/repo-management.md` §7.6 for `shyfox/rogo` and `shyfox/rogo-mvp-test` | every row |
| one real change request | on prod, against `rogo-mvp`, ends at its pushed branch; on develop, `pnpm cr:test` ends in a PR on `rogo-mvp-test` |

### The admin — once, not per box

One admin builds and deploys Rogo for every box. These steps run once, on the box it runs on
(mac01; the drive and the registry on mac02), plus its key on each box it reaches; the drive it holds is reached from every other box
by First bring-up, step 7a. They are what the admin needs from the boxes; its
own install — its `.env` keys, starting it, updating it — is its README,
`$SOURCE_ROOT/shyfox/rogo/_repos/rogo-admin/README.md`.

1. **The storage root — the drive, its share, its cable.** The drive is Storage01, the external
   SSD on mac02 (`_docs/repo-management.md` R17). With it plugged in:

   ```sh
   R=/Volumes/Storage01                                       # ROGO_STORAGE_ROOT
   mkdir -p $R/rogo-admin/registry $R/rogo
   touch $R/.rogo-storage-root $R/rogo/.rogo-storage-root     # the markers, ON the drive
   ```

   Set `ROGO_STORAGE_ROOT=/Volumes/Storage01` in the admin's `.env` (its README: the registry's
   data is `<root>/rogo-admin/registry`, and only `registry` and `backups` bind the root) and in
   this box's `_prod/.env`, where the host check reads it. Then:

   - **OrbStack's grant** — System Settings → Privacy & Security → Files and Folders → OrbStack,
     removable volumes. Without it the registry's bind hangs.
   - **The account** (operator) — a standard account `rogo-storage` (System Settings → Users &
     Groups), its password the operator's, kept in their password manager. macOS keeps no SMB
     hash for a new account, and without one every SMB login but Finder's Kerberos fails with
     `Authentication error` — so turn it on, then set the password once more so the hash is made:

     ```sh
     sudo pwpolicy -u rogo-storage -sethashtypes SMB-NT on
     sudo sysadminctl -resetPasswordFor rogo-storage -newPassword - -adminUser "$(id -un)" -adminPassword -
     smbutil view //rogo-storage@localhost     # asks for the password; lists `rogo`
     ```

     Optionally hidden from the login window: `sudo dscl . create /Users/rogo-storage IsHidden 1`
     (Users & Groups then no longer lists it).
   - **The share** (operator) — System Settings → General → Sharing → File Sharing on; under its
     options, add `$R/rogo` as the one shared folder, `rogo-storage` Read & Write, Everyone No
     Access, guest access off. Nothing else on the volume is shared: it ignores ownership, so a
     shared volume would let every client read and delete the registry.
   - **The cable** (operator) — a Thunderbolt cable from mac02 to each Mac Studio that mounts the
     share, and mac02's Thunderbolt Bridge address: `networksetup -setmanual "Thunderbolt Bridge"
     10.77.0.2 255.255.255.0`. The clients take `10.77.0.3` (mac03) and `10.77.0.1` (mac01) at
     their step 7a. The share is reached over the cable only.

   mac02 installs no mount agent: the root is its own volume. From the prod checkout,
   `scripts/storage/rogo-storage-check` names it local and marked.
2. **The admin's ssh key**, on the admin's box:

   ```sh
   ssh-keygen -t ed25519 -N '' -C rogo-admin -f ~/.ssh/rogo-admin
   ```

   Append `~/.ssh/rogo-admin.pub` to `~/.ssh/authorized_keys` on the build box, mac02, mac03 and mac04,
   each with Remote Login on (System Settings → General → Sharing). Then write
   `~/.ssh/rogo-admin.known_hosts` with `ssh-keyscan`, by the names the admin's `.env` uses for
   those boxes, and check each key.

   That ssh is also how a box gets its images, set per machine in the admin's inventory
   (`rogo-admin machine add <name> <host> --images pull|push`, `machine set <name> --images …`;
   `machine list` shows it). **`pull`**, the default (mac03): the admin's agent on the box runs `docker pull` by
   digest, so the box reaches mac02's registry (:14711) over the tailnet. **`push`**, a box that
   may open no connection to mac02 (mac04): the admin streams both images from its registry over
   this ssh into the box's `docker load`, tags them, and hands their IDs to the deploy ("Images
   from the admin"). The box then needs nothing from mac01 or mac02 but the admin's inbound ssh. A failed pull or
   push is the same: one warning, and the box checks and builds.
3. **Ingress**, on the admin's box:

   ```sh
   tailscale serve  --bg --https=14710 http://127.0.0.1:14710     # the admin, tailnet only
   tailscale serve  --bg --https=14711 http://127.0.0.1:14711     # the registry, tailnet only
   tailscale funnel --bg --https=8443 --set-path /hooks/github http://127.0.0.1:14710/hooks/github
   ```

   The registry is never funneled. `tailscale serve` gives it a real certificate, which is why no
   box needs an `insecure-registries` entry in OrbStack's `docker.json`. Write both ports into
   `ports.md` (step 5).
4. **The repo webhook** (operator). On rogo-mvp's GitHub settings, a webhook: payload URL
   `https://mac01.tail1bf17.ts.net:8443/hooks/github`, content type `application/json`, push
   events only, secret `BUILD_HOOK_SECRET` — `openssl rand -hex 32`, the same value in the
   admin's `.env`. The admin answers GitHub's ping.
5. **The build box** — the box `BUILD_BOX` names. It needs First bring-up's steps 2 and 4
   (Node 24, pnpm 11.3.0 as `packageManager` pins it, OrbStack under the build-cache cap), the
   admin's key (step 2 above), and a rogo-mvp clone in the fixed build folder that fetches from
   GitHub without a prompt:

   ```sh
   B=$HOME/_source/shyfox/rogo/_prod/services/rogo-admin/builds
   mkdir -p $B && git clone https://github.com/johann1120/rogo-mvp.git $B/rogo-mvp
   git -C $B/rogo-mvp ls-remote origin refs/heads/develop     # the sweep's own call
   ```

6. **The admin itself**, by its README, then its command on PATH:

   ```sh
   cat > ~/bin/rogo-admin <<EOF
   #!/bin/sh
   exec $SOURCE_ROOT/shyfox/rogo/_repos/rogo-admin-prod/bin/rogo-admin "\$@"
   EOF
   chmod +x ~/bin/rogo-admin
   rogo-admin status
   ```


| Check | Passes when |
|---|---|
| `rogo-admin status` | both environments name their box and their known good SHA; no `box check:` line |
| `scripts/storage/rogo-storage-check`, on mac02 | the root local, both markers present, writable |
| `rogo-storage-check` on another box (First bring-up, step 7a) | the share mounted at `/Volumes/rogo` over `thunderbolt (10.77.0.2)` |
| `rogo-admin build <develop sha>`, then `rogo-admin builds` | `passed`, on the build box |
| GitHub's webhook page | the ping delivered; the next push to `develop` is a `hook` build |
| `rogo-admin deploy prod --dry-run` | names mac03 and changes nothing |

### A second box

The procedure for a second prod box — a named instance, publicly exposed and closed to the rest
of the tailnet, images pushed by the admin — is `_docs/new-prod-box.md`, in order, one command at
a time. This section is why.

Everything in "Outside `SOURCE_ROOT`" above is **per box**: a second box gets its
own Homebrew tools, OrbStack and build-cache cap, Tailscale mappings, `~/bin`
wrappers, `~/.ssh`, `ports.md` and host check, and — to reach the storage
root — its cable and Thunderbolt address, the one Finder connect that saves
the password, and the mount agent (step 7a). The janitor sidecar is **per Docker
daemon** — one per box — in that box's `rogo-box` project (`docker-compose.box.yml`). The
`_<env>/` folders, their `.env` and `mounts.yml`, the deploy checkouts and the
databases are **per environment**, and each box has its own.

The docs and the code assume **one box** in these places. Each is a decision for
the second box, not something the repo answers:

- **Which environments it runs.** Prod, develop and local each govern their
  repos from their own database. Two boxes that both run, say, a develop
  governing `rogo-mvp-test`, or two prods governing `rogo-mvp`, are two Rogos with
  independent CR numbers pushing `feature/cr-<n>-<slug>` branches to the same
  origin. For two prods the repo answers it: a second prod instance's env file
  sets `ROGO_SEED_ROGO_REPOSITORIES=false` (commented in `.env.prod.example`;
  `apps/api/prisma/seed-repositories.ts`), so its seed registers neither
  `rogo-mvp` nor `rogo-admin` and the subscription assignments go on every
  repository present — the one `setup-repo` registers there at its next api
  start. Unset or `true` is the prod that governs Rogo (`_docs/environments.md`,
  "The four environments").
- **GitHub Apps.** An App has one webhook URL, naming one host. A second box's
  prod or develop needs its own App — or shares one and lives on the 5-minute
  reconcile timer (`_docs/repo-management.md` §7.2.5).
- **Auth0.** Each prod origin needs its callback and logout URLs added to the
  application.
- **The host check assumes a prod checkout.** Its plist template runs
  `_repos/rogo-mvp-prod/…` and writes `_prod/data/host-check/`, and `rogo-box` is
  started from that checkout too — a box needs it even when prod runs elsewhere.
  The storage mount agent does not: its plist names whichever checkout and environment the box
  has (`@CHECKOUT@`, `@ENV@`).
- **The storage root is one drive, on mac02.** Every other box reaches it over its cable or the
  tailnet; a box that reaches neither cannot mount it, and only `rogo-storage-check` and the host
  check's `storage` line say so — no stack depends on it (`_docs/repo-management.md` R17).
  Moving the drive is `ROGO_STORAGE_ROOT` and the two server keys in each box's env file, and
  "The admin", step 1, made again on its new box.
- **The admin names its boxes.** `BUILD_BOX`, `DEPLOY_BOX_DEVELOP` and `DEPLOY_BOX_PROD` in its
  `.env` say where builds run and where each environment is deployed, beside each
  environment's `_<env>/box`; `rogo-admin status` says when the two disagree. A box it reaches
  needs its key ("The admin", step 2). There is one admin, not one per box.
- **How it gets its images.** A box on the tailnet pulls from mac02's registry (`pull`, the
  default). A box that may not reach out — mac04, exposed by Funnel and closed off by the
  tailnet ACL — is a `push` machine in the admin's inventory: the images arrive over the
  admin's own ssh into `docker load`, proven by image ID ("Images from the admin"), and the
  box opens no connection to mac01 or mac02. `rogo-admin deploy <instance> --dry-run` names which.
- **Model routes** in `.env.example` and `.env.prod.example` name machines on
  today's tailnet; a box elsewhere needs its own routes.
- **Preview hosts and VS Code links** (`ROGO_PREVIEW_URL_HOST`, `ROGO_SSH_HOST`)
  name the box a stack runs on — per box by design, but every person's
  `~/.ssh/config` needs an entry for each.
- **Subscriptions** count per environment; one Claude account across every
  environment on every box adds the limits up.
- **`--box <name>`** (`rogo-deploy … --box <name>`) is `ssh <name> rogo-deploy …`;
  whatever makes `ssh <name>` work, and a PATH there with Node 24 and `~/bin`, is
  the operator's. The box an environment left keeps `_<env>/box` naming where it
  went, so the plain command follows it.

## Core site API on mac03

Core is its own product on the box: `~/_source/shyfox/rogo-core/` with `_prod/.env`
(mode 600), the box checkout `_repos/rogo-core` and the deploy checkout
`_repos/rogo-core-prod`. `~/bin/rogo-deploy` on mac03 and mac04 runs `scripts/deploy` from the box checkout
`_repos/rogo-core`. Use `rogo-admin deploy core-prod <sha>` for Core and
`rogo-admin deploy product-nexus <sha>` for Product on mac04.
The operator UI is tailnet only: `tailscale serve --bg --https=4444 http://127.0.0.1:19500`.
Core has no funnel; the reconciler reads GitHub on its interval. `ROGO_WEBHOOK=off` in
`_prod/.env` says so to verify, which then reports the webhook as off instead of checking it.

Issue the site certificates on the operator's machine with `scripts/site-pki.sh <dir> server
rogo-core-site.tail1bf17.ts.net` and `scripts/site-pki.sh <dir> client <site>`. The CA key
stays there. Copy `core/` to mac03 and `site-<site>/` to mac04. The client command prints
the fingerprint to register.

Set up a customer and its site from the editor with the `rogo-prod` MCP server (`rogo-mcp login
--env prod --client claude_code` once), never by SQL or curl: `org_list`, then `client_create`,
`customer_create` and `product_create` (each answers the one already named so); `site_register`
with the client fingerprint; `site_person_invite` per person, which also adds the email to the
site's Access policy; `site_list` and `site_people` to read back; `site_person_remove` and
`site_person_email`. All are `rogo.admin`, editor-only, and the editor asks before each write.

Use ROGO_GRANTS=stored, the initial operator subject, and a distinct service identity
per customer. Register its certificate fingerprint, Access team and audience, site
name and exact HTTPS link. Put the server's certificate, key and trusted client CA
in the mounted data directory. Set SITE_TLS_CERT_FILE, SITE_TLS_KEY_FILE and
SITE_TLS_CA_FILE to the paths inside the API container. Keep keys private.
Enable the site compose profile with COMPOSE_PROFILES=site and set CORE_SITE_TS_AUTHKEY
to a key tagged for rogo-core-site. The sidecar forwards TCP 4503 to api:4503.
No host port is published for the listener. Pin the certificate SAN to the private
name used by Product. Allow only tag:rogo-product to tag:rogo-core-site on TCP 4503.
Test denied reverse traffic, other ports, an unrelated device, an expired person
assertion and a different customer's client certificate before enabling traffic.
Run the mac04 connector and Access checks in Product's hosting runbook.

GITHUB_RELEASE_TARGETS is empty by default. Entries use owner/repository@environment
separated by commas. Only enable a target after a signed deployment_status event
confirms the exact environment uniquely denotes a customer release. Publish-only
jobs must not share that environment. Confirm the repository resolves in Core,
the commit is present, and repeat delivery leaves one mark. NCR's Production label
is shared by publishing jobs, so leave it unset until a distinct signal is verified.
