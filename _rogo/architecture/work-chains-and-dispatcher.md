---
id: arch.work-chains-and-dispatcher
title: Work chains and the Dispatcher — the order of work, what it was written against, and who starts it
description: How a change request comes after another, how its turn is decided and what its start carries, what "out of date" means, and what the Dispatcher reports and may do alone.
kind: architecture
status: active
concerns: [architecture, boundaries, process, dependencies]
activities:
  detailed_design: >
    Decide a draft's turn only in work-tracking/core/work-items/readiness.ts, whether implementation may start only in dispatch/core/decide/decide.ts, and start a draft with a work
    item only through WorkItemChangeRequests.startLinked. A design that needs the Dispatcher
    to do something alone adds it to the one list in dispatch/core/act.ts and to the
    Constraints below first; everything else it says is a suggestion a person acts on. Cite
    the Constraints your design touches.
  solution_architect: >
    Keep each decision where the Constraints put it: a draft's turn is decided once, in
    readiness; whether implementation may start, in the overlap decision; a draft
    with a work item starts only through the work-item chain; and the Dispatcher acts alone only
    on its one list, which a design extends here first. Say which of these the change touches
    and in which component; the files and functions are the detailed design's. Cite the
    Constraints your design touches.
  planner: >
    Keep the order's one table and readiness's one module: a phase that reads what a change
    request comes after reads change_request_order through the work items store, never a
    copy. A phase that adds a finding adds one rule module under dispatch/core/rules/ and its
    words on the web, nothing else.
  coder: >
    Follow the Constraints. Read who is calling from actorOf(req); record a start's actor as
    started_by through the claim; let findings be derived on read and store only assessment jobs, attempt receipts, judgements and scores,
    dismissals, the switch and the log. Import into dispatch/core only the ports its depcruise
    rule names.
  reviewer: >
    Attest each Constraint by its id; dispute one the work breaks, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Check the change keeps every Constraint; a breach is a rejection, cite the file. A second
    derivation of a draft's turn or of the overlap hold, a start of a linked draft that skips
    startLinked, a new unattended write from dispatch/core, or a read of req.auth in a route are
    each a rejection on their own.
  code_review_l2: *code-review
  code_review_l3: *code-review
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
  - apps/api/src/dispatch/core/place
  - apps/api/src/dispatch/core/decide
  - apps/api/src/dispatch/core/overlap-score
  - apps/api/src/dispatch/core/ports/OverlapScoreStore.port.ts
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
  - apps/api/src/change-requests/core/pipeline/requirements-writer.ts
  - apps/api/src/change-requests/core/pipeline/parallel-work-section.ts
  - apps/api/src/change-requests/core/pipeline/early-update.ts
  - apps/api/src/change-requests/core/merge-order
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
Overlap is a degree (1–5) worked out in sync from facts each time it is asked — areas, files,
same lines, collisions read from git — with no job and no stored score; the decision in
`dispatch/core/decide/decide.ts` admits the lowest degree within the allowance. Designs run
freely; implementation alone waits for every predecessor's merge to be seen. Waiting and stuck
work frees capacity while its code remains in the code window. A stop after plan review
(`dispatcher.stopAfter = release_planner`) is always on by default. The legacy hold remains
available behind `dispatcher.decision = hold`; shadow records the degree decision without acting.

## Constraints

1. [judgement] **The order lives in one table per kind.** Only a draft gains or loses a link, and no
   link closes a cycle.
   - What a change request comes after is `change_request_order`, what a work item comes after
     `work_item_order`; a link's `after` is read back from the rows.
   - A row names two ends of the same customer.
   - Only a draft (`status = 'draft'`, `started_by` null) gains or loses one.
   - No row closes a cycle over the customer's graph, where a work item is two nodes (its start
     and its done).
   - The store takes the customer's lock (its `counters` row) for every order write.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
