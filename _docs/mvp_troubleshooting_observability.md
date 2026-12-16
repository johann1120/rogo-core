# Troubleshooting & Observability

What the platform provides for diagnosing, reproducing, and preventing failures. Built June–July 2026 across 8 phases; execution history lives in `_plans/troubleshooting-*.md`, and the implementation code is the source of truth for detail. Everything here is **dev-grade**: production hardening (redaction, auth on debug endpoints, prod OTel sizing, alert routing, prod self-healing) is deferred to `_plans/troubleshooting-production-hardening.md` — **E1 (redaction + endpoint auth) is a hard gate before any debug endpoint is customer-facing**. Until then debug surfaces live behind dev `AUTH_BYPASS`.

## The spine: one correlationId everywhere

Every action carries one correlation id from browser → HTTP → Socket.IO → Temporal workflow → agent session → logs. The web client mints/sends `x-correlation-id`; the server keeps it in AsyncLocalStorage (`apps/api/src/logger.ts`, `correlationStore`); the interactive-session path uses the **ticket's** correlationId for both the `POST /session` response and the socket handshake. `pnpm logs corr <id>` finds everything.

On top of that spine:

- **Structured session events** — `logSessionEvent()` names the key moments (`session.http.start|submit|cancel`, relay terminal/error, `agent_session.tool_use`/`permission_request`).
- **Structured errors** — API failures return `{code, message, correlationId, retriable, remediation}`.
- **Canonical wide event** — one summary log line per request/session/workflow (outcome, duration, status) emitted at the terminal.
- **Client-events sink** — `POST /api/client-events`: browser errors + curated state-divergence beacons become server logs (dev-only until E1).
- **Prompt/config fingerprints** — content hashes at the `PromptResolver` choke point tie every agent run to the exact prompt/config version.
- **Temporal Search Attributes** — `status`/`lastEventAt` on CR workflows (registered by temporal-bootstrap; queryable for "stuck").

## Diagnosis: asking "what happened / what's happening"

| Tool | What it answers |
|---|---|
| `pnpm logs errors\|<service>\|grep\|corr` | Loki-backed log search (see CLAUDE.md) |
| `pnpm logs anomalies` | anything unusual lately? (error counts + noisy correlationIds) |
| `pnpm logs explain <corr>` | LLM digest of one correlation's logs (Claude Code on the subscription: needs `CLAUDE_CODE_OAUTH_TOKEN`) |
| `pnpm logs cr <crId> [--level=…]` | everything one CR logged: every level, its audit lines merged, oldest first, over its lifetime (`_docs/observability-framework.md`) |
| `pnpm logs audit <crId>` | the CR's audit facts in order |
| `pnpm logs diagnose <crId>` | full fan-out report on one CR: state, logs, workflow status |
| `GET /api/diagnostics` | live system view: session capacity, relay states, open interactive tickets |
| `GET /change-requests/:id/workflow-status` | live Temporal query (`source: workflow\|db`, no silent fallback) |
| `GET …/tickets/:ticketId/session/snapshot` + `/events?since=N` | server-truth session read model (the parity oracle target) |
| `GET /api/debug/flight-recorder/:correlationId` | flight recorder: per-correlation ring buffer, auto-dumped to logs on failure |
| `GET /api/debug/invariants/:crId` | do the always-true rules hold for this CR? |
| `GET /api/debug/triage/:crId` / `pnpm --filter @rogo/api triage` | AI triage verdict: evidence across all spines + heuristic (its LLM enrichment, `TRIAGE_LLM`, is retired: the api refuses to boot with it on) — read-only, advice only |

**MCP server for AI assistants**: `pnpm --filter @rogo/api mcp:diagnose` (`src/mcp/diagnose-server.ts`) — stdio sidecar exposing `diagnose_cr`, `triage_cr`, `get_correlated_logs`, `tail_session`, `list_stuck_crs`.

**Tracing**: OpenTelemetry spans (HTTP, Temporal, GenAI) → Tempo, gated by `OTEL_ENABLED`; Grafana correlates Loki↔Tempo on correlationId.

## Repro: making a bug happen again on demand

