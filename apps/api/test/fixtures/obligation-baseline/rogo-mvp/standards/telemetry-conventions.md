---
id: std.telemetry-conventions
title: Telemetry conventions
description: How a log line, a structured event, a span, a metric and an audit fact are written in this repo, and how a dashboard or alert is added.
kind: standard
status: active
concerns: [observability, logging, audit, conventions]
activities:
  designer: >
    Use these conventions when the design's Observability section names the signals a
    change adds, so the names, fields and roads it proposes already fit.
  coder: >
    Follow them when adding any signal; a signal that takes a different road (a new
    logger, a direct Loki push, a hand-edited dashboard) is a deviation to be called out
    in the change.
  reviewer: >
    Check added signals follow these conventions; a deviation without a stated reason is a
    revise.
functionalAreas: []
paths: []
severity: advisory
delivery: summary
examples:
  good:
    - apps/api/src/logger.ts
    - apps/api/src/platform/infrastructure/otel/genai.ts
    - apps/api/src/platform/infrastructure/observability/PinoAuditEmitter.ts
    - docker/grafana/provisioning/dashboards/run-audit.json
---

## Summary

One logger, one collector, one correlation id. Logs are pino JSON lines through
`getLogger()`; key moments are named structured events; spans use the OTel helpers under
`apps/api/src/platform/infrastructure/otel`; metrics come from Tempo's generator or an exporter Prometheus scrapes;
audit facts are typed events emitted through `getAuditEmitter()`; dashboards and alerts are
provisioned files. Anything that takes another road is a deviation to name in the change.

## Conventions

1. **Log lines go through the one logger.** Every line is written with structured fields and
   a dotted event name, at the level that matches what happened.
   - The call: `getLogger().<level>({ fields }, 'dotted.event.name')`.
   - Fields are structured, never interpolated into the message.
   - `service`, `env`, `time`, `correlationId` and `requestId` are bound for you.
   - Levels: `error` for a failed operation, `warn` for a degraded one, `info` for a state
     change, `debug` for detail.
2. **Key moments have named events.** Use the session event names, and end a request,
   session or workflow with the canonical wide event, so one line tells the outcome.
   - The names are `logSessionEvent()`'s: `session.http.start|submit|cancel`, relay
     terminal/error, tool use, permission request.
   - The canonical wide event is written at the terminal of a request, session or workflow.
3. **Nothing secret is written down.** No secrets, tokens, credentials or personal data in a
   line, span attribute or fact.
   - Until production hardening lands, debug surfaces stay behind dev auth.
4. **New work hangs off the existing spans.** HTTP requests, Temporal activities and agent
   turns already have spans; a new unit of work under one of them adds attributes or a child
   span.
   - The helpers are in `apps/api/src/platform/infrastructure/otel`:
     `startInteractiveAgentSpan`, `recordAgentTurns`, `recordToolUnder`.
   - Export is OTLP/HTTP to Tempo, gated by `OTEL_ENABLED`, sampled by `OTEL_SAMPLE_RATIO`.
5. **A new metric states its cardinality.** The standard rates and the service graph come
   from Tempo, and nothing scrapes today.
   - RED per service and per customer and the service graph come from Tempo's metrics
     generator.
   - A new metric is either an exporter added as a scrape job in
     `docker/prometheus/prometheus.yml` or an app metric exposed for scraping, with a stated
     cardinality.
6. **Audit facts are typed events.** Each fact is emitted through the audit emitter with a
   type from the audit events package, and its subject carries the ids a reader joins on.
   - The call: `getAuditEmitter().emit({ type, subject, payload })`, with a type from
     `@rogo/audit-events`.
   - The subject's ids: change request, activity record, activity type, ticket, document.
   - A new fact type is a new schema file, one union member, one fixture line and a version
     bump.
7. **New labels need a cardinality decision.** Alloy lifts three labels and the rest come
   from Docker discovery.
   - Alloy lifts `level`, `correlationId` and `kind`.
   - `kind: "audit"` marks a fact.
   - No new label without a cardinality decision.
8. **Dashboards and alerts are provisioned files.** They cannot be edited in Grafana, and an
   alert rule is one number checked against a threshold.
   - JSON and YAML under `docker/grafana/provisioning/`, with `editable: false` and a
     datasource `uid` from the datasource files.
   - The Audit folder's panels read `projection.*` views as `grafana_ro`.
   - Alert rules are one SQL number, a reduce, a threshold.
9. **In a terminal, read logs with one command.** `pnpm logs` for everything; `docker logs`
   for nothing.
10. **Ports follow one numbering scheme.** Prod uses the base numbers, dev adds 10000, and e2e
    has its own block.
    - All are bound to `127.0.0.1`.
    - The table is in `_docs/environments.md`.

## Rationale

Signals that share one road share one set of tools, one retention and one correlation id.
A line, span or fact that takes its own road is the one nobody finds during the incident.
