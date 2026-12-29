# Structure — domains, the onion and a map of the code

The api is cut by domain first and by ring second: `apps/api/src/<domain>/` holds one level-1
functional area, and inside it `core` is the center, `infrastructure` the adapters that
implement core's ports, and `features` the presentation ring. Ports are the only way across a
ring or a layer, one composition root constructs every adapter, and a handful of bounded modules
are reachable only through the ports they publish. This page explains that shape and gives a
coarse map of where things live. The boundary rules themselves are `arch.structure`
([`_rogo/architecture/structure.md`](../../_rogo/architecture/structure.md)), checked by
`pnpm depcruise` against [`.dependency-cruiser.cjs`](../../.dependency-cruiser.cjs); the design
principles behind them are `std.solid-in-run-services` ([principles.md](principles.md)).

## Domains

Each folder under `apps/api/src/` is a level-1 functional area of
[`_rogo/functional-area-list.yaml`](../../_rogo/functional-area-list.yaml), and carries a
`_rogo/policy.yaml` with that area's shared rules.

| Domain | Owns |
|---|---|
| `product` | Nested product areas and content, ideas, product work context and multiple direct-area links, repository mapping/synchronization and verified offline activation |
| `work-tracking` | Work items, their order and readiness, attachments, target chat and the reviewed creation form opened from Delivery |
| `change-requests` | A CR from intake to merge: pipeline, levels, activities, structured contracts, decide, the workflows |
| `agent-execution` | Agents, execution profiles, harnesses, sessions, tickets, assignments, conversations |
| `dispatch` | What runs next: the Dispatcher, start admission, work in flight, capabilities |
| `governance` | What a target repo authors to govern Rogo (below) |
| `models` | Providers, subscriptions, model uses, Ask |
| `run-insights` | Run record, run analysis, run audit, retrospectives, bot hooks, the bench |
| `organization` | Org tree, people and identities, stored role grants, systems |
| `platform` | Health and system status, settings, middleware, MCP, observability, deployment snapshot, frozen surfaces |
| `shared` | The kernel: domain types and helpers, the event log, git and Temporal plumbing, next actions, sweeps |

The process entry points sit outside every domain: [`index.ts`](../../apps/api/src/index.ts)
(the api), [`worker.ts`](../../apps/api/src/worker.ts) (the Temporal worker),
`server.ts`, `env.ts`, `logger.ts`, `tracing.ts`, `run-context.ts` and `version.ts`. The
Postgres schemas follow the same cut, one per domain (`schemas` in
[`apps/api/prisma/schema.prisma`](../../apps/api/prisma/schema.prisma)).

## The onion

- **`core/`** — the domain: services, pure rules and `core/ports/*.port.ts`. It imports no
  `infrastructure/`, no `features/`, no composition root and no Prisma client
  (`core-not-to-infra`). What it needs from the outside world it declares as a port.
