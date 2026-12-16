---
id: rule.systems-default-deny
title: A system reaches only the routes that allow systems
description: A route reached by a system declares allowsSystems() and serves only the system's customer; no socket serves one.
kind: rule
status: active
concerns: [security, architecture]
activities:
  designer: >
    A system (an Auth0 machine token) reaches nothing unless a route says so. A design that
    lets a system call a route names it, says which customer it serves, and never gives a
    system a socket.
  planner: >
    A phase that lets a system call a route puts allowsSystems() first on that route and adds
    it to the allowed list in the guard spec, with a test that another customer is refused.
  coder: >
    Declare allowsSystems() on a route a system may call; pass repositories when the route
    names repositories instead of a customer, or customerOf when it is keyed by a resource. A
    system reads its own customer's work items, never another's. An operations System reaches a
    customer only by a proposal or the agent-interface routes, writing there only what policy.ts
    allows alone or a person approved. Never open a socket for a subject ending @clients.
  reviewer: >
    Attest the Statement; dispute it where the work breaks it, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Reject a route that serves a system without allowsSystems(), an allowed route that serves
    another customer, a change that takes a route out of guardSystems(), or a socket that
    accepts a machine token. Cite the file.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [work-items, middleware, systems, work-order]
paths:
  - apps/api/src/platform/features/middleware/systems.ts
  - apps/api/src/platform/features/middleware/actor.ts
  - apps/api/src/platform/features/middleware/socketJwtVerifier.ts
  - apps/api/src/server.ts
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
level: judgement
severity: blocking
modality: must
evidence: cite_file
delivery: inline
remedy: Declare allowsSystems() on the route, or leave it to the default deny.
denyHint: A system reaches a route or a socket that does not allow it; name the file.
examples:
  good:
    - apps/api/src/platform/features/middleware/systems.ts
    - apps/api/src/work-tracking/features/work-items/work-items.routes.ts
owner: platform
base: crosscutting/security
explainedIn: _docs/architecture/crosscutting.md
---

## Statement

A route the change adds or edits that a system reaches declares `allowsSystems()` and serves only
the system's own customer. Every other route the change adds or edits refuses a system, and no
socket it adds or edits serves one.

- The refusal is `SYSTEM_NOT_ALLOWED`.

An operations System is registered and of no customer. It reaches three routes, each
`allowsSystems({ operations: true })`, and every customer route refuses it:

- the ops toolset, `/api/mcp/ops`;
- the change request agent interface, `/api/change-requests/agent-interface/mcp`;
- the work item agent interface, `/api/work-items/agent-interface/mcp`.

Through that toolset:

- It proposes work items into its proposals customer: `proposes_for_customer_id`, set on the
  Systems page; `NO_PROPOSALS_CUSTOMER` while unset.
- It reads that customer's repositories by id, name and project, with their effective assignments
  (`assignments_effective`).
- It reaches nothing else of that customer; its proposals are answered by key, status and link.
- The people's proposal routes (`/api/work-item-proposals`) refuse every System.

Through an agent interface the operations System reads any customer's change requests or work
items, and changes them only as that interface's `policy.ts` decides:

- Every tool names its `customerId`.
- A call it makes alone runs at once: `mark_done` on a work item its facts prove done, and the CR
  interface's act-alone tools.
- Every other call is stored as an approval request that only a person approves, on the
  person-only `/api/agent-approvals` routes, and runs the stored call once.
- A customer's System is refused there `OPERATIONS_ONLY`, and a person `SYSTEMS_ONLY`.
- Customer Systems are unchanged.

To hold: the spec that keeps it — named in the detailed design's `verification`, under
`apps/api/test/` — exists and passes at code review.

## Why

A system files work items for one customer with a machine token. The api accepts any valid
Auth0 token, so without a default deny a new route would be open to every system the day it
lands, across customers: the refusal has to be the default, and letting one in a decision a
route states. The system's registered customer bounds its access. The independent person guard applies current grants even when a person chooses a different customer filter.

## Examples

### Do

`workItemsRouter.post('/', allowsSystems(), handler)`, and in `GET /:id` the work item read
within the `customerId` the guard checked: a bot reads its customer's work items to avoid filing
duplicates.

### Don't

Mount a router on the app after `guardSystems(buildApiRouter())`, or let
`socketJwtVerifier.ts` accept a subject ending `@clients`.
