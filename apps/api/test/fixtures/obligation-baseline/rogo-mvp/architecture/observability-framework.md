---
id: arch.observability-framework
title: The observability framework, the run record and its audit
description: How logs, traces, metrics and audit facts leave the system, where they land, how a run's record is audited and read, and the boundaries every change keeps.
kind: architecture
status: active
concerns: [observability, logging, audit, architecture, boundaries]
activities:
  designer: >
    Design against this structure: new signals go through the existing roads (pino to
    stdout, OTel spans to Tempo, audit facts through the emitter), never a new one. Cite the
    Constraints your design touches, and say in the design's Observability section which
    signals it adds.
  planner: >
    A phase that adds or changes a signal, an Alloy rule, a dashboard, an alert or an audit
    fact names it in its steps, and a phase that touches `packages/audit-events` includes
    the fixture and version bump steps.
  coder: >
    Follow the Constraints. Log through getLogger(), emit facts through getAuditEmitter(),
    add spans with the helpers in apps/api/src/platform/infrastructure/otel, keep Alloy's labels, and let Grafana read
    Rogo's database only through the run audit's views in `run_insights`.
  reviewer: >
    Check the change keeps every Constraint; a breach of one is a rejection, cite the file.
    Check a design's Observability section names the signals the change adds. Check a
    fixture under packages/audit-events was added, not edited.
functionalAreas: []
paths: []
severity: advisory
delivery: summary
examples:
  good:
    - docker/alloy/base.alloy
    - apps/api/src/logger.ts
    - apps/api/src/platform/infrastructure/observability/PinoAuditEmitter.ts
    - packages/audit-events/src/index.ts
owner: platform
---

## Summary

Two things share one stack. The **observability stack** is Grafana's LGTM stack with Alloy
as the collector: pino writes JSON lines to stdout, Alloy scrapes every container in the
compose project and pushes them to Loki; the api and worker export OpenTelemetry spans
straight to Tempo; Tempo's metrics generator remote-writes RED metrics and the service graph
into Prometheus; Grafana reads all four. One correlation id, minted by the browser, rides
through every hop and is a Loki label, a trace link and a field on every audit fact.

What the pipeline did is kept in the **run record**: one immutable record per change request's
run, sealed when it ends (`arch.run-record-and-analysis`). The **run audit** runs the standard
rule checks over every sealed record and keeps the results as derived data that Grafana reads
and alerts on (`arch.run-audit`). Observability shows what the system is doing; the record
shows what it did. The full description is `_docs/observability-framework.md`.

## Constraints

1. **Every log line uses the shared loggers.** Ordinary and audit log lines each go through their
   own getter. The base logger is used nowhere else.
   - Log lines: `getLogger()`.
   - Audit lines: `getAuditLogger()`.
   - The base pino instance is used nowhere else.
2. **Audit facts go through the one emitter.** They are emitted only with a type the package
   declares. An emitter failure is logged and never fails the step.
   - The emitter is `getAuditEmitter()`.
3. **The audit contract only grows.** A change to an event adds a fixture line beside the
   existing ones and bumps the package version. Facts leave the pipeline only as log lines on
   stdout.
   - The contract is `packages/audit-events`.
   - Fixtures are never edited or deleted.
4. **Log labels are a fixed, low-cardinality set.** Alloy keeps a fixed set of labels. No new
   high-cardinality label is added without a decision.
   - The labels: `stack`, `service`, `container`, `project`, `level`, `correlationId` and `kind`.
   - `changeRequestId` is not a label.
5. **Grafana reads only the run audit's views.** It reads Rogo's database only as its own role,
   through those views.
   - The role is `grafana_rogo_ro`.
   - The views are the run audit's views in `run_insights`.
   - Rule: `rule.grafana-reads-run-audit-only`.
6. **The app exports its own traces.** Traces are exported directly by the app over OTLP/HTTP;
   there is no trace collector to configure. New spans use the shared helpers.
   - The helpers are in `apps/api/src/platform/infrastructure/otel`.
7. **Grafana is configured from files, never the UI.** Datasources, dashboards and alert rules
   are provisioned and not editable. Nothing is changed in the UI.
   - They are provisioned from `docker/grafana/provisioning/`.
   - Each is provisioned with `editable: false`.
8. **Retention is set per stack.** Logs and traces are kept equally long in Loki and Tempo,
   always. The run record is kept, and purged only through its own function.
   - 30 days on prod.
   - 72 h on local, develop and e2e.

## Details

Where the code is — the platform domain owns the stack's code, run-insights the run record and
its audit; logger and tracing are composition-root files:

| Concern | Path |
|---|---|
| Logger, correlation store, audit child logger | `apps/api/src/logger.ts` |
| OpenTelemetry setup and exporters | `apps/api/src/tracing.ts` |
| Span helpers: HTTP, Temporal interceptors, GenAI agent turns, customer context | `apps/api/src/platform/infrastructure/otel/` |
| Audit emitter, flight recorder, CR capsule | `apps/api/src/platform/infrastructure/observability/` |
| Audit emission points | `apps/api/src/shared/infrastructure/temporal/auditInterceptor.ts`, `apps/api/src/agent-execution/infrastructure/data/prisma/PrismaInteractiveTicketService.ts`, `apps/api/src/governance/core/document-driven-governance/resolve.ts`, `apps/api/src/change-requests/core/structured-contract/engine.ts` |
| The audit contract | `packages/audit-events/` (fixtures under `test/fixtures/v1/`) |
| Alloy | `docker/alloy/base.alloy` (every stack), `docker/alloy/develop.alloy` + `docker-compose.develop-logs.yml` (local, for develop) |
| Loki, Tempo, Prometheus configs | `docker/loki/`, `docker/tempo/`, `docker/prometheus/` |
| Grafana datasources, dashboards, alerts | `docker/grafana/provisioning/{datasources,dashboards,alerting}/` |
| Terminal access | `scripts/logs.sh` (`pnpm logs`) |
| The run record, its analysis and its audit | `apps/api/src/run-insights/core/run-record/`, `run-insights/core/run-analysis/`, `run-insights/core/run-audit/` |

The four flows, in one line each: logs are pino → stdout → Alloy → Loki; traces are
app → OTLP/HTTP → Tempo; metrics are Tempo → remote-write → Prometheus; audit facts are pino
(`kind: "audit"`) → stdout → Alloy → Loki. A run's record is sealed by the api and audited by
it; Grafana's Audit folder reads the run audit's views in `run_insights`.

The six audit facts: `activity.started`, `activity.finished`, `ticket.opened`,
`ticket.resolved`, `documents.delivered`, `gate.decided`. Every fact carries `eventId`,
`occurredAt`, `subject` (change request, activity record, activity type, ticket, document),
`correlationId`, `traceId`, `spanId`, `source`.

## Rationale

The run record is the single source of truth for what a run did (operator, 2026-10-04): one
record, sealed and immutable, read by one service, instead of a second audit record kept beside
it from log facts. The audit over it is derived and rebuilt when the checks change. One
collector and one correlation id keep the operator's view on the same evidence. Provisioned
dashboards and a frozen fixture contract make both reproducible from the repo alone.