2. [judgement] **Readiness is decided once; order gates implementation.**
   - `work-tracking/core/work-items/readiness.ts` owns `ready`, `waits`, `ended` from the chain.
   - The chain includes a draft's predecessors and the preceding work items' change requests.
   - Ended outranks waits; a failed or cancelled predecessor ends successors until a person
     cancels it or starts each anyway. A successor mid-design stops there.
   - Design starts freely unless readiness is `ended`; `waits` does not hold design.
   - `dispatch/core/place/window.ts` gates implementation: every predecessor is absent both
     from open work and from completed work whose merge has not been seen. Completed alone is
     insufficient. The Dispatcher reads the order and never writes it.
   - Screens read these answers from the api and never derive them again.
    - To hold: `place.spec.ts` keeps a completed-but-unmerged predecessor closed, and readiness keeps ended predecessors.

3. [judgement] **Every linked start goes through one path.** The change starts a draft with a work
   item only through that one path, whoever starts it.
   - The path is `startLinked`.
   - Its callers: the pane's Start and Start anyway, the Dashboard's, the old start route (which
     delegates), change request intake's approval of a single change request, and the
     Dispatcher.
   - Approving an Epic's plan starts none of its change requests; approving a single change
     request starts it (through admission).
   - It refuses `NOT_READY` and, without `anyway`, `PREDECESSOR_ENDED`.
   - It builds what the start carries and records the Epic's plan version it starts under.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
4. [judgement] **A start is claimed once, by the admission.** The admission decides the hold and
   claims the start under one lock before the branch is cut, so a second start is refused.
   - `startChangeRequest` asks the start admission (`StartAdmission`), which decides the
     overlap hold and sets `started_by` under one per-customer lock before the branch is cut.
   - A second start is refused `ALREADY_STARTED`.
   - The claim is given back when the workflow was never asked for, a `SystemDownError` before
     Temporal is asked included.
   - `base_sha` is the cut branch's head.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
5. [judgement] **A start writes down what it carries.** It is written on every attempt and committed
   only when it changed.
   - It goes into `requirements.md` under "Before you begin: what this comes after".
   - No step changes: every design step already reads `requirements.md`.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
6. [code] [non-blocking] **Who is calling is read once.** One middleware reads the caller, and no route the
   change adds or edits reads the raw authentication.
   - It is read into `req.actor` by `platform/features/middleware/actor.ts`.
   - Routes read `actorOf(req)` and never `req.auth`.
7. [judgement] **Systems are denied by default.** A machine caller must be a registered system, and
   it reaches only the routes that allow systems, for its own customer only.
   - An Auth0 machine token (`<client id>@clients`) is the active system registered for that
     client, or refused `UNKNOWN_SYSTEM`.
   - A system reaches only the routes that declare `allowsSystems()`: creating a Request, a Bug
     or Tech debt, reading the work items it created, the choices and functional areas its form
     needs.
   - It reaches them for its own customer only, and no socket.
   - The rule: `rule.systems-default-deny`.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
8. [judgement] **Out of date has one meaning.** Something landed after the change request's basis in
   a functional area it touches; a basis that cannot be found is never guessed.
   - Landed means on the default branch after its basis (`base_sha`, else `brief_sha`, else its
     creation time).
   - Touches means a functional area it declared or changed: the same, under it or above it.
   - Commits of what it comes after are left out.
   - A basis no longer on the branch is said to be unknown, never guessed.
   - `plan_moved` is raised only by a rework's `affected`.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
