---
id: arch.observability-framework
title: The observability framework, the run record and its audit
description: The roads logs, traces, metrics and audit facts take out of the system, and the boundaries every change to them keeps.
kind: architecture
status: active
concerns: [observability, logging, audit, architecture, boundaries]
activities:
  detailed_design: >
    Design against this structure: the change's signals take the existing roads, never a new
    one. Cite the Constraints your design touches, and say in the design's Observability section
    how a failure of the change will be seen; which signals carry it, with their names and
    fields, is the code's.
  planner: >
    A phase that adds or changes a signal, an Alloy rule, a dashboard, an alert or an audit
    fact names it in its steps, and a phase that touches `packages/audit-events` includes
    the fixture and version bump steps.
  coder: >
    Follow the Constraints. Log through getLogger(), emit facts through emitAudit() or
    getAuditEmitter(), add spans with the helpers in apps/api/src/platform/infrastructure/otel,
    keep Alloy's labels and project filter, keep metric labels bounded, and let Grafana read
    Rogo's database only through the run audit's views in `run_insights`.
  reviewer: >
    Attest each Constraint by its id; dispute one the work breaks, citing the place — a design
    section, a plan step or a file. On a design, check its Observability section says how a
    failure of the change will be seen.
  code_review_l1: &code-review >
    Check the change keeps every Constraint; a breach of one is a rejection, cite the file.
    Check a fixture under packages/audit-events was added, not edited. A docker/alloy change
    names `alloy validate` and a `pnpm logs corr <id>` check on local as its proof.
  code_review_l2: *code-review
  code_review_l3: *code-review
# The high-level design names no files: what this document asks of a design is the
# detailed design's (`detailed_design:`), the rest is judged against the diff (`coder:`, the
# code review keys). The architect's concerns overlap it, so it is excluded by name.
excludeActivities: [solution_architect]
functionalAreas: []
paths: []
severity: advisory
delivery: summary
examples:
  good:
    - docker/alloy/base.alloy
    - apps/api/src/logger.ts
    - apps/api/src/platform/core/ports/AuditEmitter.port.ts
    - apps/api/src/change-requests/core/ports/ActivityMetrics.port.ts
    - packages/audit-events/src/index.ts
owner: platform
explainedIn: _docs/observability-framework.md
---

## Summary

Two things share one stack. The **observability stack** is Grafana's LGTM stack with Alloy
as the collector: pino writes JSON lines to stdout, Alloy scrapes the containers of its own
compose project and pushes them to Loki; the api and worker export OpenTelemetry spans
straight to Tempo; Prometheus holds the RED metrics and service graph Tempo's metrics generator
writes, and scrapes the worker's and api's own metrics; Grafana reads all four. One correlation
id, minted by the browser, rides through every hop and is a Loki label, a trace link and a
field on every audit fact. The e2e stack runs none of it.

What the pipeline did is kept in the **run record**: one immutable record per change request's
run, sealed when it ends (`arch.run-record-and-analysis`). The **run audit** runs the current
check set over every sealed record and keeps the results as derived data that Grafana reads
and alerts on (`arch.run-audit`). How a line is written is `rule.log-through-getlogger` and
`std.telemetry-conventions`; how it all works is `_docs/observability-framework.md`.

## Constraints

1. [code] **Every log line uses the shared loggers.** Each ordinary and audit log line the change
   adds goes through its own getter, as `rule.log-through-getlogger` states. The change adds no
   logger of its own and no `console` call.
   - Log lines: `getLogger()`.
   - Audit lines: `getAuditLogger()`, reached only through the audit emitter.
   - That no other api runtime code logs past them is `pnpm lint`'s check (below).
2. [must] **Audit facts go through the one emitter.** They are emitted only with a type the
   package declares. An emitter failure is logged and never fails the step.
   - The emitter: `emitAudit()` or `getAuditEmitter().emit()`
     (`apps/api/src/platform/core/ports/AuditEmitter.port.ts`), synchronous, never awaited or
     retried on the step's path.
   - A failure is logged `audit.emit.failed`; `apps/api/test/unit/platform/audit-emitter.spec.ts`
     proves a throwing emitter never propagates.
3. **The audit contract only grows.** A change to an event adds a fixture line beside the
   existing ones and bumps the package version. Facts leave the pipeline only as log lines on
   stdout.
   - The contract is `packages/audit-events`.
   - Fixtures are never edited or deleted: `rule.audit-fixture-append-only`.
