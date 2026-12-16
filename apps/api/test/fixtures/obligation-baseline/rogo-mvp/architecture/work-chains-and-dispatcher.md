---
id: arch.work-chains-and-dispatcher
title: Work chains and the Dispatcher — the order of work, what it was written against, and who starts it
description: How a change request comes after another, how its turn is decided and what its start carries, what "out of date" means, and what the Dispatcher reports and may do alone.
kind: architecture
status: active
concerns: [architecture, boundaries, process, dependencies]
activities:
  designer: >
    Decide a draft's turn only in work-tracking/core/work-items/readiness.ts, whether work waits for
    overlapping started work only in dispatch/core/overlap/hold.ts, and start a draft with a work
    item only through WorkItemChangeRequests.startLinked. A design that needs the Dispatcher
    to do something alone adds it to the one list in dispatch/core/act.ts and to the
    Constraints below first; everything else it says is a suggestion a person acts on. Cite
    the Constraints your design touches.
  planner: >
    Keep the order's one table and readiness's one module: a phase that reads what a change
    request comes after reads change_request_order through the work items store, never a
    copy. A phase that adds a finding adds one rule module under dispatch/core/rules/ and its
    words on the web, nothing else.
  coder: >
    Follow the Constraints. Read who is calling from actorOf(req); record a start's actor as
    started_by through the claim; let findings be derived on read and store only judgements,
    dismissals, the switch and the log. Import into dispatch/core only the ports its depcruise
    rule names.
  reviewer: >
    Check the change keeps every Constraint; a breach is a rejection, cite the file. A second
    derivation of a draft's turn or of the overlap hold, a start of a linked draft that skips
    startLinked, a new unattended write from dispatch/core, or a read of req.auth in a route
    are each a rejection on their own.
functionalAreas:
  - work-tracking
  - dispatch
  - overlap
  - design-currency
  - base-conflicts
  - organization
  - middleware
  - pipeline-view
  - cr-intake
paths:
  - apps/api/src/work-tracking/core/work-items
  - apps/api/src/dispatch/core/DispatchService.ts
  - apps/api/src/dispatch/core/_rogo
  - apps/api/src/dispatch/core/act.ts
  - apps/api/src/dispatch/core/admission.ts
  - apps/api/src/dispatch/core/capabilities
  - apps/api/src/dispatch/core/facts
  - apps/api/src/dispatch/core/overlap
  - apps/api/src/dispatch/core/design-currency
  - apps/api/src/dispatch/core/loop.ts
  - apps/api/src/dispatch/core/ports/CapabilityMap.port.ts
  - apps/api/src/dispatch/core/ports/DispatchStore.port.ts
  - apps/api/src/dispatch/core/ports/DispatcherControl.port.ts
  - apps/api/src/dispatch/core/ports/WorkInFlight.port.ts
  - apps/api/src/dispatch/core/ports/__fakes__
  - apps/api/src/dispatch/core/report.ts
  - apps/api/src/dispatch/core/rules
  - apps/api/src/dispatch/core/suggestions.ts
  - apps/api/src/change-requests/core/pipeline/start-change-request.ts
  - apps/api/src/change-requests/core/pipeline/release-change-request.ts
  - apps/api/src/change-requests/infrastructure/temporal/workflows/stop-point.ts
  - apps/api/src/change-requests/core/pipeline/carried-section.ts
  - apps/api/src/change-requests/core/pipeline/base-conflict
  - apps/api/src/change-requests/core/ports/BaseConflicts.port.ts
  - apps/api/src/change-requests/core/ports/BaseMoves.port.ts
  - apps/api/src/change-requests/core/cr-intake/gate/rework.ts
  - apps/api/src/platform/features/middleware/actor.ts
  - apps/api/src/platform/features/middleware/systems.ts
  - apps/api/src/organization/core/identity
  - packages/api-schemas/src/work-tracking/work-items/order.ts
  - packages/api-schemas/src/dispatch/report.ts
severity: blocking
delivery: summary
evidence: cite_file
examples:
  good:
    - apps/api/src/work-tracking/core/work-items/readiness.ts
    - apps/api/src/dispatch/core/act.ts
owner: platform
---

## Summary