9. [judgement] **One decision applies degree and allowance.**
   - `dispatch/core/decide/decide.ts` owns `allowanceOf`, `degreeOf` and `nextStart`.
   - The code window runs from implementation claim to merge seen: claimed, running, waiting,
     stuck, stepped-in and completed-unmerged work. Design is outside it.
   - Only claimed and progressing implementation counts as running; waiting, stuck and done
     work consumes no slot. A revise to build counts again. Returning work resumes even over cap.
   - Degrees are 1 apart, 2 same area without shared files, 3 shared files or dependency,
     4 same code, 5 collision; the highest applicable condition wins.
   - A model scores current evidence ahead of admission. The same model/table or both bumping
     workflow version floors the pair at 5. Missing current scores hold with `no_score`; no fallback.
   - Allowance by running count: 0 → 4; 1 → 3; 2 or more → 1. Lowest degree wins, then longest wait.
   - Release one at a time, adding each claim to the window before selecting again.
   - `maxImplementing` is per repository, default 3; 0 means no cap beyond the allowance.
   - Code-map hubs' independent appends and cross-cutting areas do not create overlap.
   - Live permissions lapse on scope or meeting changes. A person's override admits up to 4;
     a 5 never starts. An untrusted code map holds implementation, never design.
    - To hold: `decide.spec.ts` and `degree-acts.spec.ts` keep allowance, cap, current scores and one-at-a-time release.

10. [judgement] **A merge is seen in one of two ways.** The closer recorded it, or a landed commit
    names the change request; either releases what waits for it.
    - The closer recorded `merged`.
    - Or a landed commit names the change request (`BaseMoves`): by the closer's `mergeSha`, by
      the pull request its subject names, or by the branch its second parent heads.
    - The Dispatcher's evaluation records each one it sees.
    - A PR closed unmerged keeps holding until a person releases it
      (`POST /api/dispatch/released`, recorded as its merge seen) or a permission lets the
      waiting one run beside it.
    - To hold: the spec that keeps it — named in the detailed design's `verification`, under
      `apps/api/test/` — exists and passes at code review.
11. [judgement] **Findings are derived; costly inputs and actions are stored.**
    - The Dispatcher keeps its switch, judgements, dismissals, log, permissions, merges seen and
      its own pauses; it never stores a finding as a source of truth.
    - Overlap scores are not stored: a candidate's score against everything in flight is
      worked out in sync, from facts, each time it is asked (`decide.ts`); no model is asked.
    - Shadow logs actual releases beside proposed releases, degrees, allowances and reasons.
    - Reports cache for one second and invalidate on customer signals.
    - To hold: `test/unit/dispatch/decide.spec.ts` keeps the in-sync scale (1 nothing in flight or
      nothing in common, 2 an area, 3 a file, 4 the same lines, 5 a collision).

12. [judgement] **The judgement only advises.** It is asked within limits, and nothing blocks on it
    but the Dispatcher's own resume of a change request it paused.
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
    - To hold: the spec that keeps it — named in the detailed design's `verification`, under
      `apps/api/test/` — exists and passes at code review.
