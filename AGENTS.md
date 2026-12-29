# Rogo Core — project instructions for coding agents (Claude Code, Codex)

> **COPYRIGHT — IMPORTANT: All rights in this project (Rogo / RogoRails, code, brand, site content) belong to Shyfox AI LLC.** Any copyright notice anywhere (site footers, license headers, docs) must read "Shyfox AI LLC" — never another entity.

## Customer requests

Read [_rogo/architecture/product.md](_rogo/architecture/product.md) for site
authorization, grouped requests and conversation actions. Use the isolated
`apps/api/scripts/site-local.ts` listener for Product contracts. Keep the site
client in sync with `packages/site-api/src`. For a migration rehearsal use
[_docs/move-from-mvp.md](_docs/move-from-mvp.md) and separate disposable databases.

## Core checkout

This checkout is `shyfox/rogo/_repos/rogo-core`, part of the Rogo product. Use the Core addresses at the
top of [environments.md](_docs/environments.md). The operational instructions
below describe the starting MVP snapshot. They grant no access to MVP instances,
the manual rig, or other checkouts apart from Rogo Product (below). Use the local test doubles and Core's isolated
test project. Never reuse MVP environment files, host mounts or operator tools.

## Rogo Product checkout

Rogo Product, the customer site that calls Core's site API, is the sibling checkout
`../rogo-product`. Before reading, planning or changing anything there, read its
[AGENTS.md](../rogo-product/AGENTS.md); its rules govern its files, this file
governs Core's. A change to `packages/site-api/src` reaches Product only through
its copy in `src/shared/core-api`, refreshed there with
`ROGO_CORE_CHECKOUT=../rogo-core pnpm core-api:copy`. Each checkout runs its own gate.

## Nexus checkouts — on mac02

The Nexus customer repos (`nexus-pipeline`, `nexus-visuals`, `nexus-branch-kiosk`,
`nexus-bank-onboarding` and the rest) are worked on at `mac02:~/_source/ncr/nexus/_repos/`. Read
Nexus code there and create Nexus files there — plans go in that repo's `_plans/` — over
`ssh mac02` when the session runs on another box. The copies under `~/_source/ncr/nexus/_repos/`
on mac01 are older and have no `nexus-visuals`; never read or write those for Nexus work. Check
`hostname -s` before assuming which box a session is on.

## Where to read what — go to the file, don't guess

Answer these from the file, not from inspecting the box or the code.

