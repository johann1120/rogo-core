---
id: rule.dispatcher-acts-only-on-its-list
title: The Dispatcher acts alone only on its list
description: dispatch/core writes only through startLinked, DispatcherControl (pause, resume, release, design redo), ParkResumer (an interrupted park) and its own store; a new action is listed first.
kind: rule
status: active
concerns: [architecture, process, boundaries]
activities:
  designer: >
    A design that wants the Dispatcher to do something without a person adds that action to
    the list in dispatch/core/act.ts and to arch.work-chains-and-dispatcher first, with its
    conditions and its log. Anything not on the list is a suggestion a person acts on.
  planner: >
    A phase that changes what the Dispatcher does alone changes act.ts, the architecture
    document and this rule together, and adds a test that each condition refuses.
  coder: >
    Write from dispatch/core only through WorkItemChangeRequests.startLinked, DispatcherControl's
    pause and resume (overlap), release and design redo (a change request at its stop point),
    ParkResumer's Resume of an interrupted park (recorded before it is sent) — each under
    act.ts's conditions — and the Dispatcher's own store. Build every other finding as a
    suggestion (suggestions.ts).
  reviewer: >
    Reject any other write from dispatch/core — a port call that changes work, a signal to a
    workflow other than DispatcherControl's pause, resume, release and design redo and
    ParkResumer's Resume of an interrupted park, a direct Prisma write outside its store — and
    any new unattended action that is not on the list in act.ts and the architecture document.
    Cite the file.
functionalAreas: [dispatch]
paths:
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
  - apps/api/src/dispatch/core/release-hold.ts
  - apps/api/src/change-requests/core/pipeline/release-change-request.ts
severity: blocking
modality: must_not
evidence: cite_file
delivery: inline
remedy: Make it a suggestion the report carries, or add it to act.ts and the architecture document with its conditions and log.
denyHint: The Dispatcher changes work outside its one list; name the call.
examples:
  good:
    - apps/api/src/dispatch/core/act.ts
owner: platform
---

## Statement

The Dispatcher's core, `dispatch/core/`, changes work only by the actions below, and writes only
its own store (_plans/mvp-rework/10-cr-orchestration.md).

- **Start**: `startLinked`, to start a draft whose turn has come and that the overlap hold does
  not hold, under the conditions in `act.ts`.
- **Pause and resume**: `DispatcherControl`'s pause and resume. It pauses the later-started of two
  running change requests that came to overlap. It resumes only what it paused itself, once
  released — and, if what landed meanwhile made it out of date, once that is judged unaffected or
  a person's redo moved its basis.
- **Resume an interrupted park**: `ParkResumer`'s Resume, of a change request parked because its
  step was interrupted (a worker restart). At most `DISPATCH_MAX_INTERRUPT_RESUMES` times per
  step, recorded before it is sent. Never a park a person paused, and never a park whose step
  failed.
- **Release**: `DispatcherControl`'s release, of a change request waiting at its stop point, into
  implementation. Only once its design is current, nothing implementing holds it and its
  repository is under its implementation cap.
- **Design redo**: `DispatcherControl`'s design redo, of the high-level or the detailed design of
  a change request waiting at its stop point, when what landed made it out of date. Once per
  landed head, within `dispatcher.maxRedosPerChangeRequest`.

Being out of date never holds a draft's start: it starts fresh.

Every other finding is a suggestion: a redo of anything else, an order, a permission to run
together, and the pause and the release themselves while the Dispatcher is switched off.

## Why

Starting work unattended is the point and the risk (operator decision 2). One list, off by
default, capped, claimed and logged, keeps what the Dispatcher can do visible in one file and
one document; a second action added quietly would be work nobody asked for. The pause joined
the list on purpose (_plans/functional-areas/functional-area-hierarchy.md, 1.10): overlap that
appears mid-run is enforced, through a port that never releases a park, and every condition
that refuses it is tested (`apps/api/test/unit/dispatch/dispatch-hold.spec.ts`,
`apps/api/test/unit/dispatch/dispatch-act.spec.ts`). So did the resume of an interrupted park
(_plans/mvp-rework/01-session-resume.md, Decision 8): a worker restart is no failure of the step,
so its retry is not a person's decision, while every other park's still is; each condition that
refuses it is tested (`apps/api/test/unit/dispatch/act-interrupted.spec.ts`).

## Examples

### Do

A new finding with a `redo` suggestion that opens the redo dialog filled in.

### Don't

The Dispatcher sending `redoFromStep` for anything but a waiting change request's design (an
implementing one, the plan, the brief), releasing one whose design is not current, cancelling a
draft, starting a draft whose predecessor
ended or that overlapping started work holds, granting a permission itself, resuming a change
request a person paused, resuming one it paused while what landed waits for its redo, or
resuming a park whose step failed (any park but an interrupted one), or one past its bound.