13. [judgement] **What the Dispatcher does alone is one list.** It does a short, fixed list of
    things without a person, and nothing else. Any other unattended action is added to that list and
    to this document first.
    - The list is `dispatch/core/act.ts`.
    - (1) Start designs freely unless readiness is `ended`; keep the switch and starts-per-hour cap.
    - (1) A start made earlier in the same pass counts as started work, so a pass logs no
      refusal.
    - (1) Only while the customer's switch is on, new work may start (nothing refuses it and no
      holding check fails), and fewer than `DISPATCH_MAX_STARTS_PER_HOUR` starts were made in
      the last hour.
    - (2) Never pause running work in degree mode. Resume only outstanding Dispatcher pauses
      once their waits clear and their designs are current; keep the independent no-design-pause
      guard until no legacy pauses remain. A person's pause is never resumed here.
    - (3) Resume a change request parked because its step was interrupted — the worker under it
      shut down or died, `cause: 'interrupted'` on the park
      (_plans/mvp-rework/01-session-resume.md, Decision 8). This is `unblock_cr`'s `interrupted`
      row (`change-requests/core/unblock/`, _plans/dispatcher-keeps-work-moving.md 3.6), asked by
      the pass (7) for every blocked change request — the one implementation: `act.ts` has no rule
      3 of its own any more (6.7). Without `unblock_cr` wired, an interrupted park waits for a
      person.
    - (3) It goes through the park's own Resume (`ParkResumer`, the control route's checks and
      signal, as `system:dispatcher`), which resumes the step's session.
    - (3) Only while the switch is on and new work may start, only the change request's current
      park, read through `ParkFacts`, after `unblock_cr`'s grace period, and while the step's
      interrupt counter is under `dispatcher.maxInterruptResumes` (default 2, frozen per change
      request), counted with no window; a redo clears the counter.
    - (3) Claimed in the action history (`unblock_cr:<cr>:park:<eventId>:resume_interrupted`,
      `pending`) before it is sent, one per park; the park re-read right before the signal; the
      claim settled with what came of it; a claim never settled is never sent again.
    - (3) A change request a person paused is not `unblock_cr`'s, and the Resume's checks refuse a
      workflow a person paused, so it never releases a person's pause.
    - (3) Past the bound the park waits for a person, and a park whose step FAILED is still a
      person's to resume.
    - (3) `resume_interrupted` is not (2)'s `resume` of a run it paused itself.
    - (3) Park triage leaves an interrupted park to it (one owner acts).
    - (4) Release a change request waiting at its stop point into implementation through
      `DispatcherControl.release`: its design current, selected by `nextStart` over current pair scores, its
      code map trusted, its repository under `maxImplementing` (releases of the same pass
      counted, checked again under the admission lock).
    - (4) Lowest eligible degree then longest waiting; a claimed release is resent once an hour.
    - (4) A rising score of 3 or more between running work records merge order (first to review
      first) and signals both. Running work is never stopped. The pass remains the one loop.
    - (5) Redo the high-level or the detailed design of a change request waiting at its stop
      point through `DispatcherControl.redoDesign` when the design currency names the step.
    - (5) Never twice for one landed head and at most `maxRedosPerChangeRequest` times; never of
      one implementing, which stays a suggestion.
    - (3), (4) and (5) stop only for `switched_off` and `no_new_work`, never for the hour's
      starts.
    - (6) Move one held change request through `next_to_run` (`NextToRunService`,
      _plans/dispatcher-keeps-work-moving.md Phase 2): the held draft's Start, the stop point's
      Release, the paused one's Resume, or the design redo of a root it paused mid-run (the gap
      behind 2026-11-05: act (5) reached only a change request at its stop point). The redo is
      automatic only at the design stage (`redoStageOf`: nothing committed, before the build);
      once code is committed it is a suggestion with an approval row. Claimed in the action
      history before it is sent; once per landed head for a redo; within
      `maxRedosPerChangeRequest`; never repeated when the same hold came back; at most one act a
      pass, through its already-locked entry point under the pass's lock.
    - (7) `unblock_cr` for every stuck or blocked change request (_plans/dispatcher-keeps-work-moving.md
      Phase 3): its cause → act table, each act an existing one (park Resume, `retry_step`,
      `reconcile_cr`, `recover_cr`, the merge resolution). Only the safe rows (interrupted park,
      transient failure, waiting for a provider) act alone, and only when switched on in
      `dispatcher.unblockActs` (`interrupted` by default); every other row, and a class a model
      chose, needs a person's approval. Never on a person's turn, a review gate's park, a person's
      pause, or one a person touched since it parked; a grace period after a failure first.
    - The pass reads: resume (2) → unblock (7) → run next (6) → redo (5) → release (4) → start (1).
    - (8) Nothing else.
    - Every attempt is logged (`dispatch.actions` kinds `release` and `redo`, a redo's reason
      keyed `redo:<step>:<head>`; `resume_interrupted` rows recorded before 6.7 stay); `next_to_run`'s and `unblock_cr`'s
      decisions and acts are history rows of the same table (kinds `next_to_run`, `unblock_cr`,
      `IActionHistory`), each read before the next decision, and a held change request's
      non-act is logged once per change of reason (`dispatch.not_acted`).
    - Switched off, the report suggests the pause, the permission and the release instead.
    - It acts on no change request a person stepped into (`stepped_in`,
      _plans/mvp-rework/04-join-any-session.md): that wait ends only on the person's own Carry
      on (the `carryOn` signal, which no System sends).
    - `DispatcherControl.parked()` reads the live `steppedIn`, so the pause rule neither pauses
      nor resumes it.
    - A stepped-in run publishes `cr.stepped_in`, never `cr.blocked`, so (3) and park triage
      never see a park.
    - A stepped-in change request still counts as started work.
    - To hold: the spec that keeps it — named in the detailed design's `verification`, under
      `apps/api/test/` — exists and passes at code review.