- For **which stack / which database / which port / which clone** — and why a
  `docker compose ps` here can print nothing while the box is busy — read
  `_docs/environments.md`. There are four environments — **local** (the
  editing clone's own stack, compose project `rogo-local`), **develop**
  (`rogo-develop`, three containers riding on local's infrastructure),
  **prod** (`rogo`) and **e2e** (`rogo-core-e2e-1`, one isolated test stack) — and two clones; they are not
  interchangeable.
- For **where to test a change** — and why the answer is never "deploy it and
  look" — read `_docs/environments.md` → **"Verify in dev. Prod is not a test
  environment"**. Read it BEFORE you plan any verification, and again before you
  ask anyone to deploy. It names the switches that make a bug that looks
  prod-only reproduce in dev; a plan file telling you to verify in prod does not
  override it.
- For **seeing on mac02 what a production instance shows** — its database and governed repos in a
  throwaway, inert stack running the working tree (`pnpm copy:from prod|prod-mac04`, `copy:down`) —
  read `_docs/environments.md` → **"A copy of prod"**; to load an instance's data into **local**
  itself (`:5443`, replaces local's data, with the way back) → its subsection **"A production
  instance's data in local"**.
- For **deploying, rolling back, prod logs, prod env keys** — read
  `_docs/deploy.md`. Reading prod (what's deployed, prod logs, is it up) is the
  `/deploy-status` skill; deploying and rolling back is `/deploy`, which the operator runs.
- For **bringing up a new box**, and for **what Rogo relies on outside `SOURCE_ROOT`**
  (`~/bin` wrappers, OrbStack's `docker.json`, the host check's launchd plist, `~/.ssh`)
  — read `_docs/deploy.md` → "First bring-up" and "Box state vs repo state". That
  table is the one list; nothing else of Rogo's lives outside `SOURCE_ROOT`.
- For **post-deploy tests and a build's post-deploy status** (the design bench run after every
  develop deploy, `/api/dev/bench/runs` and the `bench_*` tools, the `tests` suite — the
  real-process specs and the sim on the build box — a newer deploy superseding them,
  `requiresPostDeploy` gating promotion to `prod-mac04` / `prod`) — read `_docs/deploy.md` →
  **"Post-deploy tests"**.
- For **adding another prod box** (a named instance such as `prod-mac04`: publicly exposed,
  no connection into the tailnet, images pushed to it by the admin — `rogo-admin machine
  add|set … --images push`) — read `_docs/new-prod-box.md`. It is the order and the commands.
- For **how a repo is laid out on a box and configured per environment** — `SOURCE_ROOT`
  vs `DATA_DIR`, the product folder, `_<env>/`, `mounts.yml`, what each env file must and
  must not carry, the pre-deploy checklist — read `_docs/repo-management.md`. It is a
  specification: MUST/NEVER are requirements.
- For **the architecture base set** — every governed repo's minimum: an explanation for people in
  `_docs/architecture/` and the rules agents are held to in `_rogo/` (`BASE_SLOTS`,
  `skills/rogo-documents/schema.md` → "The base set"). **Before designing, planning or reviewing a
  change, read `structure` and `design-principles` in both folders; for a change touching
  storage, logging or security, the matching `crosscutting` pair.**

  | Topic | Explanation (`_docs/architecture/`) | Rules (`_rogo/`) |
  |---|---|---|
  | overview — what Rogo is, its systems, containers, environments | `overview.md` | — |
  | structure — domains, the onion, ports, the code map | `structure.md` | `arch.structure` (`architecture/structure.md`) |
  | quality goals | `quality-goals.md` | `arch.quality-goals` (`architecture/quality-goals.md`) |
  | design principles — SOLID, one owner per policy | `principles.md` | `std.solid-in-run-services` (`standards/solid-in-run-services.md`) |
  | crosscutting: data and storage | `crosscutting.md`, `_docs/storage-layer.md` | `arch.storage-layer` |
  | crosscutting: errors and logging | `crosscutting.md`, `_docs/observability-framework.md` | `std.telemetry-conventions`, `rule.log-through-getlogger` |
  | crosscutting: security | `crosscutting.md` | `rule.systems-default-deny`, `rule.session-tool-host-per-session-token` |
  | constraints — stack, providers, where the gate runs, copyright | — | `arch.constraints` (`architecture/constraints.md`) |
  | code harnesses | `_docs/code-harness-architecture.md` | `arch.code-harness` (`architecture/code-harness-architecture.md`) |
  | web styling | — | `std.web-styling` (`standards/web-styling.md`) |
  | decisions | — | `_rogo/decisions/` (written only by Rogo) |
  | glossary — the shared words | `glossary.md` | — |
- For **how the system is built** beyond the base set — read `_docs/mvp_architecture.md`, then the
  relevant `_docs/mvp_design_*.md`.
- For **the doer/reviewer contract every level's record follows** (`DoerDelivery` /
  `ReviewerVerdict`, one top-level key per part, the one writer and the one reader, legacy layouts
  read only in `delivery-legacy.ts`; the common services neither side copies; each pair's parts;
  how a level reads its upstream by accepted id), and for **how a gate reviews** (the detailed
  design's and the developer's reviewer fixes the work itself and a fresh session reviews the fix; the
  other gates send it back) — read `_docs/mvp_design_workflow_engine.md` §6.6.
  A level record's parts are read through the reader (`rogo/level-record-parts-through-reader`).
- For **where a small helper or the citation reader lives** — cutting text, lines,
  repo paths, markdown headings, digests, timeouts; what a locator like
  `plan.yaml#P1.S5` names and whether it is there — and the lint rule that refuses
  a local copy, read `_docs/mvp_architecture.md` → **"Shared helpers and the
  citation reader"**; `rogo/use-shared-primitives` refuses a local copy.
- For **where a fact is stored and which port writes it**, read `_docs/storage-layer.md`.
- For **where a CR fact lives and how to write one** (the CR store: `ICrStore`, its `CrView`
  document, its `CrChange`s and their rules, the generation / receipt / version fence, the outbox
  exports, the `rogo/cr-facts-through-the-store` fence) — read `_docs/storage-layer.md` → "Facts,
  projections and stores kept separate" and "Adding storage"; how the workflow keeps only ids —
  `_docs/mvp_architecture.md` → "The CR store". Its rules are `arch.storage-layer`.
- For **what a change request puts in a customer's git** — code commits only (one per phase on the
  CR branch), exactly one squash commit on the target when it lands, the branch deleted after; the
  CR folder (`_rogo/change-requests/`) and every step record live in Rogo's store, git-ignored and
  never committed — read `_docs/mvp_design_git_operations.md` → "CR Document Directory", "Merge
  Flow" and "Commit Strategy".
- For **how a target repo governs Rogo** (its code map and its documents under
  `_rogo/`) — read `_docs/features/code-map.md` and
  `_docs/features/document-driven-governance.md`.
- For **known facts** (a claim a document refuted, accepted by a person on the CR page, delivered
  by functional area to later change requests, written into `_rogo/facts/<area>.md` by the next
  one, retired once its source stops saying it) — read `_docs/features/known-facts.md`.
- For **the change request agent interface** (the `rogo-cr` MCP tools, the policy,
  approvals, `recover_cr`, the `cr.signal.*` signals and the operations System's hook) —
  read `_docs/features/agent-interface.md`.
- For **Product and Delivery** (subject content, revisions, capture, feature links, work-item
  creation retries, activity and Ask tools) — read `_rogo/architecture/product.md`. Products and
  projects remain organization's; Product reads them through `OrgDirectory` and writes projects
  only through `OrgWrites`, never frozen org CRUD.
- For **ticket triage** (a customer's Monday Tickets and Development boards: the pass, the
  columns Rogo writes, connecting a board pair, `triageFrom`, the proposal a person accepts and the
  Development status mirror) — read `_docs/features/ticket-triage.md`; its rules are
  `_rogo/architecture/product.md` → "Ticket boards".
- For **the base conversation every chat is built on** (purposes, the one inbound path, hold and
  flush, re-open, the live state) — read `_rogo/architecture/conversations.md`.
- For **what a code harness is** (Claude Code, dsh, the next one) — its five parts,
  the ACP boundary, `harness-runtimes/`, provider routes and what adding one costs —
  read `_docs/code-harness-architecture.md`.
- For **whether a stack can process work at all** — and why a healthy-looking
  stack fails at the first change request — read `_docs/environments.md` →
  **"Can this stack process work? — the system status"**. `/livez` answers
  liveness; `GET /api/system-status` answers readiness, the shell's banner shows
  it on every page, and only `assignments.global` is blocking.
- For **the box's disk** — what grows and what removes it (the leftover reaper,
  the deploy's dump prune, the build-cache cap, the host check), why nothing is
  ever removed by its name, and the way back when the VM goes read-only — read
  `_docs/environments.md` → **"Disk on the box"**.
- For **logs, traces, metrics, the run record and its audit** (Alloy, Loki, Tempo,
  Prometheus, Grafana, the run record and run audit tables of `run_insights`) — read `_docs/observability-framework.md`.
- For **what is being built and what is done** — read `_plans/` (completed ones
  are in `_plans/_archive/`). Check there before starting feature work.
- For **what a repo, org tree, agent or activity is seeded as** — read
  `apps/api/prisma/seed.ts`. It is the only recreatable source; a hand-made row
  in one database is not.

## Verifying work — `check:quick` between phases, `pnpm check` at the end of a plan

```
pnpm check:quick # = typecheck, lint and the unit suites only (scripts/check.sh --quick) — ~75 s; the gate between phases
pnpm check       # = every stage side by side, then e2e:smoke (scripts/check.sh) — the gate at the end of a plan: everything a CR runs on this repo; unchanged stages skip; ~7 min cold
pnpm e2e:smoke   # = the 8 kept e2e files (3 api, 5 web) on the one e2e stack, rogo-core-e2e-1 — pnpm check's last stage; alone, to re-run it
pnpm check:all   # = check (coverage, cold, nothing skipped), then test:real and test:sim — only when the operator asks
```

**Where each kind of test lives** — everything but the real-process specs and the sim suite runs in
`pnpm check`: on fakes, and e2e on the e2e stack. The real-process specs and the sim run in
`check:all`, and after every develop deploy as the post-deploy `tests` suite on the build box
(`_docs/deploy.md` → "Post-deploy tests"):

| Kind | Where | Runs on |
|---|---|---|
| api unit | `apps/api/test/unit/**`, and `*.spec.ts` beside the code in `apps/api/src` | fakes |
| api integration | `apps/api/test/integration/**` (`_setup.ts`) | the real Express app, every port faked |
| api sim | `apps/api/test/sim/**/*.sim.spec.ts` (`test:api:sim`) — in `check:all` and after the develop deploy, not in `pnpm check` | the real workflow under `@temporalio/testing`'s local server (a binary, not a container), mock activities |
| box scripts | `scripts/test-deploy.sh`: the fast, portable suites in `pnpm check` (test:deploy); the slow or box-only ones (deploy, release, setup-repo, janitor, prod copy; storage: macOS; gate inventory: python3) with `--post-deploy` — after the develop deploy, not in `pnpm check` | stubs on PATH, temp dirs |
| api real process | the files in `apps/api/test/_helpers/real-process-specs.ts` (`test:real`), each with the reason the real thing is its subject; a file split for it keeps its real cases in a sibling `<name>.process.spec.ts` — in `check:all` and after the develop deploy, not in `pnpm check` | real git on temp repositories, the verification runner, spawned harnesses and repo scripts |
| port contracts | `apps/api/test/port-contracts/**` | each fake against its port's shared contract |
| web component (jsdom) | `*.spec.tsx` beside the page or panel it tests | the api stubbed (`apps/web/test/test-kit/stub-api.ts`) |
| web browser mode | `*.browser.spec.tsx` beside the component — layout: heights, overflow, scrolling | a real headless Chromium (vitest browser mode, the `browser` project of `apps/web/vitest.config.ts`, helpers in `apps/web/test/browser/`), the api stubbed |
| e2e | api: `workflow-end-to-end`, `lifecycle`, `change-requests/change-requests` under `apps/api/test/e2e/`; web: `home/landing`, `work-tracking/work-items/work-items`, `work-tracking/work-items/intake`, `change-requests/change-requests/create`, `change-requests/change-requests/waiting-for-human` under `apps/web/test/e2e/` (`.spec.ts`) | the e2e stack `rogo-core-e2e-1` |

**The gate is fake-only, and enforced:** `apps/api/test/_helpers/no-child-process.ts`, a setup
file of the `default` and `isolated` projects, fails any gate spec that starts a child process —
through `child_process` or an adapter built from `src` alike. A spec whose subject is the real
process goes in `real-process-specs.ts`; anything else uses its port's fake.
`ROGO_SPAWN_TRACE=<file>` lets every call through and lists what each spec starts.

The e2e set is a smoke set and does not grow per change: a UI change proves itself with a
component test (decision `dm-4-ui-changes-proved-by-component-test`). The web unit suite
(`pnpm --filter @rogo/web test`, the `test:web` stage) includes the browser project, which needs
Playwright's headless Chromium (`chromium_headless_shell`); `pnpm check` installs it when it is
missing (`scripts/check.sh`), a standalone `pnpm --filter @rogo/web test` does not.

**`pnpm check` passes wherever it runs** — a Mac, and the Linux worker a change request's developer
runs in (node-slim: no python3, GNU coreutils, no Docker). A suite that needs more than that (macOS,
python3, the box) or is slow goes to a higher gate — the post-deploy box set (`scripts/test-deploy.sh
--post-deploy`) — never left in `pnpm check` to fail there. The one exception is e2e:smoke, which
needs Docker: it is a stage marked `docker`, left out — and said so — where `docker info` does not
answer (the CR worker, whose `local_verification` runs it) or `ROGO_GATE_NO_E2E=1` (the deploy
recipe).

**How `pnpm check` runs** (`scripts/check.sh`, stages in `scripts/gate-stages.json`): the two
packages are built once, then typecheck, lint, knip, depcruise, schema:refs, harnesses:verify, the four unit
suites, the repo's own eslint rules' tests (test:eslint-rules), replay, test:deploy and build run
side by side, each into `.check-all/check/<stage>.log`, and e2e:smoke after all of them (the e2e
stack's image build beside them starves eslint).
It never stops on the first red: the summary names every red stage with its first error, and
`.check-all/check/summary.json` keeps result, seconds and skipped per stage.
- **Skip:** a stage that already passed on the same inputs (the working tree's content, Node,
  OS — `scripts/gate-inputs.sh`) is skipped and says `skipped: passed at …`. A local `pnpm check`
  only: `check:all`, the build box and the deploy recipe run every stage. `pnpm check -- --no-skip`
  (or `ROGO_GATE_NO_SKIP=1`) runs them all here too.
- **Lint cache:** eslint keeps `.eslintcache` (seconds on an unchanged tree). Type-aware rules can
  go stale in it, so `check:all`, the build box and the deploy recipe lint cold
  (`ROGO_LINT_NO_CACHE=1`).

**Which gate when** — the split is fixed (`quick: true` in `scripts/gate-stages.json` marks the
`check:quick` stages):

| When | Gate | What it adds |
|---|---|---|
| While working, after a change | the spec files you touched (`pnpm --filter @rogo/api exec vitest run <file>`) | seconds |
| Between phases | `pnpm check:quick` | typecheck, lint, test:api, test:web, test:api-schemas, test:audit-events, test:eslint-rules |
| End of the plan, and before handing work over | `pnpm check` | + knip, depcruise, harnesses:verify, test:replay, test:deploy, build, e2e:smoke |
| Only when the operator asks | `pnpm check:all` | + coverage, cold lint, test:real, test:sim |

`pnpm check` is the gate that finds an issue before new work goes to a change request: it is what
a CR runs on this repo at its merge gate — `local_verification` there runs this same `pnpm check`
(Rogo runs a repository's own `check` script) and browser-smoke (e2e:smoke); a phase's checks and
the developer's completion check run `pnpm check:quick`. Never run it, or anything bigger than
`check:quick`, before the end of the plan. Report which gate ran.

**Run `pnpm check:all` ONLY when the operator asks for it.** It adds the real-process specs and the
sim suite, which the develop deploy runs after it (`scripts/post-deploy-tests.sh`).

**Never re-run a gate to chase a flake.** If one integration test fails, re-run
**that spec file alone** (sub-second) to confirm before anything else. A second
full-gate run needs a real reason, not hope. (Every test server is bound to
`127.0.0.1` synchronously before supertest sees it —
`apps/api/test/_helpers/loopback.ts`, which throws if it ever cannot. A reply
without `x-correlation-id` came from another local listener on 127.0.0.1 (agy,
VS Code, Tailscale), not from our server.)

Report what actually ran, with real counts, and say which gate you used. Never
claim e2e passed when only `pnpm check` ran.

**Long gates never get waited on.** `cr:test` runs in the background with
`scripts/cr-watch.sh` on its log under a Monitor (the `cr-*` skills say how); `check:all`
and `e2e:smoke` run in the background with their output in a log file, polled every 60 s; the
first failed spec stops the run (`pkill -f "vitest run --project e2e"`, or `pkill -f "playwright test"`
for the web half) and gets diagnosed from the stack's container logs (`docker logs rogo-core-e2e-1-api-1`,
`rogo-core-e2e-1-worker-1` — the e2e stack runs no Loki, so `pnpm logs` does not reach it) right then. A
CR that has not moved in 45 s is already the answer — never sit through a 240 s timeout.
`pnpm e2e:smoke` (the 8 kept files) is `pnpm check`'s last stage.

**Inside a change request it is not a developer step.** There `e2e:smoke` is the repository's
required verification script (`browser-smoke`, `scripts/verification-smoke.sh`), run by
`local_verification` on a managed lease; the developer's sandbox has no Docker. A step's
`doneMeans` never names it or `check:all`: a spec the developer writes but cannot run goes in the
step's `verifiedBy.specs` or the submit's `deferredSpecs`, and the required script runs it.

### Prerequisites
- **Docker must be running** for `pnpm check`'s e2e:smoke stage, `e2e:smoke` and `check:all`. They (via `scripts/e2e-stack.sh`) spin up their OWN isolated e2e stack — one stack, compose project `rogo-core-e2e-1`, built from the working tree, on ports 19400/19401/19403/19404/19405 (see `docker-compose.e2e.yml`) with its own data volume — seed it, then run the 8 kept files on it. It runs six services — api, worker, web, postgres, redis, temporal (plus the one-shots `temporal-schema-setup` and `temporal-bootstrap`) — and no loki, alloy, tempo, prometheus, grafana or temporal-ui (their `e2e-off` profile is never enabled; `OTEL_ENABLED=false`, no `LOKI_URL`). `--shards 1` is accepted and changes nothing; any other count is refused. You do NOT need the dev stack up for it, and it NEVER touches local, develop, prod or the manual `rogo-mvp-test` rig — that isolation is the whole point. One e2e run at a time on a box: two sessions on the one stack break each other.
- A change request's spec manifest (`ROGO_E2E_SPECS_FILE`) runs beside the kept set: api and web e2e specs on the stack; `apps/api/test/integration/**` (with the `real` project too, `test:specs`), `apps/api/test/sim/**` and web unit specs without it (`scripts/e2e-stack.sh specs` prints the selection).
- The e2e stack persists between runs (faster). `pnpm e2e:stack:down` tears it down (`-v`, drops its volumes) to reclaim resources — and any other `rogo-e2e-<n>` or legacy `rogo-e2e` an older sharded run left.
- For a fast inner-loop gate without Docker, use `pnpm check:quick`, or the individual `pnpm typecheck` / `pnpm lint` / `pnpm test`.

## The rig repo — you may commit and push there

`rogo-mvp-test` is the rig's target, not a deliverable. Its `_rogo/` config only takes effect
once it is on `origin/main`, because Rogo reads it from the remote, so a fix left in the
working tree is not a fix. You are allowed to commit and push there without asking — the
checkout is `~/_source/shyfox/rogo-mvp-test/_repos/rogo-mvp-test`, the branch is `main`, and
`develop` does not exist. This is the ONE exception to the global rule that commits are the
operator's; it does not extend to this repo, whose history stays theirs.

## Test targets — two repos, never conflate

Two testing modes, two target repos. Default to `sample-repo`; touch `rogo-mvp-test` **only** when explicitly doing manual testing.

- **Automated → `sample-repo`** — local `file://$DATA_DIR/fixtures/sample-repo.git` bare fixture. It lives in the **e2e stack only**: `e2e:stack:seed` builds it (`apps/api/scripts/make-fixture-repo.sh`) and `seed.ts` registers it because `docker-compose.e2e.yml` sets `ROGO_SEED_SAMPLE_REPO=true` — not because the fixture exists (a stack started by hand outside `scripts/e2e-stack.sh` would share local's data dir and leave the fixture there; the script's stack keeps it in its own volume). Local and develop never have it; a dev tool that needs it on local (`pnpm test:live`, `pnpm assess:*`) registers it itself and takes it away again (`apps/api/scripts/sample-repo.ts`). E2e also spins throwaway repos via `setupDemoRepo()`. No GitHub, no auth, deterministic. `pnpm test` / `pnpm check` run on fakes.
- **Manual (operator, by hand) → `rogo-mvp-test`** — real GitHub repo `github.com/johann1120/rogo-mvp-test`. Real GitHub App + webhook + Tailscale Funnel + real agents. Registered under the `shyfox/rogo-mvp-test` org tree (clonePath `shyfox/rogo-mvp-test/_repos/rogo-mvp-test`). The ONLY repository local and develop govern; seeded everywhere but production.
- **`rogo-mvp` is governed by production alone** — Rogo changes Rogo only there. On local and develop the operator changes it by hand; neither has the row (`seed.ts` seeds it in production only).

Never point automated tests at `rogo-mvp-test`, never assume `sample-repo` exercises GitHub.

## Full pipeline test — `pnpm cr:test` (real brains) / `pnpm cr:drive` (machinery only)

To prove the pipeline end-to-end against real GitHub (a real model at every stage → real PR on `rogo-mvp-test`), use the harnesses — never hand-roll curl loops:

```
pnpm cr:test                          # scenario-driven FULL test: real Track B Claude sessions
                                      # for interactive steps, predefined asserts, PASS/FAIL
pnpm cr:test -- --scenario <repo>/<name>  # apps/api/scripts/scenarios/<repo>/<name>.json ; `-- --list` to enumerate
                                      # (pnpm 11 forwards script flags only after `--`)
                                      # ledgerly-payments: full design + multi-phase plan on a real stored-shape change
pnpm cr:test -- --scenario X --from plan_review   # start from a seed: a NEW CR pre-loaded with everything
                                      # through plan review, only implementation onward runs
pnpm cr:test -- --scenario X --seed   # also capture a seed at every boundary passed (existing kept)
pnpm cr:seed list | rm X@<step>       # seeds live under $DATA_DIR/cr-test/seeds/<repo>/ (local: _local/data); `list` says
                                      # fresh / soft / hard per seed
pnpm cr:drive                         # older machinery-only smoke: canned interactive resolves
```

`cr:test` is the real one: every agent-mode step runs headless on a real model — the harness pins the rig's interactive steps to the scenario's headless agents at change-request scope, so the global defaults (intake, `solution_architect`, `release_planner` on `claude-code-interactive` for a person at the browser) are never touched — and the run only PASSes when asserts hold against the PR diff, branch contents, and the documents the steps wrote. A ticket that parks anyway gets an actual server-side Claude session (same endpoints as the UI's Start/Submit buttons). Prep the rig with `/manual-test-ready` first; run in the background (takes tens of minutes). Gotcha: a schema-behind dev DB fails the first activity — `pnpm --filter @rogo/api db:migrate:deploy` in the api container.

## Frozen surfaces — no new work, routes kept

These features are kept running; the rule that they take no new work is `arch.structure` item 1,
and `frozen-features-not-imported` (dependency-cruiser) fences imports into them, apart from the
router mount in `apps/api/src/features/index.ts`.

- `apps/api/src/organization/features/org` (clients / customers / products / projects)
- `apps/api/src/platform/features/notifications`
- `apps/api/src/platform/features/diagnostics`, `operator`, `triage`, `debug`
- their adapters under `apps/api/src/[<domain>/]infrastructure/<layer>/frozen/` (`data/frozen`, `events/frozen`), pgvector similarity included

## Release gate — `pnpm cr:test`

Any change under an `infrastructure/temporal/` folder (`apps/api/src/shared/infrastructure/temporal/`,
`apps/api/src/<domain>/infrastructure/temporal/`), `apps/api/src/change-requests/core/structured-contract/`,
or an `infrastructure/agents/` folder (`apps/api/src/agent-execution/infrastructure/agents/`,
`apps/api/src/<domain>/infrastructure/agents/`) ships only after `pnpm cr:test` (the real rig, a real
model at every stage, a real PR on `rogo-mvp-test`) reports PASS. `pnpm check:all` is necessary,
not sufficient, for those folders.

**It is a release step, never a plan item.** `cr:test` runs on develop at a deployed SHA, so it
cannot run until the work is merged and deployed there — one run on develop covers everything
merged since the last release, before develop goes to main. A plan never lists `cr:test` (or
`cr:drive`) as a phase, a checkbox or a gate, and a plan closes on its own gate (`pnpm check`, e2e:smoke
included; `check:all` when the operator asks). Remembering the run is release management's job.

## Plans and architecture

Before designing or reviewing a code change, read
[`_rogo/standards/solid-in-run-services.md`](_rogo/standards/solid-in-run-services.md).
Despite its historical filename, it is the repo-wide **SOLID and shared service ownership**
standard. It is mandatory for every model and harness; no personal skill is required.

Actively look for missing service boundaries: repeated decisions, responsibility spread across
callers, competing sources of truth and safeguards every caller must remember. Examine existing
capabilities first. The design's **Service boundaries** section records the owners it reuses or
introduces and why. A small cohesive function can be the owner; a new deployable service is not
the default. The canonical standard owns the obligations; do not copy a competing checklist
into another prompt or document.

Plan management also works without a personal skill:

- Check `_plans/` before starting; use descriptive kebab-case filenames there.
- Start a Markdown plan with a progress index covering every phase and step.
- After each phase, update only progress the implementation and observed verification prove;
  keep unresolved work visible, update status and add a dated changelog entry.
- Before claiming completion, reconcile every item and review finding against the work, update
  affected docs, and record the required gates with their actual results. Unrun checks stay unrun.
- Archive only finished, verified plans, using the existing archive folder and a completion date.
- Inside a governed CR, use Rogo's structured plan, submit tools and CR-store progress instead
  of editing generated exports or keeping a competing Markdown progress record.

These rules carry the relevant plan-management skill behaviour in the repository itself.

How `apps/api/src` is cut — one folder per domain, each an onion of `core`, `infrastructure` and
`features`, layers talking through core ports, `governance/core/` for what a target repo authors —
is `_docs/architecture/structure.md`; its rules are `arch.structure`, held by `pnpm depcruise`.

## Harnesses and session modes

A step runs one of three ways. The words are the same in code, tickets, UI and docs.

- **`headless`** — Rogo runs the model unattended inside a Temporal activity. Default for
  every unattended step. Rogo's models are **Claude and GPT, on the operator's subscriptions**
  (Claude Code and the ChatGPT plan). **Nothing uses Splash or OpenRouter** — Splash is disabled
  on production; never pick either as a default, a fallback or a model use (`arch.constraints`).
  On a rig the headless default is the Claude ⇄ GPT pair — Claude Code on Opus 5.5 and Codex on
  GPT-6.3 Astra at medium, each the other's subscription fallback (`subscription-chain-policy.ts`);
  the fast steps (`FAST_STEPS`: the triages, `ask`, `ask_judge`) run GPT-6.3 Astra at low. The
  claim verifier is the `claim_verifier` assignment, seeded on the medium agent. The intake analyst
  writes the requirements the owner approves. A headless run never parks inside its attempt; an activity listed in `workflow.askPerson.activities` may ask the person
  (`ask_person`, judged by the `ask_judge` assignment): its attempt ends on the ask, the step
  waits in the workflow on an `ask` ticket, and the answer resumes the session. Where `ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS` is
  on, both designs (`solution_architect`, `detailed_design`) run as a headless **panel** —
  Opus 5.5 and Sol-low design on their own, Opus consolidates — and only the consolidator may
  ask. Test determination (`test_determination`, the step that decides a change's tests after
  the detailed design) runs one headless doer, and the same panel at assurance level 3 only.
- **`auto_session`** — Rogo starts a hosted session the moment the ticket exists and
  streams it to the UI; the person answers there. Default for `cr_intake`.
- **`user_session`** — the person opens their own editor (VS Code over Remote-SSH), runs
  whatever harness the profile names, and delivers with the `/rogo-verdict` skill. Default
  for both halves of an escalated design (assurance level 3): `solution_architect` and
  `detailed_design`. The L3 reviews are headless — one reviewer
  per level.

A headless run can be **stepped into**: a person
stops it at its next tool boundary (the change request reads `stepped_in`), talks with its own
session in a hosted chat, then carries it on — or asks a copy (a fork) while it keeps running.
Codex and Grok declare `auto_session` for that alone: they open a hosted session only for a
step-in, never as a hosted agent elsewhere.

What a harness is — five parts, one ACP boundary, nothing on the box because of it — is
`_docs/code-harness-architecture.md`; its rules are `arch.code-harness`.

- An agent row's `type` says only who it is: `model | human | system | null`. Mode,
  harness, model, effort and caps come from its execution profile, not from the type string.
- A ticket's `kind` is `human | auto_session | user_session`. The web starts a hosted
  session for `auto_session` only.

## Workflow code edits — `change-requests/infrastructure/temporal/workflows/`

Temporal replays a running workflow's history against the current code on every worker restart.
An edit that changes the command sequence wedges every in-flight CR (non-determinism error on
every workflow task; the CR never moves again and cannot even be cancelled — only terminated).

1. **The worker is its own container and is not watched.** The api reloads on every edit; the
   worker (`docker compose ps` → `worker`) keeps running the code it booted with. After editing
   anything under a `<domain>/infrastructure/temporal/` folder run `pnpm test:replay`; only when it is
   green run `pnpm worker:restart`. Restarting on a red replay wedges every in-flight CR.
   If one is wedged anyway: `docker compose run --rm --no-deps temporal-bootstrap "temporal
   workflow terminate --address temporal:7233 --namespace default --workflow-id <id>"` (cancel
   is not acted on — the workflow task cannot replay), set the CR row `cancelled`, remove its
   worktree.
2. **Never delete a `wf.patched('<id>')` marker.** It is what lets histories recorded before
   the change replay. To retire one, replace `patched` with `deprecatePatch('<id>')` first, ship
   that, and remove the call only once no history from before the marker can still be running.
3. **Every workflow edit ships one of two things.** Either it is non-breaking — guarded by
   `wf.patched` where the command sequence changes — and the replay corpus
   (`apps/api/test/fixtures/histories/`, replayed by `pnpm test:replay` inside `pnpm check`) is
   untouched and green; or it is a deliberate breaking change, in which case the corpus is
   refreshed from a clean run (`pnpm histories:capture`, see the fixtures README), the version is
   bumped (next rule), and the commit message says so. A red replay gate is never "fixed" by
   deleting a fixture.
4. **Versioning.** A breaking workflow change (one the replay corpus rejects) bumps
   `WORKFLOW_VERSION` in `apps/api/src/change-requests/infrastructure/temporal/workflows/version.ts` — the task
   queue becomes `rogo-v<N>` (`TEMPORAL_TASK_QUEUE` defaults to it in `env.ts`) — refreshes the
   corpus (`pnpm histories:capture`), and, if any CR must finish on the old code, enables the
   commented `worker-prev` service in `docker-compose.yml` on `rogo-v<N-1>` until that queue is
   drained. A non-breaking change uses `wf.patched` and leaves the version alone.

## Looking at logs — always use `pnpm logs`

All container stdout (api, web, postgres, redis, temporal, …) is shipped to Loki by Grafana Alloy (`docker/alloy/base.alloy`). **Use `pnpm logs` instead of `docker logs <container>` for every debugging question** — one consistent command, search/filter across services, correlation IDs span api + web.

```bash
pnpm logs errors                  # recent errors, all services (default: last 15m)
pnpm logs errors --since=1h       # widen the window
pnpm logs api                     # tail one service (also: web, postgres, redis, temporal)
pnpm logs grep ZodError           # substring search across every service
pnpm logs corr corr_abc123        # trace one request end-to-end (last 1h by default)
pnpm logs audit <changeRequestId> # the CR's audit record: every step's started/delivered/decided/finished (hidden from every other command but `cr`)
pnpm logs cr <changeRequestId>    # everything one CR logged: every level, operational + audit lines merged by time, oldest first, paged, over its lifetime (--level=info|warn|error, --since)
```

Output format: `<HH:MM:SS> <service> [level] <line>` so api/web/temporal errors interleave by time, oldest first.

**Troubleshooting a change request starts in its log — before the code, the UI or a theory.**
Every line a run causes carries its `changeRequestId` (and inside a step `activityRecordId`,
`stepActivityType`, `stepAttempt`), and a failure line names its cause (`err`, with its cause
chain) and carries `evidence`: the reply or output it was decided on, bounded and scrubbed. So:
`pnpm logs cr <id> --level=warn` for what went wrong, `--level=info` for the run's story (each step
entered and finished, agents, tool calls and submits, gates and checks with verdicts, model calls,
git, parks and resumes). On develop or prod, or from an editor, the same read is the MCP tool
`cr_logs { changeRequestId, level: "info", narrative: true }` (the `/cr-errors`, `/cr-now`,
`/cr-reviews` skills use it), and `explain_cr`'s `problem.evidence` and `causeChain` hold the
failure's own. Quote the evidence; never guess what a model or judge answered. The logging
contract is `_docs/observability-framework.md` → "Logging a run and its failures".

**An agent step that failed "before calling `<submitTool>`" usually DID call it.** The message
names the ceiling the run hit, not the cause; the common cause is the submit being rejected on
its payload and retried until a ceiling stopped it. Check `pnpm cr:timing <crId>` first — its
`submits` column is the one that says the schema and the model disagree — then read the reason.
It needs no `CAPTURE_AGENT_CONTENT`: a refused call's `agent_turns.tool_calls[].resultSummary`
keeps its text under default capture (secret-scrubbed, bounded to 1 KiB; only a successful
result shrinks to `[N bytes]`, `agent-trace-redaction.ts`), and the reason is also in
`activity_records.last_rejection`, the `submit.rejected` audit event (`pnpm logs audit <crId>`)
and `cr:timing`'s own output. That diagnosis work (agent-submit-reliability-and-diagnosis) shipped
in commit `93c3d37a`; no plan file for it remains in `_plans/` or `_plans/_archive/`.

When the script isn't enough (rare):

- **Grafana UI** — local's is published on :13505, production's on :3505 (`_docs/environments.md` port table; anonymous Admin in dev) → Explore → Loki — for histograms, ad-hoc LogQL, sharing links
- **Grafana → Audit folder** — *Run audit* (one CR's checks, findings, cost, documents × attempts and attempts) and *Runs* (across runs), with their alerts, read from the run audit's views in `run_insights` as `grafana_rogo_ro` and nothing else; the CR page shows the same audit
- **Loki HTTP API** — `pnpm logs` asks compose which port this stack published (local: 13501); a literal `localhost:3501` is production's Loki. Use it directly for non-standard queries

Labels available in LogQL: `service`, `container`, `level` (from pino), `correlationId` (from pino), `stack=rogo`. Retention: 30 days on prod, 72 h on local and develop; the e2e stack runs no Loki (`_docs/observability-framework.md`, "Retention, per stack").

## Reading a prod box over ssh — authorized, never ask

Read-only `ssh` / `scp` to the prod boxes (mac03, mac04) is authorized by the operator: list,
grep, read and copy files OUT into your scratchpad. Do it when the evidence is there — never stop to
ask for it. The full harness session files live there, uncut (`cr_transcript` cuts every input
and result at ~200 characters): `~/_source/shyfox/rogo/_prod/data/harness/codex/sessions/YYYY/MM/DD/rollout-*.jsonl`,
`…/harness/claude_code/projects/<slug(cwd)>/`. Never print a secret value (`_prod/.env` values,
`auth.json`). Anything that changes a box — a write, `rm`, a restart, a deploy — stays the
operator's (`/deploy`).

## Production deploys

Runbook: `_docs/deploy.md`. `/deploy-status` answers
"what's deployed" / "prod logs" / "is prod up"; `/deploy` (operator-invoked) deploys and rolls back.

Two products run in production. **Core** is `shyfox/rogo-core`, instance `prod` on mac03
(`rogo-core-prod`, operator UI `https://mac03.tail1bf17.ts.net:4444`, tailnet only). **Product**
is `shyfox/rogo-product`, instance `nexus` on mac04 (`rogo-product-nexus`,
`https://nexus.rogorails.com` behind Cloudflare Access). The MVP stacks still running beside them
(`rogo` on mac03, `rogo-prod-mac04` on mac04) are being retired
(`_plans/ops-tooling-core-and-product.md`).

A release is `rogo-release shyfox/rogo-core` or `rogo-release shyfox/rogo-product` (develop ->
main, and the deploy checkouts moved to it; `scripts/rogo-release/README.md`). Until a repo has
a `main`, a prod deploy names its SHA. Deploys and rollbacks are typed as `rogo-admin` (Rogo's
admin, its own repo, on mac01) for the instances registered there, and as `rogo-deploy` on the box
otherwise; the admin runs `rogo-deploy` too.

**Deploy runs ON the box it deploys to.** `~/bin/rogo-deploy` on every box is this repo's
`scripts/deploy` from the box's `~/_source/shyfox/rogo-core/_repos/rogo-core`; it knows SHAs,
worktrees, records and rollback. Each product's `_rogo/deploy.sh`, read at the deployed SHA, knows
its compose, guards and health. A product is addressed by its FOLDER —
`$SOURCE_ROOT/<customer>/<product>/` — and that folder is the whole configuration: the deploy
checkout is `_repos/<repo>-<env>/`, the environment is `_<env>/` and its env and secrets are
`_<env>/.env`, mode 600. On mac01, `_<env>/box` names the box an environment runs on, so the plain
command goes there. No bare repo, no push — the code arrives by `git worktree add` from the
checkout already there, and the images from the admin's registry by digest when it has a passed
build of the SHA.

```
rogo-deploy shyfox/rogo-core --sha <sha>              rogo-deploy shyfox/rogo-product nexus --sha <sha>
rogo-deploy rollback shyfox/rogo-core                 rogo-deploy rollback shyfox/rogo-product nexus
rogo-deploy status shyfox/rogo-core                   rogo-deploy status shyfox/rogo-product nexus
rogo-deploy logs shyfox/rogo-core errors              rogo-deploy smoke shyfox/rogo-product nexus
rogo-admin status    rogo-admin deploys    rogo-admin deploy <instance> <sha>    rogo-admin rollback <instance>
```

Rules that matter even outside the skill:

- **The recipe is read from the DEPLOYED SHA**, so it ships with the commit that needs it — and
  a rollback to a SHA from before the recipe existed refuses, naming the missing file.
- The box's checkout must be ON the deployed commit and clean, and its `node_modules` must
  match it (a stale Prisma client fails the gate on a column that exists). `rogo-admin deploy`
  moves it and installs before every run; a hand-typed `rogo-deploy` needs that done first.
  The recipe runs the full `pnpm check` on that checkout only when the admin has no passed build
  of the SHA — that build ran the same gate. `--no-check` overrides.
- **A deploy never builds an image.** The admin waits for the build of the SHA; without its images on
  the box the recipe refuses, `--force` or not.
- Every refusal prints one `rogo: REFUSED <reason>` line; the admin records the deploy `refused`
  and never retries it with `--force`.
- A dirty tree is reported and never auto-committed. Secrets never leave the box: the recipe
  only ever diffs `_<env>/.env`'s *keys* against `.env.prod.example`.
- A `WORKFLOW_VERSION` change goes through when no CR is in flight; with CRs in flight it refuses,
  and `--force` strands them on the old queue. An in-flight-CR × `<domain>/infrastructure/temporal/` change
  refuses with a `--force` too (see "Workflow code edits" above — the same guard).
- A failed `verify` does not rotate `.deploy/current`: that record means "known good".
- Rogo has **no migrate step** — `apps/api/docker-entrypoint.sh` runs `prisma migrate deploy` on
  every container start, so `up` performs it and `migrate()` is a documented no-op.

## Styling (apps/web) — semantic tokens only

The rules are `std.web-styling` (`_rogo/standards/web-styling.md`): colours only from the semantic
tokens in `apps/web/app/globals.css` and the maps in `apps/web/src/shared/lib/status.ts`; every
control from `@/shared/components/ui`, restyled by layout only; `<Label htmlFor>`; a new primitive
in the shape of `button.tsx`, never `shadcn add`; the brand only through `<Logo>`; spacing from
the scale. `pnpm lint:style` (part of `pnpm lint` / `pnpm check`) refuses raw palette utilities,
raw white/black surfaces, hex literals, `dark:` variants and viewport-minus heights; eslint's
`no-restricted-syntax` refuses raw `<button>` / `<input>` / `<textarea>` / `<select>` outside
`shared/components/ui/`. Dark mode flips through the `.dark` class on `<html>`: tokens change,
classes don't.