4. [must] **Log labels are a fixed, low-cardinality set.** Alloy keeps every label the tools
   query and adds no high-cardinality label without a decision.
   - The labels: `stack`, `service`, `container`, `project`, `level`, `correlationId` and `kind`.
   - `scripts/logs.sh` and every Grafana query select on them; dropping one makes them go quiet.
   - `changeRequestId`, `activityRecordId` and `workItemId` are structured metadata, never
     labels (`docker/alloy/base.alloy`).
5. **Grafana reads only the run audit's views.** It reads Rogo's database only as its own role,
   through those views.
   - The role is `grafana_rogo_ro`.
   - The views are the run audit's views in `run_insights`.
   - Rule: `rule.grafana-reads-run-audit-only`.
6. [code] **The app exports its own traces.** Traces are exported directly by the app over
   OTLP/HTTP; there is no trace collector to configure. New spans use the shared helpers.
   - The helpers are in `apps/api/src/platform/infrastructure/otel`.
7. [code] **Grafana is configured from files, never the UI.** Datasources, dashboards and alert
   rules are provisioned and not editable. Nothing is changed in the UI.
   - They are provisioned from `docker/grafana/provisioning/`; develop's datasource and alerts
     from `docker/grafana/develop/`, through `docker-compose.develop-logs.yml`.
   - Each is provisioned with `editable: false`.
8. **Retention is set per stack.** Logs and traces are kept equally long in Loki and Tempo,
   always. The run record is kept, and purged only through its own function.
   - 30 days on prod.
   - 72 h on local; develop has no Loki or Tempo of its own and uses local's.
   - The e2e stack runs no Loki or Tempo.
9. [must] **Alloy reads only its own stack's containers.** Each discovery block selects one
   compose project. A change never widens one past it.
   - `base.alloy`: `com.docker.compose.project=$COMPOSE_PROJECT`.
   - `box.alloy`: the box's own `rogo-box` project; `develop.alloy`: develop's, on local's
     Alloy only.
   - Proof of a `docker/alloy` change: `alloy validate`, then `pnpm logs corr <id>` on local.
10. [code] [must] **A line takes the run's ids from its frame.** A line about a change request
    runs in that request's frame, or logs through its CR logger. The change adds the id by hand
    only where no frame can carry it.
    - The frame: `withRunContext({ changeRequestId })` (`apps/api/src/run-context.ts`).
    - The CR logger: `crLogger(changeRequestId, extra?)` (`apps/api/src/logger.ts`).
    - An id added by hand is named `changeRequestId`, never `crId` (lint, below).
11. [code] [must] **Metric labels are bounded values.** A Prometheus label never carries a
    change request, agent, operation or pass id. Those questions are answered from Postgres
    and the logs.
    - The activity counters' labels: `activity_type`, `harness`, `provider`, `model`, `status`
      (`apps/api/src/change-requests/core/ports/ActivityMetrics.port.ts`).
    - Runtime metrics label fixed source and pool roles only.
12. [code] [must] **Failure evidence is kept whatever capture says.** A failure decided on
    output logs and stores that output as its evidence. `CAPTURE_AGENT_CONTENT` never turns it
    off.
    - The evidence: `failureEvidence()` (`apps/api/src/shared/core/domain/failure-evidence.ts`),
      bounded and secret-scrubbed.
    - `CAPTURE_AGENT_CONTENT` governs only the content kept from runs that succeed.

## Enforced by the gate

`pnpm lint` (`eslint.config.js`) already refuses these in api code, so they are not numbered:

- **A logged failure keeps its stack** — `no-restricted-syntax` refuses a logger call whose
  `err`, `error`, `reason` or `detail` is `x.message`, `x?.message`, `String(x)` or
  `x instanceof Error ? x.message : …`. Under `temporal/workflows/` the same shapes are refused
  and the fix is `...describeTemporalFailure(error)`. The frozen folders are exempt.
- **No catch is silent** — `rogo/no-silent-catch` (`eslint-rules/no-silent-catch.js`): a
  `catch`, a `.catch` handler or a `.then` rejection handler logs, rethrows, carries the error on
  or calls `absentOn`; an opt-out is `// silent-catch-ok: <reason>`. Api runtime code; tests,
  fakes and the frozen folders are out of scope.
- **No `crId` on a log line** — `no-restricted-syntax` refuses a logged `crId` property.
- **No logger of its own** — `no-restricted-syntax` refuses a value import of `pino` outside
  `logger.ts`, and `no-console` refuses `console` outside `logger.ts` and `env.ts`.

## Rationale

The run record is the single source of truth for what a run did (operator, 2026-10-04): one
record, sealed and immutable, read by one service, instead of a second audit record kept beside
it from log facts. The audit over it is derived and rebuilt when the checks change. One
collector and one correlation id keep the operator's view on the same evidence. Provisioned
dashboards and a frozen fixture contract make both reproducible from the repo alone.
