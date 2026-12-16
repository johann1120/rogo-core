---
id: rule.actor-from-req-actor
title: Who is calling comes only from the verified actor
description: Routes read who is calling with actorOf(req); nothing but platform/features/middleware/actor.ts reads req.auth.
kind: rule
status: active
concerns: [security, architecture]
activities:
  detailed_design: >
    A route that records who did something records the actor (a person's sub, or system:<id>),
    never the token.
  planner: >
    A phase that records who did something reads actorOf(req) in its route.
  coder: >
    Use actorOf(req) and actorId(actor). Do not read req.auth.sub or req.auth.payload; the
    api's no-restricted-syntax rule refuses it.
  reviewer: >
    Attest the Statement; dispute it where the work breaks it, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Reject a read of req.auth outside platform/features/middleware/actor.ts. Cite the file.
  code_review_l2: *code-review
  code_review_l3: *code-review
# Answered by how a route reads its caller, which the high-level design does not say:
# the detailed design and the code answer it, so the architect is excluded by name.
excludeActivities: [solution_architect]
functionalAreas: [change-requests, agent-execution, work-items, systems, in-flight, middleware, work-order]
paths:
  - apps/api/src/platform/features/middleware/actor.ts
  - apps/api/src/features
  - apps/api/src/run-insights/features
  - apps/api/src/models/features
  - apps/api/src/organization/features
  - apps/api/src/dispatch/features
  - apps/api/src/work-tracking/features
  - apps/api/src/platform/features/client-events
  - apps/api/src/platform/features/debug
  - apps/api/src/platform/features/diagnostics
  - apps/api/src/platform/features/invariants
  - apps/api/src/platform/features/notifications
  - apps/api/src/platform/features/operator
  - apps/api/src/platform/features/reliability
  - apps/api/src/platform/features/settings
  - apps/api/src/platform/features/system-status
  - apps/api/src/platform/features/triage
  - apps/api/src/change-requests/features
  - apps/api/src/governance/features
  - apps/api/src/agent-execution/features
  - apps/api/src/shared/features
level: non-blocking
severity: blocking
modality: must_not
evidence: cite_file
delivery: inline
remedy: Read the actor with actorOf(req).
denyHint: A route reads the token directly; name the file.
examples:
  good:
    - apps/api/src/platform/features/middleware/actor.ts
owner: platform
---

## Statement

`platform/features/middleware/actor.ts` turns what auth verified into `req.actor`; every route the change adds
or edits reads the caller through `actorOf(req)`, and the change reads `req.auth` nowhere else.

## Why

In stored mode, a verified person also has a Core person ID for grant decisions and audit facts. Existing authorship fields retain the token subject.

The Auth0 middleware sets `req.auth = { header, payload, token }`, and every route read
`req.auth.sub`, which only the dev bypass and the test middleware set: in production every
"who" was null, the work items' `createdBy` included. Reading it once, in one place, makes it
right everywhere and lets a system actor (chunk 11) arrive through the same field.

## Examples

### Do

`started_by: actorId(actorOf(req))`.

### Don't

`(req as { auth?: { sub?: string } }).auth?.sub`.
