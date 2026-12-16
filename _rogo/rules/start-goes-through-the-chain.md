---
id: rule.start-goes-through-the-chain
title: A draft with a work item starts only through its chain
description: Every start of a draft that has a work item goes through WorkItemChangeRequests.startLinked, so its turn is checked and its notes are carried.
kind: rule
status: active
concerns: [architecture, process]
activities:
  detailed_design: >
    A new way to start a draft calls WorkItemChangeRequests.startLinked (or a route that
    does), never ChangeRequestGateway.start for a draft with a work item.
  solution_architect: >
    A new way to start a draft goes through the work-item chain's start, never a bare
    change-request start for a draft with a work item. Name the component that starts it; the
    call itself is the detailed design's.
  planner: >
    A phase that adds a start button or an unattended start routes it through startLinked.
  coder: >
    Start a linked draft with startLinked(id, { by, anyway? }); only a draft with no work item
    goes to the gateway directly.
  reviewer: >
    Attest the Statement; dispute it where the work breaks it, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Reject a start of a draft with a work item that calls ChangeRequestGateway.start or
    startChangeRequest directly. Cite the file.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [work-order, dispatcher, cr-intake]
paths:
  - apps/api/src/work-tracking/core/work-items/start-linked.ts
  - apps/api/src/change-requests/features/change-requests.routes.ts
  - apps/api/src/change-requests/core/cr-intake/IntakeService.ts
  - apps/api/src/dispatch/core/act.ts
level: judgement
severity: blocking
modality: must
evidence: cite_file
delivery: inline
remedy: Call WorkItemChangeRequests.startLinked.
denyHint: A linked draft is started around the chain; name the call.
examples:
  good:
    - apps/api/src/work-tracking/core/work-items/start-linked.ts
owner: platform
---

## Statement

The change starts a draft that has a work item only through `WorkItemChangeRequests.startLinked`.
Approving an Epic's plan starts none of its change requests: the Dispatcher or a person starts
each, so overlapping ones in one wave wait like any others; approving a single change request
starts it, as the person's start.

To hold: the spec that keeps it — named in the detailed design's `verification`, under
`apps/api/test/` — exists and passes at code review.

## Why

`startLinked` is where a draft's readiness is checked and where what it comes after — the
notes and what each predecessor changed — is built and handed to the start, which writes it
into `requirements.md`. A start that skips it starts a draft whose turn has not come, or
starts it without the note the person wrote for it.

## Examples

### Do

The old `POST /api/change-requests/:id/start` delegating to `startLinked` for a linked draft.

### Don't

`getChangeRequestGateway().start(id, { by })` for a change request of an Epic.