A change request can come after any change request of the same customer, in any work item
and repository, and a work item after another; each link can carry a note to the later one.
The order is one table per kind (`change_request_order`, `work_item_order`), kept by work
items, which alone decides whether a draft's turn has come (`readiness.ts`) and starts it
(`startLinked`), writing what it carries — the notes, and what each predecessor changed — into
its `requirements.md`. A start is claimed once and records who made it.

Every change request records what it was written against: the commit its brief was written
against (`brief_sha`) and the commit its branch is built on (`base_sha`). `BaseMoves` reads
what landed on the default branch since then, per functional area, from git, so a push
outside Rogo counts as surely as a merged change request.

The Dispatcher is a feature by itself (`dispatch`). It reads a customer's work through
`WorkInFlight`, what landed through `BaseMoves`, and reports what runs next, what overlaps and
what has gone out of date, each finding derived on read with its suggestion. One model
judgement (`change_impact`, an Ask) advises whether what landed affects a change request.
Overlapping work waits: a change request whose functional areas meet started work waits for it
(the hold, decided in `hold.ts`) until that work's merge is seen or a person lets the two run
together. Switched on for a customer (off by default), it starts a draft whose turn has come and
that is not held, pauses the later-started of two running change requests that came to overlap
and resumes it once released, and nothing else.

With a stop point (`dispatcher.stopAfter`, off by default) a change request stops after its
detailed design's review and waits to be released into implementation: designs run in parallel
whatever their functional areas, and the overlap hold moves to the release. The Dispatcher
releases a waiting one when its design is current, it meets no implementing work and its
repository is under `dispatcher.maxImplementing`; when what landed made the design out of date it
redoes the high-level or the detailed design itself (taking main in), and the redone design comes
back to the stop. "Started work" for every hold is implementing work. The overlap hold
(`dispatch/core/overlap/`) and the design currency (`dispatch/core/design-currency/`) are features
of their own that the Dispatcher calls.

## Constraints

1. **The order lives in one table per kind.** Only a draft gains or loses a link, and no link
   closes a cycle.
   - What a change request comes after is `change_request_order`, what a work item comes after
     `work_item_order`; a link's `after` is read back from the rows.
   - A row names two ends of the same customer.
   - Only a draft (`status = 'draft'`, `started_by` null) gains or loses one.
   - No row closes a cycle over the customer's graph, where a work item is two nodes (its start
     and its done).
   - The store takes the customer's lock (its `counters` row) for every order write.
2. **Readiness is decided once.** Whether a draft's turn has come is decided in one place, from
   its chain alone, and no screen decides it again.
   - Where: `work-tracking/core/work-items/readiness.ts`, over `ChainFacts`.
   - The chain: a draft's own predecessors, and, in its work item's first wave, the change
     requests of the work items its work item comes after (a work item with none counts
     itself).
   - Ended outranks waits.
   - A failed predecessor ends its successors until a person cancels it or starts each anyway.
   - The pane and the Dashboard read it from the api; no screen derives it again.
   - The overlap hold is a fact of its own beside it and never feeds it.
3. **Every linked start goes through one path.** A draft with a work item is started only
   through that one path, whoever starts it.
   - The path is `startLinked`.
   - Its callers: the pane's Start and Start anyway, the Dashboard's, the old start route (which
     delegates), change request intake's approval of a single change request, and the
     Dispatcher.
   - Approving an Epic's plan starts none of its change requests; approving a single change
     request starts it (through admission).
   - It refuses `NOT_READY` and, without `anyway`, `PREDECESSOR_ENDED`.
   - It builds what the start carries and records the Epic's plan version it starts under.
4. **A start is claimed once, by the admission.** The admission decides the hold and claims the
   start under one lock before the branch is cut, so a second start is refused.
   - `startChangeRequest` asks the start admission (`StartAdmission`), which decides the
     overlap hold and sets `started_by` under one per-customer lock before the branch is cut.
   - A second start is refused `ALREADY_STARTED`.
   - The claim is given back when the workflow was never asked for, a `SystemDownError` before
     Temporal is asked included.
   - `base_sha` is the cut branch's head.
5. **A start writes down what it carries.** It is written on every attempt and committed only
   when it changed.
   - It goes into `requirements.md` under "Before you begin: what this comes after".
   - No step changes: every design step already reads `requirements.md`.
6. **Who is calling is read once.** One middleware reads the caller, and routes never read the
   raw authentication.
   - It is read into `req.actor` by `platform/features/middleware/actor.ts`.
   - Routes read `actorOf(req)` and never `req.auth`.