14. [code] [non-blocking] **The Dispatcher reads only published ports.** Its dependency rule names
    everything it may read, and the facts of work in flight never read the Dispatcher.
    - The rule is its depcruise rule.
    - The ports: `WorkInFlight`, `BaseMoves`, `ChangeRequestGateway`, `WorkItemChangeRequests`,
      `WorkItemsInFlight`, `CapabilityMap`, `WorkSignal`, `OrgDirectory`,
      `ProducedDocumentRepository`.
    - `DispatcherControl`: its pause and resume, the release of a change request waiting at its
      stop point and the redo of its design.
    - `ParkFacts`, `ParkResumer` and `RedoRequests`, with park triage's re-read of a park
      (`park-staleness.ts`; its resume of an interrupted park).
    - `Unblock` (`unblock_cr`), called by the pass for every stuck change request. The decision
      model's shadow judgement is injected (`DispatchDeps.shadowJudge`), never imported.
    - Ask, the functional area store and the system status.
    - The merges it has seen reach `WorkInFlight` as ids it hands in; the pipeline's facts never
      read the Dispatcher's store.
    - In-flight never reads the Dispatcher.
    - It never wakes itself: its consumer skips the `dispatch` work signal it sends.
15. [judgement] **A redo is a request and the one redo.** A redo is written down as a request and
    made by `CrRecovery.redoFrom`, which prepares the branch once and marks the request applied.
    - Every entry point (`POST /redo`, Restart, the tools, the Dispatcher) calls `redoFrom`; no
      redo is signalled to a running workflow.
    - `redoFrom` terminates the open run, waits for its running attempt, files the redo request
      (the CR store's `doc.redos`) and calls `prepareRedo` once, then starts the next
      generation's run at the step, every step before it kept.
    - It resets the branch to the head the target step's latest run started from
      (`head_at_start`, written by the executor), and keeps the old head under its ref.
    - It cleans, updates from main when asked, supersedes phases and marks the request applied.
    - The request's instructions reach the redone step's first cycle only (for
      `implementation`, each phase's first step a model runs).
    - A conflict blocks the change request's next activity with the files named.
    - To hold: the spec that keeps it — named in the detailed design's `verification`, under
      `apps/api/test/` — exists and passes at code review.
16. [judgement] **A merge conflict is found by the server.** The server finds it, never a reviewer,
    and stores what it found. A model proposes each fix, a person decides every one, and the merge
    is written once.
    - Who checks: the merge gate's checks (`local_verification` outside a phase, which declares
      `needsMergeableBase`) and the closer, before it integrates an approved close.
    - How: fetch origin and trial-merge the CR's target branch into its head
      (`change-requests/core/pipeline/base-conflict`, `IGitService.mergeConflicts`, no checkout
      touched).
    - A redo whose update from the target conflicted raises the same one for every activity.
    - Stored: a merge conflict in the CR store's `doc.baseConflicts` with the target sha, the CR
      head, the target's commits and the files, and an item per conflict (a text region, or a
      whole file for a deletion, binary, rename or anything over the limits).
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
    - To hold: the spec that keeps it — named in the detailed design's `verification`, under
      `apps/api/test/` — exists and passes at code review.