- **`infrastructure/<layer>/`** — adapters implementing core ports, one folder per layer:
  `data` (Prisma, disk), `events` (Redis, Socket.io), `git`, `temporal` and `agents` most often,
  `docker`, `providers`, `process`, `sweeps`, `observability` and a few more where a domain needs
  them. A layer reaches another only through a core port (`infrastructure-layers-via-ports`; the
  socket mount's one named edge into agent sessions is `socket-mount-reaches-only-sessions`).
  `models/infrastructure/` also keeps its own layer's files directly in the folder, beside its
  subfolders.
- **`features/`** — HTTP routes and MCP tools: validation, the actor, a call to a core service.

`platform/features/{middleware,health,mcp}/` and `platform/infrastructure/otel/` are the api's
plumbing and belong to no ring.

The reason is substitution. Because core names only its ports, every adapter can be swapped or
faked without core or the other layers noticing: the gate (`pnpm check`) runs the whole api on
fakes with no Docker, a harness or an integrator is added without touching a caller, and a
Temporal activity is a thin shell over a core service that the sim suite drives with mock
activities.

## Ports and fakes

A port is a TypeScript interface in `<domain>/core/ports/<Name>.port.ts` (about 200 of them),
usually with a `register<Name>` / `get<Name>` / `reset<Name>` trio over a process-wide registry —
`ICrStore` in [`CrStore.port.ts`](../../apps/api/src/change-requests/core/ports/CrStore.port.ts)
is a typical one. Its fake lives beside it in `core/ports/__fakes__/`, and the two are held to
the same behaviour by a shared contract under
[`apps/api/test/port-contracts/`](../../apps/api/test/port-contracts/): `<Port>.contract.ts` runs
against the fake (`<Port>.fake.spec.ts`) and, where one exists, the real adapter
(`<Port>.prisma.spec.ts`).

Two places take their ports explicitly instead of from the registry: the Temporal activities,
built by `createActivities(ports)` over the `WorkerPorts` object (`activities-not-to-port-getters`),
and the structured-contract engine, built by `createEngine(ports)`
(`structured-contract-not-to-port-getters`). That keeps the worker from resolving an api-only
port it does not have.

## The composition root

[`apps/api/src/infrastructure/wiring.ts`](../../apps/api/src/infrastructure/wiring.ts) is the one
place adapters are constructed and registered. It is split by process: `wireSharedPorts()` for
what both processes need, `wireApiPorts()` for what only the api owns (live sessions, the
artifact store), `wireWorkerPorts()` for the plain object the activities close over, and
`wireInfrastructurePorts()` for scripts running inside the api container. Its sibling
[`infrastructure/next-action-subjects.ts`](../../apps/api/src/infrastructure/next-action-subjects.ts)
registers each domain's next-actions subject. The router mount,
[`apps/api/src/features/index.ts`](../../apps/api/src/features/index.ts), mounts every domain's
routers. These are the edges the boundary rules allow into anything.

## Bounded modules

Some parts of a domain are fenced harder than the onion: nothing outside reaches them but the
composition root and the router mount, and most reach out only through a named list of ports.
Each has a `<module>-not-imported` rule in `.dependency-cruiser.cjs`, and most a
`<module>-imports-only-its-ports` (or `…-imports-only-what-it-needs`) beside it: `product`,
`work-items` (the whole `work-tracking` domain), `attachments`, `cr-intake`, `dispatch`,
`in-flight`, `capabilities`, `run-record`, `run-analysis`, `run-audit` and `run-retrospectives`
have the pair; `target-chat`, `identity` and `bot-hooks` have the first rule only. Others fence one seam: `harness-adapters-not-imported`
(a harness adapter is reached only through its port), `decide-port-only` (a route asks the
decision model only through `core/decide`), `editor-bridge-is-a-client`, and
`no-cross-app-imports` (the apps share only through `packages/*`).

The repo's own eslint rules (`eslint-rules/`, the `rogo/` prefix) fence decisions rather than
imports: `rogo/cr-facts-through-the-store`, `rogo/use-shared-primitives`,
`rogo/next-actions-through-the-feature`, `rogo/git-through-execution`,
`rogo/level-record-parts-through-reader`, `rogo/no-silent-catch` and the rest of
`eslint-rules/index.js`.

## Frozen surfaces

Org CRUD (`organization/features/org`), notifications, diagnostics, operator, triage and debug
(`platform/features/…`), and their adapters under `infrastructure/<layer>/frozen/`, keep their
routes and receive no new work. `frozen-features-not-imported` fences them; whether a change adds
work there is an `arch.structure` constraint. Product reads products and projects through
`OrgDirectory` and writes them through `OrgWrites`, not through the frozen CRUD.

## `governance/core/`

What a target repository authors to govern Rogo, each read from the repo's `_rogo/` folder:

- `code-map-driven-governance/` — the functional-area list and the per-folder `policy.yaml`
  files: which areas a change touches, what an agent may read, the map's lint.
- `document-driven-governance/` — the control documents: compile, lint, the profile, and the
  selector (`select.ts`) that decides which documents reach which activity.
- `design-decision-driven-governance/` — the `_rogo/decisions/` store, its relevance and render.
- `obligation-ledger/` and `known-facts/` — the numbered obligations a doer and reviewer answer,
  and the accepted facts delivered to later CRs.

## Where is the thing that does X

Paths are relative to `apps/api/src/` unless they start at the repo root.

| Thing | Where |
|---|---|
| The CR workflow (Temporal) | `change-requests/infrastructure/temporal/workflows/cr-workflow.ts` → `v9-workflow.ts`; the queue version in `version.ts` |
| Every workflow type the worker bundles | `change-requests/infrastructure/temporal/workflows/index.ts` |
| The activities | `change-requests/infrastructure/temporal/activities/index.ts` (`createActivities`) |
| The levels of the doer/reviewer framework | `change-requests/core/levels/` (`levels.ts`, `registry.ts`, `checks.ts`) |
| The structured-contract engine and its registry | `change-requests/core/structured-contract/` (`engine.ts`, `registry.ts`) |
| What an activity reads (context) | `change-requests/infrastructure/agents/execution/context-gatherer.ts` |
| The CR store | `ICrStore` in `change-requests/core/ports/CrStore.port.ts`; `PrismaCrStore` in `change-requests/infrastructure/data/prisma/`; `FakeCrStore` in `shared/core/ports/__fakes__/` |
| The verification runner (a repo's own checks) | `IVerificationRunner` in `change-requests/core/ports/VerificationRunner.port.ts`; `ChildProcessVerificationRunner` in `change-requests/infrastructure/git/` |
| Harnesses | adapters in `agent-execution/infrastructure/agents/harnesses/<id>/`; capabilities in `agent-execution/core/domain/execution-profile.ts`; catalog in `profile-catalog.ts`; ids in `harnessIdSchema` (`@rogo/api-schemas`) |
| The document selector | `governance/core/document-driven-governance/select.ts` |
| The code map | `governance/core/code-map-driven-governance/` |
| The Dispatcher | `dispatch/core/DispatchService.ts` and its loop `dispatch/core/loop.ts`, started by `index.ts` |
| The settings registry | `platform/core/domain/settings/index.ts` (one file per area); `platform/core/settings/SettingsService.ts` |
| The system status | `platform/core/health/report.ts`; route in `platform/features/system-status/` |
| The logger and a run's frame | `logger.ts` (pino, correlation and run ids); `run-context.ts`; traces in `tracing.ts` |
| The durable event log | `IEventLog` in `shared/core/ports/EventLog.port.ts`; `PrismaEventLog` in `shared/infrastructure/data/prisma/` |
| Who may call one of Rogo's tools, and how a call runs | `agent-execution/core/conversations/tool-guard.ts`, for chats, editors and headless steps alike |
| How an act is carried out (now, a card, a request) | `platform/core/agent-approvals/act-route.ts`; filing, approving and auditing it in `platform/features/agent-interface/act-tool.ts` |
| Who a tool call is made by, and for which customer | `shared/core/domain/tool-caller.ts` |
| The ports a model run gets | `change-requests/core/engine-ports.ts` |
| Next actions (what can be done with anything that waits) | `shared/core/next-actions/` |
| Git | `shared/infrastructure/git/` (`SimpleGitService`, `GitExecution`, `GitHubAppAuthProvider`) |
| The GitHub webhook | `change-requests/features/github/github-webhook.ts`, mounted in `server.ts` |
| The `rogo-cr` MCP tools | `change-requests/features/agent-interface/`; work items' in `work-tracking/features/agent-interface/` |
| The run record | `run-insights/core/run-record/` |
| The site API (`/site/v1`) | `index.ts` starts the TLS listener in `platform/infrastructure/site/site-listener.ts` with `buildSiteApp` from `server.ts`. `buildSiteRouter` in `features/index.ts` mounts the five routers. Caller, place and error handling live in `platform/features/middleware/site-*.ts`, request services in `product/core/site/`. |
| Running a local Product site | [Fixture setup](../environments.md#local-product-site) in `apps/api/scripts/site-local.ts`, with public keys from `organization/infrastructure/cloudflare/FileAccessKeys.ts` |
| A request's status in product words | `dispatch/core/product-progress/` (`ProductProgress`, `templates.ts`) |
| The shared pure helpers | `packages/api-schemas/src/primitives/`; api-only ones in `shared/core/domain/` |
| What a database is seeded with | `apps/api/prisma/seed.ts` |

## The web app

`apps/web` is Next.js. Pages sit in route groups named for their domain:
`apps/web/app/(authed)/(<domain>)/`, admin pages under `apps/web/app/(authed)/(admin)/(<domain>)/`,
hosted sessions and conversations under `apps/web/app/(agent-execution)/`, and pop-out windows
under `apps/web/app/(window)/`. Everything a page uses lives in `apps/web/src/<domain>/`
(`components/`, `features/`, `hooks/`, `lib/` as the domain needs them), imported as
`@/<domain>/…`. `apps/web/src/shared/components/ui/` holds the one definition of each control
(`Button`, `Input`, `Pill`, `Label`, `Field`, …) and `apps/web/src/shared/lib/status.ts` the
status colour maps; the styling rules are `std.web-styling`.

Delivery’s **Create work** opens `/change-requests/new`. Its server page loads the customer’s
product tree. The review in `apps/web/src/work-tracking/features/create-work/` hands confirmed
areas and files to the Product API, which owns retries and intake. The Work page retains its
direct creation flow. See `arch.product`.

## Packages and harness runtimes

- [`packages/api-schemas`](../../packages/api-schemas/) (`@rogo/api-schemas`) — the zod schemas
  both apps speak, one folder per domain, plus the zod-free `primitives` subpath safe to load in
  workflow code.
- [`packages/audit-events`](../../packages/audit-events/) (`@rogo/audit-events`) — the audit event
  contract: the `kind: "audit"` log lines the pipeline emits and `pnpm logs audit` reads.
- [`packages/site-api`](../../packages/site-api/) (`@rogo/site-api`) — the site API's schemas, route
  table, client and stream reader, shared with a customer's Product site; `compat/recorded.json`
  is the recorded contract the `site-api:compat` gate stage holds it to.
- `packages/eslint-config`, `packages/typescript-config` — shared lint and compiler settings.
- [`harness-runtimes/`](../../harness-runtimes/README.md) — one self-contained pnpm workspace per
  harness that ships a runtime (`codex`, `dsh`, `grok`); its adapter finds it through
  `harnessDir()`, and what it writes at run time goes under `$DATA_DIR/harness/<id>/`. Claude
  Code needs none: it runs on its SDK.

## Tests

Specs follow the code: api unit specs in `apps/api/test/unit/**` or beside the code, integration
specs (the real Express app, every port faked) in `apps/api/test/integration/**`, the sim under
`apps/api/test/sim/**`, web component specs beside the page or panel. A spec that belongs to one
domain sits under `apps/api/test/<kind>/<domain>/`. Which suite runs in which gate is in
[`AGENTS.md`](../../AGENTS.md), "Verifying work".
