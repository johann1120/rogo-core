---
id: rule.audit-emit-never-fails-step
title: An audit emission failure never fails the step
description: A failure to write an audit fact is logged by the emitter and never propagates into the activity, ticket, delivery or gate that emitted it.
kind: rule
status: superseded
concerns: [audit, reliability, observability]
activities:
  coder: >
    Emit facts through getAuditEmitter().emit(...), synchronously, and never wrap it in
    logic that lets an emitter error reach the caller. A new emitter implementation
    catches its own failures and logs them.
  reviewer: >
    Reject an emitter or emission site that can throw into the step, or that awaits or
    retries emission on the step's path; name the test that proves the emitter swallows
    a logger failure.
# Answered by how the code is written, which the high-level design does not say. It reaches
# the architect only through its concerns, so the architect is excluded by name; the
# detailed design still answers it.
excludeActivities: [solution_architect]
functionalAreas: []
paths: [apps/api/src]
severity: blocking
modality: must_not
evidence: name_test
delivery: inline
remedy: Catch inside the emitter, log the failure, return; keep the call site synchronous.
denyHint: An emission failure can propagate into the step; name the path.
examples:
  good:
    - apps/api/src/platform/infrastructure/observability/PinoAuditEmitter.ts
    - apps/api/test/unit/platform/audit-emitter.spec.ts
supersededBy: arch.observability-framework
---

> **Superseded 2026-11-14:** `arch.observability-framework` item 2 states it, at `[must]`.

## Statement

A failure to write an audit fact is logged by the emitter and never propagates into the
step that emitted it.

## Why

The record exists to observe the pipeline, not to gate it. An emitter that can fail a step
turns an observability outage into a pipeline outage, and a step that retries emission on
its own path changes the pipeline's timing because of the record. The emitter is
synchronous and swallows its own failures; `audit-emitter.spec.ts` proves a throwing logger
never propagates.