- **Agent-session record/replay** — `AGENT_SESSION_RECORD_DIR` / `AGENT_SESSION_REPLAY` (mutually exclusive with each other and with `AGENT_SESSION_SCRIPTED`, fail-loud) tee or replay the exact interactive event stream — an operator's repro tool. The e2e stack's hosted sessions run on the scripted runner instead (`AGENT_SESSION_SCRIPTED`, scripts under `$DATA_DIR/e2e-scripts/sessions/`), with no Claude creds.
- **LLM cassettes** — same idea one level down, on `IHeadlessAgentRunner`: `CLAUDE_RUN_RECORD_DIR` / `CLAUDE_RUN_REPLAY_DIR` (fail-loud on cassette miss).
- **Reducer differential replay** — `pnpm replay self|diff` folds a recorded event stream through the production web reducer; `self` checks parity vs `/session/snapshot`, `diff` finds the first divergent event.
- **Temporal time travel** — `pnpm repro:cr <workflowId>` replays a real workflow history against current code; a committed-fixture replay guard in the e2e suite fails CI on non-deterministic workflow changes.
- **CR Capsule** — `pnpm --filter @rogo/api cr-capsule export|import`: one diffable bundle of a CR's whole state (DB + Redis + Temporal history + git bundle); import hydrates it into the isolated e2e stack to debug "production" locally.
- **Deploy bisect** — `pnpm --filter @rogo/api deploy-bisect`: `git bisect run` replaying a capsule per commit to find the regressing deploy.
- **Provenance** — `pnpm --filter @rogo/api cr-provenance <commitSHA>`: commit → phase → agent runs → exact prompt/config fingerprints that produced it.
- **Fault injection** — dev-only `x-fault-inject` HTTP header, plus `PORT_FAULT_INJECTION` policies that make any port boundary (event bus, git) fail/lag/duplicate on demand. Both refused in production.

## Agent debugging (Phase 4)

Full per-turn agent traces are persisted (inputs, tool calls, outputs — `/api/debug/agent-trace`), with a tool-call/permission audit trail and per-turn token/cost telemetry. On top: a reviewer false-success guard, a golden-trace eval harness (`pnpm --filter @rogo/api eval:golden`, drift via `agent:drift`), and a cross-phase consistency oracle (each workflow phase actually consumed the previous phase's output). Capture governance (redaction/retention decisions) landed with capture.

## Prevention: invariants, simulation, game days (Phase 7)

- **Invariants** — pure predicates in `platform/core/domain/invariants.ts` (legal transitions, status parity, …), checked three ways: on demand (endpoint/MCP), an in-process periodic sweep, and a Temporal-scheduled monitor (`INVARIANT_MONITOR_SCHEDULE_MS`). Violations are Loki-queryable `invariant.violation` lines (alert routing deferred).
- **Property tests** — fast-check fuzzes the workflow transition graph against the invariant predicates.
- **Simulation harness** — the `sim` vitest project (`pnpm test:api:sim`; not in `pnpm check` or `check:all` — it runs after every develop deploy, in the post-deploy `tests` suite, `_docs/deploy.md` → "Post-deploy tests") drives the real `crWorkflow` under `@temporalio/testing` with seeded workloads; seed printed on failure.
- **Game days** — `pnpm gameday list|stage|reset`: a versioned scenario library, runnable as sims or staged live against the disposable e2e stack, with operator runbooks.
- **Chaos legibility drills** — tests that deliberately break things and assert the failure was *observable* (Loki line, flight-recorder dump, client beacon) — "no logs for a failure" is itself a test failure.

## Autonomous operator (Phase 8 + K2 v1)

- **K1 triage** — see the diagnosis table above; strictly read-only.
- **K3 regression minting** — `pnpm --filter @rogo/api regression:mint <crId> [--pr]` reconstructs a CR's event log and generates a vitest guard replaying it through the extracted production reducer (`crReducer.foldCrEvent`), so a fixed bug can't silently return.
- **K4 reliability agent** — `pnpm --filter @rogo/api reliability` drives a real CR through a live fault on the e2e stack, judges the outcome (terminal state + invariants), and can file K1-enriched GitHub issues. Hard-refuses any non-e2e target (port 4600 guard).
- **K2 operator v1 (propose-and-approve)** — `platform/features/operator/`: triage verdict → typed reversible remediation (`redrive_workflow`, `restart_session`) → **proposal only**; the default policy auto-executes nothing, a human approves or denies via `POST /api/operator/propose/:crId`, `GET /api/operator/proposals`, `POST /api/operator/proposals/:id/{approve,deny}`. Auto-execution, prod arming, and durable persistence stay deferred to the hardening plan.

## Where to dig deeper

- Plan + per-phase execution logs: `_plans/troubleshooting-implementation.md` (index), `troubleshooting-phase4-agent-debugging.md`, `-phase6-fleet-legibility.md`, `-phase7-resilience.md`, `-phase8-autonomous-operator.md`, `k2-operator.md`
- Deferred prod work: `_plans/troubleshooting-production-hardening.md`
- Code entry points: `apps/api/src/logger.ts` (spine), `apps/api/src/platform/features/{diagnostics,triage,invariants,reliability,operator}`, `apps/api/src/platform/features/mcp/diagnose-server.ts`, `apps/api/scripts/` (CLI drivers), `scripts/logs.sh`