7. **Systems are denied by default.** A machine caller must be a registered system, and it
   reaches only the routes that allow systems, for its own customer only.
   - An Auth0 machine token (`<client id>@clients`) is the active system registered for that
     client, or refused `UNKNOWN_SYSTEM`.
   - A system reaches only the routes that declare `allowsSystems()`: creating a Request, a Bug
     or Tech debt, reading the work items it created, the choices and functional areas its form
     needs.
   - It reaches them for its own customer only, and no socket.
   - The rule: `rule.systems-default-deny`.
8. **Out of date has one meaning.** Something landed after the change request's basis in a
   functional area it touches; a basis that cannot be found is never guessed.
   - Landed means on the default branch after its basis (`base_sha`, else `brief_sha`, else its
     creation time).
   - Touches means a functional area it declared or changed: the same, under it or above it.
   - Commits of what it comes after are left out.
   - A basis no longer on the branch is said to be unknown, never guessed.
   - `plan_moved` is raised only by a rework's `affected`.
9. **Overlapping work waits.** A change request is held while its functional areas meet those
   of implementing work, unless a person lets the pair run together. The hold is decided in one
   place and derived on read, never stored.
   - Where: `dispatch/core/overlap/hold.ts`, decided there and nowhere else.
   - Held while a functional area it declares, or its detailed design lands in, meets a
     functional area of implementing work, with no live permission for the pair.
   - Implementing work: running, parked, paused, a draft its start has claimed, or completed
     with its merge not yet seen.
   - With a stop point, only once released (`overlap/work.ts`: one designing toward its stop
     holds nothing and is held by nothing).
   - Meet is the same, under or above, at any depth; siblings never; across repositories only
     through a capability.
   - Cross-cutting functional areas and everything under one, and a change reached only
     through the central list's hub files, are reported and never hold.
   - One work item is no exemption.
   - Every blocker is listed.
   - A permission carries the earlier, the later, both one's declared functional areas
     resolved and sorted, and where the two met.
   - A permission lapses when either one's scope changes or they come to meet anywhere they did
     not meet at the grant (a hierarchy change, or further work).
   - A repository whose code map cannot be trusted holds every start of its own
     (`code_map_invalid`).
10. **A merge is seen in one of two ways.** The closer recorded it, or a landed commit names the
    change request; either releases what waits for it.
    - The closer recorded `merged`.
    - Or a landed commit names the change request (`BaseMoves`): by the closer's `mergeSha`, by
      the pull request its subject names, or by the branch its second parent heads.
    - The Dispatcher's evaluation records each one it sees.
    - A PR closed unmerged keeps holding until a person releases it
      (`POST /api/dispatch/released`, recorded as its merge seen) or a permission lets the
      waiting one run beside it.
11. **Findings are derived on read and kept nowhere.** The Dispatcher stores only its own
    records, never a finding.
    - It stores its switch, its judgements (one per change request, basis and landed head), the
      dismissals (hidden until the key naming their facts changes), its log, the permissions to
      run together, the merges it has seen and the pauses it made.
    - The report is cached one second and dropped on every signal for the customer.
12. **The judgement only advises.** It is asked within limits, and nothing blocks on it but the
    Dispatcher's own resume of a change request it paused.
    - It is asked for a started change request or a draft whose turn has come, once per key,
      within `DISPATCH_JUDGE_MAX_PER_DAY` per customer.
    - A failed one is asked once more after `DISPATCH_JUDGE_RETRY_MS`.
    - `no_model` costs nothing and is asked again once a model is set.
    - A change request the Dispatcher paused that is out of date and not judged `unaffected`
      waits for a person's redo, which takes main in and so moves its basis.
    - A draft's start never waits on it: it starts fresh, its branch cut at start.
    - A started one is suggested the redo of the step the judgement names, design when it names
      none — its detailed design, or its high-level design on a change request frozen before
      the design split.
    - For one waiting at its stop point the judgement decides the Dispatcher's own redo
      (`design-currency/currency.ts`).
    - There it counts for the current arrival only (its key carries the arrival), and with no
      usable judgement taking main in is the default.
