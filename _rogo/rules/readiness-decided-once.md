---
id: rule.readiness-decided-once
title: A draft's turn is decided once
description: A draft's turn from the chain is decided only in work-tracking/core/work-items/readiness.ts; nothing derives it again. The overlap hold is a separate fact (dispatch/core/overlap/hold.ts).
kind: rule
status: active
concerns: [architecture, boundaries]
activities:
  detailed_design: >
    Read a draft's turn from the api (the pane's route, WorkItemsInFlight.links, the
    Dispatcher's WorkInFlight); never design a second place that works it out.
  solution_architect: >
    A component that shows or acts on a draft's turn reads it from the api, where it is decided
    once; never design a second place that works it out. Which route or port it reads is the
    detailed design's.
  planner: >
    A phase that changes what a draft waits on changes readiness.ts and the chain loader
    (chain.ts), and nothing that reads their answer.
  coder: >
    Read `readiness` from the link or the wire. Do not look up what a draft comes after and
    decide ready, waits or ended yourself, on the api or the web.
  reviewer: >
    Attest the Statement; dispute it where the work breaks it, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Reject code outside work-tracking/core/work-items/readiness.ts that decides a draft's turn
    from what it comes after — a status check over predecessors, a web helper that falls back to
    ready. Cite the file.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [dispatch, cr-page, redo, work-order]
paths:
  - apps/api/src/work-tracking/core/work-items/readiness.ts
  - apps/web/src/change-requests/components/ChangeRequestPicker.spec.tsx
  - apps/web/src/change-requests/components/ChangeRequestPicker.tsx
  - apps/web/src/change-requests/components/ChangeRequestRef.tsx
  - apps/web/src/change-requests/components/ChangeRequestsSection.spec.tsx
  - apps/web/src/change-requests/components/ChangeRequestsSection.tsx
  - apps/web/src/change-requests/components/ComesAfter.spec.tsx
  - apps/web/src/change-requests/components/ComesAfter.tsx
  - apps/web/src/change-requests/components/CrStateIcon.tsx
  - apps/web/src/change-requests/components/OrderDialog.spec.tsx
  - apps/web/src/change-requests/components/OrderDialog.tsx
  - apps/web/src/change-requests/components/RedoDialog.spec.tsx
  - apps/web/src/change-requests/components/RedoDialog.tsx
  - apps/web/src/change-requests/components/RedoPreview.spec.tsx
  - apps/web/src/change-requests/components/RedoPreview.tsx
  - apps/web/src/change-requests/components/__fixtures__
  - apps/api/src/dispatch/core/DispatchService.ts
  - apps/api/src/dispatch/core/_rogo
  - apps/api/src/dispatch/core/act.ts
  - apps/api/src/dispatch/core/admission.ts
  - apps/api/src/dispatch/core/facts
  - apps/api/src/dispatch/core/overlap
  - apps/api/src/dispatch/core/design-currency
  - apps/api/src/dispatch/core/loop.ts
  - apps/api/src/dispatch/core/ports/DispatchStore.port.ts
  - apps/api/src/dispatch/core/ports/__fakes__
  - apps/api/src/dispatch/core/report.ts
  - apps/api/src/dispatch/core/rules
  - apps/api/src/dispatch/core/suggestions.ts
level: judgement
severity: blocking
modality: must_not
evidence: cite_file
delivery: inline
remedy: Read the readiness the api decided (the link's `readiness`, the wire's).
denyHint: A draft's turn is worked out a second time; name the file.
examples:
  good:
    - apps/api/src/work-tracking/core/work-items/readiness.ts
owner: platform
---

## Statement

The change decides a draft's turn from the chain — what it comes after — only by calling
`readinessOf` in `work-tracking/core/work-items/readiness.ts`, whose answer the pane, the Dashboard and
the Dispatcher read. Whether overlapping started work holds it is another fact (`held`,
`waitsFor`), which the change decides only in `dispatch/core/overlap/hold.ts`; the change never feeds
it into readiness, and never makes readiness read it.

To hold: the spec that keeps it — named in the detailed design's `verification`, under
`apps/api/test/` — exists and passes at code review.

## Why

Before stage 4 the web re-derived it from the work item's own change requests and fell back
to "ready" when a predecessor was outside the work item, so a draft waiting on another work
item's change request showed as ready. One derivation cannot disagree with itself.

## Examples

### Do

`ChangeRequestsSection` reading `entry.readiness`.

### Don't

A helper that looks up the `after` ids among the summaries it has and says ready when one is
missing.
