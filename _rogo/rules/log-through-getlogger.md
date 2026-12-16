---
id: rule.log-through-getlogger
title: Every log line goes through the correlation-bound logger
description: Every log line a change adds to the api or worker goes through getLogger(), and every audit fact through getAuditEmitter(); the change adds no pino instance and no console call.
kind: rule
status: active
concerns: [logging, observability]
activities:
  coder: >
    Log with getLogger() from apps/api/src/logger.ts, never with the base pino instance
    or console. Audit facts go through getAuditEmitter(), which is the only sanctioned
    user of getAuditLogger().
  reviewer: >
    Reject a change that logs through the base logger, a new pino() instance, or console
    in runtime code; cite the file. A line without the correlation id is the symptom.
# Answered by how the code is written, which the high-level design does not say. It reaches
# the architect only through its concerns, so the architect is excluded by name; the
# detailed design still answers it.
excludeActivities: [solution_architect]
functionalAreas: []
paths: [apps/api/src]
severity: blocking
modality: must
evidence: cite_file
delivery: inline
remedy: Replace the call with getLogger() (or, for an audit fact, getAuditEmitter()).
denyHint: A runtime log call bypasses getLogger(); name the file and line.
examples:
  good: [apps/api/src/logger.ts]
base: crosscutting/errors-and-logging
explainedIn: _docs/observability-framework.md
---

## Statement

Every log line the change adds to the api or worker goes through `getLogger()`, and every audit
fact it adds through `getAuditEmitter()`; the change adds no `pino()` instance and no `console`
call in runtime code.

## Why

`getLogger()` binds the correlation id and request id from AsyncLocalStorage; a line written
past it has no correlation id, so `pnpm logs corr` and Grafana's trace link cannot find it,
and the change becomes invisible during the incident it caused. The audit child logger is
the one sanctioned exception, kept unbound on purpose so the envelope's own `correlationId`
is not written twice on one line.

That nothing else in `apps/api/src` runtime code logs past `getLogger()` is the lint's job, not
this rule's: `eslint.config.js` refuses a value import of `pino` and any `console` call there
(`logger.ts` and, for `console`, `env.ts` exempt), so a change answers only for its own lines.

## Examples

### Do

`getLogger().info({ ticketId }, 'ticket.opened')` — correlated, structured, routable.

### Don't

`baseLogger.info(...)`, `pino().info(...)`, `console.log(...)` in runtime code.