13. **What the Dispatcher does alone is one list.** It does a short, fixed list of things
    without a person, and nothing else. Any other unattended action is added to that list and
    to this document first.
    - The list is `dispatch/core/act.ts`.
    - (1) Start a draft whose turn has come: `ready` only, every declared functional area still
      in the code map, not held (being out of date holds no draft).
    - (1) A start made earlier in the same pass counts as started work, so a pass logs no
      refusal.
    - (1) Only while the customer's switch is on, new work may start (nothing refuses it and no
      holding check fails), and fewer than `DISPATCH_MAX_STARTS_PER_HOUR` starts were made in
      the last hour.
    - (2) Pause the later-started of two running change requests that came to overlap with no
      permission, through `DispatcherControl` (never a park), and record that it paused it.
    - (2) Resume only what it paused, once nothing it waits for is started work or a permission
      lets the pair run together, and what landed meanwhile is judged `unaffected` or redone.
    - (2) For one with a stop point the later-released is the one paused.
    - (3) Resume a change request parked because its step was interrupted — the worker under it
      shut down or died, `cause: 'interrupted'` on the park
      (_plans/mvp-rework/01-session-resume.md, Decision 8).
    - (3) It goes through the park's own Resume (`ParkResumer`, the control route's checks and
      signal, as `system:dispatcher`), which resumes the step's session.
    - (3) Only while the switch is on and new work may start, only the change request's current
      park, read through `ParkFacts`, and fewer than `DISPATCH_MAX_INTERRUPT_RESUMES` (default
      2) resumes recorded for that step of that change request, counted with no window.
    - (3) Recorded `resume_interrupted`, `pending`, before it is sent (one per park); the park
      re-read right before the signal; the record settled with what came of it.
    - (3) The Resume's checks refuse a workflow a person paused, so it never releases a
      person's pause.
    - (3) Past the bound the park waits for a person, and a park whose step FAILED is still a
      person's to resume.
    - (3) `resume_interrupted` is not (2)'s `resume` of a run it paused itself.
    - (3) Park triage leaves an interrupted park to it (one owner acts).
    - (4) Release a change request waiting at its stop point into implementation through
      `DispatcherControl.release`: its design current, not held against implementing work, its
      code map trusted, its repository under `maxImplementing` (releases of the same pass
      counted, checked again under the admission lock).
    - (4) Longest waiting first; a claimed one's release sent again once an hour.
    - (5) Redo the high-level or the detailed design of a change request waiting at its stop
      point through `DispatcherControl.redoDesign` when the design currency names the step.
    - (5) Never twice for one landed head and at most `maxRedosPerChangeRequest` times; never of
      one implementing, which stays a suggestion.
    - (3), (4) and (5) stop only for `switched_off` and `no_new_work`, never for the hour's
      starts.
    - (6) Nothing else.
    - Every attempt is logged (`dispatch.actions` kinds `resume_interrupted`, `release` and
      `redo`, a redo's reason keyed `redo:<step>:<head>`).
    - Switched off, the report suggests the pause, the permission and the release instead.
    - It acts on no change request a person stepped into (`stepped_in`,
      _plans/mvp-rework/04-join-any-session.md): that wait ends only on the person's own Carry
      on (the `carryOn` signal, which no System sends).
    - `DispatcherControl.parked()` reads the live `steppedIn`, so the pause rule neither pauses
      nor resumes it.
    - A stepped-in run publishes `cr.stepped_in`, never `cr.blocked`, so (3) and park triage
      never see a park.
    - A stepped-in change request still counts as started work.
14. **The Dispatcher reads only published ports.** Its dependency rule names everything it may
    read, and the facts of work in flight never read the Dispatcher.
    - The rule is its depcruise rule.
    - The ports: `WorkInFlight`, `BaseMoves`, `ChangeRequestGateway`, `WorkItemChangeRequests`,
      `WorkItemsInFlight`, `CapabilityMap`, `WorkSignal`, `OrgDirectory`,
      `ProducedDocumentRepository`.
    - `DispatcherControl`: its pause and resume, the release of a change request waiting at its
      stop point and the redo of its design.
    - `ParkFacts`, `ParkResumer` and `RedoRequests`, with park triage's re-read of a park
      (`park-staleness.ts`; its resume of an interrupted park).
    - Ask, the functional area store and the system status.
    - The merges it has seen reach `WorkInFlight` as ids it hands in; the pipeline's facts never
      read the Dispatcher's store.
    - In-flight never reads the Dispatcher.
    - It never wakes itself: its consumer skips the `dispatch` work signal it sends.
15. **A redo is a request and today's signal.** A redo is written down as a request, then sent
    to the workflow, which prepares the branch once and marks the request applied.
    - `POST /redo` writes a `redo_requests` row, then sends `redoFromStep { stepIndex }`.
    - The workflow calls `prepareRedoFn` once (under `wf.patched('redo-prepares')`).
    - It resets the branch to the head the target step's latest run started from
      (`head_at_start`, written by the executor), and keeps the old head under its ref.
    - It cleans, updates from main when asked, supersedes phases and marks the request applied.
    - The request's instructions reach the redone step's first cycle only (for
      `implementation`, each phase's first step a model runs).
    - A conflict blocks the change request's next activity with the files named.
16. **A merge conflict is found by the server.** The server finds it, never a reviewer, and
    stores what it found. A model proposes each fix, a person decides every one, and the merge
    is written once.
    - Who checks: the final review (an activity that declares `needsMergeableBase`) and the
      closer, before it integrates an approved close.
    - How: fetch origin and trial-merge the CR's target branch into its head
      (`change-requests/core/pipeline/base-conflict`, `IGitService.mergeConflicts`, no checkout
      touched).
    - A redo whose update from the target conflicted raises the same one for every activity.
    - Stored: a `base_conflicts` row with the target sha, the CR head, the target's commits and
      the files, and a `base_conflict_items` row per conflict (a text region, or a whole file
      for a deletion, binary, rename or anything over the limits).
    - The step is refused "Merge conflict with <target> in <files>", which parks the CR on the
      existing failed-step path.
    - A check that cannot be made (the fetch failed or took too long, no target ref) stores
      nothing, clears nothing and refuses with why.
    - A clean check, a newer one or a filed redo supersedes a stored one.
    - Claude proposes a fix per conflict and a person decides every one; the model only
      proposes.
    - The merge is written once, by the base-conflict feature's own apply after a person's Merge
      and resume — never by the proposer, the chat or a check.
    - No workflow code changes for any of it.
17. **A rework proposes the whole next plan.** A rework of an Epic's plan proposes every change
    request that goes on, and never restates or drops a started one.
    - A rework is an intake with `purpose: 'rework'`.
    - Every change request that goes on is an entry with `existing` (`keep`, or `restate` for a
      draft); new ones sit beside them.
    - `rework.drop` names the drafts it drops; `rework.affected` says what changes for a running
      one.
    - Approving records the plan version with `affected`, restates drafts through
      `ChangeRequestGateway.restateDraft` (their links moved to the new version), cancels drops,
      and starts what is ready through `startLinked`.
18. **A capability groups functional areas across repositories.** Its members count as one, but
    a work item never targets a capability.
    - A capability groups functional areas of one customer's repositories; a member counts with
      everything under it.
    - No branch of a code map is in two capabilities.
    - Overlaps, `landed` (another repository read from the change request's start, or its
      creation) and the functional area question treat a capability's members as one.
    - A work item still targets functional areas, never a capability.
19. **Acting holds a per-customer lock.** A second evaluation skips; the lock only saves wasted
    work, and the claim is what stops a double start.
    - The lock is a per-customer Postgres advisory lock, in its own transaction with a 30 s
      timeout.
20. **Every start passes the start admission.** It reads the started work under its own lock and
    claims inside it, so of two overlapping starts the second sees the first. A held start is
    refused; with the switch off a person may start it anyway.
    - The port is `StartAdmission`; its decision is `dispatch/core/admission.ts` over `hold.ts`,
      its adapter `dispatch/infrastructure/data/prisma/PrismaStartAdmission.ts`.
    - `startChangeRequest` asks it in place of the bare claim.
    - It waits on a per-customer advisory lock of its own (`admission:<customer>`), never the
      acting lock's key, so a pass holding that one is not deadlocked.
    - It reads the started work, the permissions and the switch on its transaction, never git; a
      merge counts as seen once the Dispatcher recorded it.
    - It claims inside the lock, so of two overlapping starts at once the second reads the
      first's claim.
    - Held, a start is refused `OVERLAP_HELD` with the switch on (a permission is the way on)
      and `OVERLAP_WARNING` with it off, which a person's Start anyway (`anyway`) starts.
    - A code map that cannot be trusted, with no blocker, only warns whatever the switch.
    - The Dispatcher and intake's approval never acknowledge.
    - The dev start routes (cr:test's among them) and dev-seeds are exempt; what they start is
      started work for every other start.
    - A start with a stop point asks no hold and claims its stop with it.
    - The hold is asked at the release instead (`admitRelease`, the same lock): over
      implementing work, the candidate's declared and designed areas, the same codes and switch
      rule.
    - The release adds `NOT_AT_STOP_POINT`, `ALREADY_RELEASED` and — asked by the Dispatcher
      only — `IMPLEMENTATION_CAP`; its claim is `released_by` / `released_at`.
21. **A run can stop after its detailed design.** With a stop point set, a change request waits
    there until it is released into implementation. A waiting change request is not a paused
    one: no Resume, no Stuck.
    - The setting: `dispatcher.stopAfter` (`none` | `detailed_design`), global, customer or
      repository.
    - The start admission reads it at the claim and keeps it on the row (`stop_after`); the
      start hands it to the workflow (`CrWorkflowInput.stopAfter`).
    - Under `wf.patched('dispatch-stop-point')` the run waits in front of the step after the
      last row whose activity or gate producer is the stop (`stop-point.ts`,
      `index >= stopIndex`, so a forward redo past an unreleased stop waits at its target).
    - It waits `paused` with the stop's reason.
    - Each arrival bumps `stopEpoch` and records `stopped_at` (any earlier release cleared,
      `recordStopPoint`).
    - `releaseStop { epoch }` is refused on the record unless it names the current arrival.
    - A redo to a step before the stop goes through it again.
    - A run with no stop to wait at records the pass (`released_by: system:no-stop`).
    - A release is claimed under the admission lock and given back only when its signal was
      never sent.
    - `recover_cr` carries the row's stop while no release has passed and keeps the claim after
      one.

## Rationale

- One derivation per fact: where a change request is is PipelineView's, whether a draft's
  turn has come is readiness's, what landed is `BaseMoves`', what open work touches a
  functional area is the functional area index's. The Dispatcher reads them all and derives
  none again, so it can never disagree with the Dashboard.
- The chain belongs to work items, as the links and the Epic's order already did: the
  Dispatcher decides when, work items does the start, so a note is never lost.
- Landed is read from git, not only from Rogo: a person's push to main makes work out of date
  as surely as a merged change request.
- Findings on read clear themselves when their facts change; only what costs money, what a
  person said and what the Dispatcher did are rows.
- Starting work unattended is the point and the risk: one item on the list, off by default,
  capped, claimed, locked and logged.
- Two pieces of work that overlap conflict where they meet; holding the later one until the
  first lands, unless a person says otherwise, trades parallelism for no merge fights. The hold
  is derived, like every finding, so a merge seen or a permission releases it on the next read.
  (`_plans/functional-areas/functional-area-hierarchy.md`, Phase 5.)

## Details

- The design, with every table and route: `_plans/initiatives-and-epics/detailed-design-stage4.md`
  (7a chains, 7b what each change request was written against, 7c the Dispatcher reports, 8
  the Dispatcher acts).
- A merge conflict with the target branch: `_plans/merge-conflict-with-main.md`.
- The code: the order and readiness are the work-tracking domain's (`apps/api/src/work-tracking/core/work-items/`),
  the Dispatcher, admission and the hold the dispatch domain's (`apps/api/src/dispatch/core/`), the start and
  base conflicts the change-requests domain's (`apps/api/src/change-requests/core/pipeline/`).
- The wire: `packages/api-schemas/src/work-tracking/work-items/order.ts` (predecessor refs, readiness, the
  order view, the start query), `packages/api-schemas/src/dispatch/report.ts` (the report).
- Env: `DISPATCH_SWEEP_MS`, `DISPATCH_JUDGE_MAX_PER_DAY`, `DISPATCH_JUDGE_RETRY_MS`,
  `DISPATCH_MAX_STARTS_PER_HOUR`, `DISPATCH_MAX_INTERRUPT_RESUMES`, `DISPATCH_ACTED_WINDOW_MS`, `DISPATCH_CHECK_FETCH_MS`,
  `DISPATCH_FETCH_MS` (`.env.example`).
