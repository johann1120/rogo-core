# Overview — what Rogo is and what it talks to

Rogo (RogoRails, by Shyfox AI LLC) is a server that drives a software change through a durable,
reviewed pipeline: a person describes the change, and Rogo carries it as a change request (CR)
from intake through design, planning, implementation and review to a pull request on the
target repository, with an agent or a person at every step and a reviewer at every level. This
page is the context and container view: who uses Rogo, which outside systems it depends on,
which processes run, and which environments exist. How the code is cut is
[structure.md](structure.md); the words are in [glossary.md](glossary.md).

## Who uses it

- **The person at the browser** — raises ideas and work items, answers intake, approves designs
  and plans, answers an agent that asks, steps into a running session, and merges. The web app
  is their whole surface; Auth0 signs them in (`AUTH0_ISSUER` / `AUTH0_AUDIENCE` in
  [`apps/api/src/env.ts`](../../apps/api/src/env.ts)).
- **The person in their own editor** — a `user_session` step is worked in VS Code over
  Remote-SSH with any harness the profile names, and delivered with the `/rogo-verdict` skill.
  The `rogo-mcp` editor bridge
  ([`apps/api/src/platform/features/mcp/editor/`](../../apps/api/src/platform/features/mcp/editor/))
  is a separate process and an HTTP client of the api.
- **Agents and tools over MCP** — the change request agent interface (the `rogo-cr` tools,
  [`apps/api/src/change-requests/features/agent-interface/`](../../apps/api/src/change-requests/features/agent-interface/))
  lets another agent read, start, approve and recover CRs through the same services the routes
  call ([../features/agent-interface.md](../features/agent-interface.md)).
- **The operator** — runs the boxes, deploys through rogo-admin, and watches logs and the
  system status.

The governed repositories are organised in an org tree (client → customer → product → project →
repository). Each one governs Rogo through its own `_rogo/` folder: a code map, control documents
and design decisions ([../features/code-map.md](../features/code-map.md),
[../features/document-driven-governance.md](../features/document-driven-governance.md)).
rogo-mvp itself is governed only by production.

## External systems

| System | What Rogo uses it for | Where it meets the code |
|---|---|---|
| **GitHub**, through a GitHub App | Cloning, pushing CR branches, opening and reading pull requests; webhook deliveries (HMAC-checked, raw body) | `GitHubAppAuthProvider` (`apps/api/src/shared/infrastructure/git/`), `GitHubIntegrator` and `GitHubPullRequestReader` (`apps/api/src/change-requests/infrastructure/git/`), `POST /api/github/webhook` in [`server.ts`](../../apps/api/src/server.ts) |
| **Temporal** | Execution order: the CR workflow, intake, run analysis and the invariant monitor run as workflows; every step is an activity, so a CR survives a process restart | The workflow barrel [`workflows/index.ts`](../../apps/api/src/change-requests/infrastructure/temporal/workflows/index.ts); the worker [`worker.ts`](../../apps/api/src/worker.ts) |
| **Model providers** — Claude and GPT, on the operator's own subscriptions (Claude Code and the ChatGPT plan) | Every agent step. Claude runs through the Claude Agent SDK; other harnesses speak ACP. Splash and OpenRouter play no part in any default, fallback or model use | Harness adapters under [`agent-execution/infrastructure/agents/harnesses/`](../../apps/api/src/agent-execution/infrastructure/agents/harnesses/); subscriptions under [`models/`](../../apps/api/src/models/) |
| **Auth0** | Person sign-in; a JWT on every `/api` request and on the Socket.io handshake | [`platform/features/middleware/`](../../apps/api/src/platform/features/middleware/) |
| **Observability** — Loki, Tempo, Prometheus, Grafana | Container stdout is shipped to Loki by Grafana Alloy; traces go over OTLP to Tempo; Prometheus scrapes the api and worker metrics ports; Grafana reads all three and the run audit views | [`docker/alloy/`](../../docker/alloy/), [`docker/prometheus/`](../../docker/prometheus/), [`tracing.ts`](../../apps/api/src/tracing.ts), [../observability-framework.md](../observability-framework.md) |
| **rogo-admin** (its own repository) | Builds each SHA once, keeps the image registry, deploys and rolls back. The instance reads what the admin knows from a file the admin writes, `_<env>/admin/deployment.json`, and opens no connection to it | `DeploymentSnapshotReader` ([`platform/core/deployment/`](../../apps/api/src/platform/core/deployment/)); [../deploy.md](../deploy.md) |