17. [judgement] **A rework proposes the whole next plan.** A rework of an Epic's plan proposes every
    change request that goes on, and never restates or drops a started one.
    - A rework is an intake with `purpose: 'rework'`.
    - Every change request that goes on is an entry with `existing` (`keep`, or `restate` for a
      draft); new ones sit beside them.
    - `rework.drop` names the drafts it drops; `rework.affected` says what changes for a running
      one.
    - Approving records the plan version with `affected`, restates drafts through
      `ChangeRequestGateway.restateDraft` (their links moved to the new version), cancels drops,
      and starts what is ready through `startLinked`.
    - To hold: the spec that keeps it — named in the detailed design's `verification`, under
      `apps/api/test/` — exists and passes at code review.
18. [judgement] **Capabilities connect context, never repository overlap.**
    - A capability groups one customer's functional areas across repositories; members include
      their descendants and no branch belongs to two capabilities.
    - `landed` and the functional-area question keep capability context.
    - Different repositories always have overlap degree 1. Cross-repository dependencies are
      set order, never overlap. Work items target functional areas, never capabilities.
    - To hold: The dispatch capability specs keep cross-repository overlap apart while landed context still follows capabilities.

19. [judgement] **Acting holds a per-customer lock.** A second evaluation skips; the lock only saves
    wasted work, and the claim is what stops a double start.
    - The lock is a per-customer Postgres advisory lock, in its own transaction with a 30 s
      timeout.
    - To hold: the spec that keeps it — named in the detailed design's `verification`, under
      `apps/api/test/` — exists and passes at code review.
20. [judgement] **Every start and release passes admission under its own lock.**
    - `StartAdmission` claims under `admission:<customer>`, distinct from the acting lock.
    - A second start is refused `ALREADY_STARTED`; exemption still claims under the lock.
    - Design starts ask no overlap hold and freeze the stop at their claim.
    - `admitRelease` reads current work and stored scores under that lock, never git or a model,
      using the same `degreeOf` and `allowanceOf` as the pass.
    - Exact-arrival claims keep `NOT_AT_STOP_POINT` and `ALREADY_RELEASED`. The Dispatcher keeps
      `IMPLEMENTATION_CAP` over running work only. `NO_SCORE` and `OVERLAP_DEGREE` name why a
      release waits, including the blocking pair's reason.
    - A person's release, Start anyway and a live permission admit degrees up to 4 regardless
      of allowance; degree 5 is always refused `OVERLAP_COLLISION`, even to a person.
    - Legacy hold codes stay only in `hold`/`shadow` mode until that path is retired.
    - To hold: `start-admission.spec.ts` keeps one claim, current-score admission, overrides through 4 and collision refusal.

21. [judgement] **Every new run stops after plan review by default.**
    - `dispatcher.stopAfter` accepts `none`, `detailed_design`, `release_planner`; its default is
      `release_planner`. The start freezes it in the CR store (`stopSet`) and passes it to the run.
    - `stopIndexOf` waits after the last activity or gate producing that activity type, under
      `wf.patched('dispatch-stop-point')`; forward redos still wait at an unreleased stop.
    - Each arrival bumps `stopEpoch`, records `stopReached` and clears the prior release.
      `releaseStop { epoch }` must name the exact current arrival. Before-stop redos return there.
    - A stop is a release wait, never a person's pause or a stuck step. A release claim is given
      back only when its signal was never sent. A pass without a wait records `system:no-stop`.
    - Recovery carries the unreleased stop and keeps a claim after release.
    - The carried section is refreshed at release because design can precede the predecessor.
    - To hold: `plan-review-stop.spec.ts` stops after the planner review gate and the replay corpus stays green.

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

## Background assessment ownership

Dispatcher reads current accepted assessments and enqueues metadata through narrow job ports.
Only the existing worker runs their models. Overlap and impact retain separate identities,
budgets and retries; the shared runner, heartbeat and poll loop own execution mechanics only.
Full selected documents come through the CR-owned selected-evidence port, and source/map locks
fence publication. Current impact advice includes its selected-source version. Pending work
never blocks unrelated acting. See `_docs/mvp_architecture.md` and `_docs/storage-layer.md` for
the lifecycle, migration and finite evidence limits.
