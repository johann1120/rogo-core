---
id: rule.people-default-deny
title: A person needs a permission at every place an operation touches
description: Core declares each operation, checks the person's current grants and scopes reads and delivery to authorized resources.
kind: rule
status: active
concerns: [security, architecture]
activities:
  designer: >
    Identify the permission and the owner of each resource. Include linked resources, queries, tools and live updates.
  planner: >
    Pair each allowed operation with an outside or insufficient grant and a test for a grant removed between calls.
  coder: >
    Declare the route in route-access.ts. Use the shared grant decision and subject resolvers. Pass the Viewer to every check, list and search. Check the command behind an approval before claiming it.
  reviewer: >
    Verify the permission, scope and refusal cases against the design and tests. Cite any path around the checks.
  code_review_l1: &review >
    Cite the guard and the test for each affected entry path. Reject a missing declaration, an unscoped query, a caller kept in an ambient context or a decision reused after revocation.
  code_review_l2: *review
  code_review_l3: *review
functionalAreas: [people-and-grants, middleware, agent-toolsets, tenant, sign-in]
paths:
  - apps/api/src/features
  - apps/api/src/server.ts
  - apps/api/src/shared/infrastructure/events/realtime
  - apps/api/src/agent-execution/core/conversations
severity: blocking
modality: must
evidence: cite_file
delivery: inline
remedy: Declare the permission and check every named resource before reading or changing it.
examples:
  good:
    - apps/api/src/platform/features/middleware/people.ts
    - apps/api/src/shared/core/domain/access-scope.ts
    - apps/api/src/shared/infrastructure/events/realtime/room-access.ts
    - apps/api/test/integration/person-boundaries.int.spec.ts
    - apps/api/test/integration/conversation-reopen-access.int.spec.ts
owner: organization
base: crosscutting/security
explainedIn: _docs/architecture/crosscutting.md
---

## Statement

Every person-facing operation declares a permission. The guard checks current grants on the
actual subject and linked objects before an effect. Who is looking is a `Viewer` passed as an
argument to every check, list and search; no module keeps the caller in an ambient context. A
list applies the viewer's permitted places in the query. A resource's place is resolved the same
for every caller. Live delivery rechecks the recipient through `RecipientAccess`, for every room.
Rogo's own background work reads as `Viewer.rogo(reason)`. A missing declaration or failed lookup
denies access.

## Why

A customer selector can change between requests. A socket can remain open after revocation.
Work can outlive the call that started it: a chat re-opened after a 202, its tool calls, a live
delivery. The stored grant defines what the caller can reach in each case.

## Examples

### Do

Resolve the project of each linked request and check the permission of the stored command
before claiming an approval. Take the viewer from the caller: `viewerOf(res)` in a route, the
third argument of a tool row, `sessionViewer(sub)` in a conversation. Filter a read by
`viewer.restrictedTo(permission)`. Exercise both the allowed and refused calls in the
integration suite, and a call made after the request that started it ended.

### Don't

Treat a matching customer, a visible parent ID or a previous room join as permission for a project.
Read who is calling from `AsyncLocalStorage`: `rogo/no-ambient-access` refuses it.