The harness set is written once, `harnessIdSchema` in `@rogo/api-schemas`
(`claude_code`, `dsh`, `codex`, `grok`, `none`); what a harness is and what adding one costs is
[../code-harness-architecture.md](../code-harness-architecture.md). The technology and platform
limits these systems impose are `arch.constraints`
([`_rogo/architecture/constraints.md`](../../_rogo/architecture/constraints.md)).

## Containers

One `docker-compose.yml` describes a stack; each environment layers its own file on top.

| Container | Role |
|---|---|
| `api` | Express 5 HTTP server and Socket.io on one port; starts and signals workflows; hosts live interactive sessions, the MCP endpoints and the Dispatcher loop. Runs `prisma migrate deploy` on every start (`apps/api/docker-entrypoint.sh`) |
| `worker` | The Temporal worker: runs the workflows and their activities. Same image as `api`; its own port serves only `/livez` and metrics |
| `web` | The Next.js app (`apps/web`) |
| `postgres` | `pgvector/pgvector:pg18`; one database per stack, with a Postgres schema per domain (`organization`, `change_requests`, `dispatch`, … in `apps/api/prisma/schema.prisma`) |
| `redis` | Event transport (Redis Streams) behind the durable event log, and the work signal |
| `temporal`, `temporal-ui` | Temporal server and its UI; the one-shots `temporal-schema-setup` and `temporal-bootstrap` prepare its databases and namespace |
| `loki`, `alloy`, `tempo`, `prometheus`, `grafana` | Observability, the same in every stack except e2e |

The `api` container can also open a second listener, the site API: `/site/v1` only, mutual TLS,
for a customer's Product site. It is off unless `SITE_PORT` and its three certificate files are
set and grants are stored ([../environments.md](../environments.md)); its rules are
`arch.product`, "The site API".

Production adds one container in `docker-compose.prod.yml`: `proxy` (Caddy, the one origin in
front of `api` and `web`). Its database backups go straight to the storage drive
(`scripts/storage/rogo-backup`, run on the host). Each box also
runs one `rogo-box` project (`docker-compose.box.yml`) whose only service is the `janitor`. A
change request's browser verification runs on a short-lived stack built from
`docker-compose.verification.yml` on top of the e2e file.

Liveness and readiness are two answers: `/livez` says the process serves HTTP and is what
compose probes; `GET /api/system-status` (and `/health`, behind a machine secret) is the one
system-status report, read by the web shell's banner
([../environments.md](../environments.md), "Can this stack process work?").

## Environments

Four environments exist; they share a port scheme and nothing else unless stated.

| Environment | Compose project | What it is |
|---|---|---|
| **local** | `rogo-local` | The editing clone's own stack, bind-mounted, hot reload |
| **develop** | `rogo-develop` | `api-develop`, `worker-develop`, `web-develop` from a built image of `develop`, riding on local's Postgres, Redis, Temporal and observability with its own database, Redis DB, namespace and data dir |
| **prod** | `rogo` | `main`, deployed by rogo-admin; named instances such as `prod-mac04` are further production stacks |
| **e2e** | `rogo-e2e-1` | The one isolated test stack `pnpm e2e:smoke` builds from the working tree; no observability services |

Which box runs which, the ports, the clones, the copy of prod and the disk are in
[../environments.md](../environments.md); deploying is [../deploy.md](../deploy.md); how a
repository is laid out on a box is [../repo-management.md](../repo-management.md).

## Where to read next

- [structure.md](structure.md) — domains, the onion, ports, the code map.
- [principles.md](principles.md) — one owner per policy (`std.solid-in-run-services`).
- [../mvp_architecture.md](../mvp_architecture.md) — the layers and the CR lifecycle in depth.
- [../storage-layer.md](../storage-layer.md) — where each fact is stored.
