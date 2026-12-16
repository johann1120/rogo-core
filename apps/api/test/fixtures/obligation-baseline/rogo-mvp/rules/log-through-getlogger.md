---
id: rule.log-through-getlogger
title: Every log line goes through the correlation-bound logger
description: The api and worker log only through getLogger(), and audit lines only through getAuditLogger(); the base pino instance is used nowhere else.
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
---

## Statement

Every log line the api or worker writes goes through `getLogger()`, and every audit line
through `getAuditLogger()`, with the base pino instance called from nowhere else.

## Why

`getLogger()` binds the correlation id and request id from AsyncLocalStorage; a line written
past it has no correlation id, so `pnpm logs corr` and Grafana's trace link cannot find it,
and the change becomes invisible during the incident it caused. The audit child logger is
the one sanctioned exception, kept unbound on purpose so the envelope's own `correlationId`
is not written twice on one line.

## Examples

### Do

`getLogger().info({ ticketId }, 'ticket.opened')` — correlated, structured, routable.

### Don't

`baseLogger.info(...)`, `pino().info(...)`, `console.log(...)` in runtime code.
