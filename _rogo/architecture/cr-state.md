---
id: arch.cr-state
title: Change-request state — one owner, one store, one clearing table
description: The change workflow decides a compact durable state, writes it through the CR store before waiting, and validates controls against the park they answer; every current-state reader reads the store.
kind: architecture
status: draft
concerns: [architecture, boundaries, state, persistence, concurrency, reliability]
activities:
  designer: >
    Design change-request progress, parks, controls and recovery around CrState and the CR
    store that owns it. Cite the Constraints touched. Keep other entities' records behind their ports.
  planner: >
    Preserve the build order and the v8 isolation described here. Include document retention,
    generation fencing, the reader availability matrix and replay proof before v9 activation.
  coder: >
    Change state through the pure core transitions, write it through the CR store at checkpoint
    (applyCrChangesFn), and read current progress only through CrStateReader. Keep outputs and
    human content in their owning stores.
  reviewer: >
    Reject duplicated current-state derivations, unprojected waits, stale controls applied to
    another park, lost gate memory, unfenced old-generation writes or documents lost on cleanup.
functionalAreas: [workflow, activities, cr-page, pipeline-view]
paths:
  - apps/api/src/change-requests
  - apps/api/src/shared/core/ports/WorkflowEngine.port.ts
  - apps/api/src/shared/infrastructure/temporal
  - apps/api/src/platform/features/invariants
  - apps/api/src/dispatch
  - apps/api/src/work-tracking/infrastructure/data/prisma/work-items/PrismaWorkItemStore.ts
  - apps/api/prisma
  - apps/web/src/change-requests
  - packages/api-schemas/src
severity: blocking
delivery: summary
evidence: cite_file
owner: platform
---

## Summary

The change workflow decides one schema-versioned state (`CrProgressState`; the API's snapshot of
it is `CrState`). Pure core transitions change it; one checkpoint writes it through the CR store
(`ICrStore`, `doc.progress`) before the workflow schedules work or waits. Since workflow version 10
(`_plans/one-cr-store.md` Phase 8) the store owns it: the workflow keeps only the change request's
id, the generation and the version it last applied, and reads its progress from the store at every
new run. Readers use the store even when the worker is stopped, a workflow cannot replay, or the CR
has closed. Records, tickets, asks, sessions and documents are CR store facts or their own
repositories' and are referenced by identity. Events describe history; they do not reconstruct
current progress.

A park identifies one wait, its cause, step and cycle. A human input answers that park and
generation explicitly. Resuming preserves gate memory and budgets. Redo and recovery clear
exactly one pipeline suffix through one clearing table. The change lands with workflow version
8 → 9, while existing v8 CRs finish on frozen v8 code. This document records the intended
architecture for `_plans/fewer-wasted-cr-rounds.md` Phase 3; draft status does not claim that
the implementation or migration is complete.

## Constraints

1. **The workflow decides a change request's progress; the CR store owns it.** The state's type
   and its pure rules stay free of infrastructure. The only writers outside the workflow are
   explicit lifecycle writers, and they use the same store contract.
   - The workflow decides active CR progress and holds only ids across runs: `crId`, the
     generation and the document version it last applied. Every transition is the activity
     `applyCrChangesFn` (`infrastructure/temporal/activities/cr-progress.ts`): one checkpoint's
     changes as one `progressAdvanced`, fenced by that generation and version, op id
     `progress:<crId>:g<generation>:s<seq>`, returning the progress the workflow decides on next.
   - Every new run — a start, a continue-as-new, a recovery's restart — reads the store first
     (`readCrProgressFn`); a continue-as-new carries ids only (`continues: true`).
   - The store (`ICrStore`, `doc.progress`, written by `progressAdvanced` and `progressWritten`) is
     the only durable copy; its other facts (asks, runs, phases, redos, step-ins, inputs, evidence,
     the stop point, …) are the document's sections ([`arch.storage-layer`](storage-layer.md)).
   - `CrProgressState` / `CrState` are the wire types in `@rogo/api-schemas`; the progress names no
     attempt but a step's accepted one (`deliveryRecordRef`), the snapshot derives the rest from
     placement.
   - Pure transition functions, `statusOf`, `clearFor` and `assertCrState` live in
     change-requests core; they import no infrastructure, clocks, random generators or ports.
   - The explicit non-workflow lifecycle writers are a draft's creation/cancellation, a
     terminated workflow's recovery, and Pause/Cancel after the control-input owner has confirmed
     the execution absent or stopped its exact run. These controls use the same input acceptance
     rules and commit progress plus the applied input receipt together at the store's fence.
2. **Every write is fenced by its identity.** Only the current generation may move the state
   forward. A delayed write from an older generation changes nothing.
   - State names `crId`, `schemaVersion`, `generation` and `seq`.
   - A transition increases `seq`.
   - A new recovery generation is allocated by the store's `recoveryStarted`, the only change that
     moves the generation; only that generation may advance its sequence.
   - The store keeps a receipt per operation id: a retried checkpoint carries the same op id and
     applies once; the same op id with other changes is refused. A stale document version is
     refused with the current document.
   - A delayed activity from a previous generation cannot change state, status or publish a new
     state-change event.
3. **The state stays small; evidence lives elsewhere.** The state is small JSON, and the full
   evidence is stored outside it. References keep order and provenance and never shorten a failure.
   - No Maps or `outputData`; it serializes to fewer than 65,536 UTF-8 bytes.
   - Outputs, failure prose, human answers and documents are stored outside it.
   - References retain order and provenance without truncating failed obligations or replacing
     them with a summary.
   - Completion assessments and execution receipts remain on their owning activity records.
     Workflow routing carries compact condition/action references. The common completion writer
     amends an exact producer's managed-proof reference only through a CR-generation and
     expected-output fence; a delayed result cannot publish across recovery.
   - Submission acceptance, review approval and completion eligibility are distinct historical
     facts. Current readers use the shared saved assessment projection, not a reconstruction
     from step statuses or the newest successful attempt. Named legacy dispatch readers remain
     explicit; missing modern proof requires revalidation.
4. **Every change passes one checkpoint.** Every mutation is checked, and a changed state is
   written out before the workflow waits or calls out. Pure query handlers never mutate state.
   - The check is `assertCrState`.
   - Dirty state is projected before every activity, timer and condition, including park entry,
     input application and terminal exit.
   - The store write (`applyCrChangesFn`) itself is the checkpoint's write, not a recursively
     wrapped activity; it is not cancellable half way.
5. **The state and its status change together.** The state, the change request's status and its
   change event are written in one serializable transaction. A stale write cannot regress any of
   them.
   - The three: `change_requests.cr.doc.progress` (with the `cr` index columns); the
     compatibility status and timestamps on `change_requests.change_requests`; the deterministic
     `cr.state.changed` durable event — with the change's `cr_outbox` row, in the store's one
     transaction.
   - Stale sequence or generation writes cannot regress any of them.
   - Realtime notification follows commit and is repeated on an idempotent retry.
6. **A park keeps its gate.** Every waiting or blocked state has one actionable park, and parking
   loses nothing. A resume never creates a fresh budget or resets the cycle.
   - All park kinds preserve position, cycle, decisions, producer panel, failed-list references,
     escalation fact and counters.
   - An exhausted gate accepts only an explicit extra-round grant or an override.
7. **An input answers one specific wait.** Each input names the wait it answers and is accepted or
   refused against the live state at once. A stale or misplaced input is refused, never reused for a
   later wait.
   - Durable inputs name their source row, kind, generation and park.
   - Updates synchronously accept or refuse them against live state; no query-then-signal control
     path decides whether they apply.
   - A repeated source identity has one result.
   - A stale or wrong-park input is refused and recorded, never reinterpreted for a later wait.
8. **One table decides what is cleared.** Resume, override, redo and recovery all clear state the
   same way. A redo clears its step and everything after it; earlier facts remain.
   - They use `clearFor`.
   - A redo clears the target step and its complete later pipeline suffix, including phase state,
     pending inputs, counters, anchors and interventions, through `prepareRedo`.
   - An explicit forward target marks bypassed unfinished steps `skipped`, preserving their
     references and counters; successful prefix steps and the target’s enclosing phase owner
     remain intact.
   - Terminal completion or cancellation retains the evidence and counters; it cannot release more
     work.
9. **Current state is read from the store only.** Where a change request stands comes from the
   CR store's progress alone. Other records may supply evidence, never their own reading of it.
   - Every current-state reader reads `CrStateReader` (its one implementation,
     `CrStoreStateProjection`, reads `doc.progress` through `ICrStore.read` / `readMany`).
   - Current step, phase, gate, cycle, budget, park, terminal outcome and PR reference come from the
     store's progress.
   - Records, tickets, events and worktree contents may supply referenced evidence, never another
     derivation of these facts.
   - Read availability does not depend on a live workflow query.
10. **Documents outlive the worktree.** Every change request document a reader needs is kept
    durably before cleanup can remove its source. Closing a worktree cannot make one disappear
    from the reader.
    - Every rendered CR document is retained under its full CR-relative path.
    - The present best-effort, size-skipping artifact store is insufficient.
    - This covers result files, cycle documents and the final plan.
11. **Workflow versions stay isolated.** Old histories run only on the frozen old code, and the new
    version never replays them.
    - v8 histories run only on frozen v8 code and their queue; v9 does not replay them.
    - The twelve existing patch identities are retained with `deprecatePatch`, not deleted.
    - No v9 reader or Update sender is activated against an unprojected active v8 CR.
12. **Other entities keep their own state.** Intake and run analysis keep their own workflows and
    stores. The change request state replaces no other entity's state.
    - CR intake and run analysis keep their own single-activity workflows and entity stores.
    - `CrState` does not replace intake, analysis, conversation, session, ticket or immutable
      run-record state.

## Details

### State and lifecycle

| Part | Durable contents |
|---|---|
| `identity` | CR id, schema version, recovery generation, transition sequence |
| `lifecycle` | Draft, active or terminal; terminal outcome (`completed`, `failed`, `cancelled`), time and evidence references |
| `position` | CR step key/index, phase id/index/of, phase step key/index, gate step key/cycle/validator-or-revise position |
| `steps` | Per-step status, cycle, delivering activity-record id, small typed assurance/one-way-door/planner facts |
| `gates` | Review-round and check-failure counts and allowances, memory references, decisions by validator, outcome |
| `panels` | Per-step/cycle seats already delivered, with member key, agent id and record id; validators included |
| `counters` | Per-step continuations, interrupt resumes and retries |
| `park` | Null, or id/kind/cause/reason reference/step key/cycle/record references/since/allowed input kinds |
| `inputs` | Ordered accepted input references awaiting application |
| `rejected` | Last twenty refusal summaries with input identity and reason |
| `control` | Explicit pause intent and stop-point state needed when no park is active |
| `delivery` | Current PR reference and close/merge record references |

Step keys are `cr/<stepId>` and `phase:<phaseId>/<stepId>`. Array positions are display and
pipeline-order metadata, not map identities. The definition is frozen for the CR and referenced
by its hash. Deliverable directories and session identities include the step key, cycle and
generation where needed to avoid reuse after a restart. A transport encoding translates these
keys through the existing deliverable-layout helpers; a literal slash in a state key does not
silently create a new on-disk layout.

The park kinds are `error`, `gate_blocked`, `no_verdict`, `exhausted`, `stepped_in`,
`session_cap`, `closer`, `environment`, `verdict_wait`, `ask_wait`, `stop_point` and
`preview_wait`. Cause is a typed machine-readable classification beside the human reason;
different kinds do not borrow a general resume boolean to release their waits.

`statusOf` derives the existing public `CrStatus` vocabulary from lifecycle, pause intent,
park and the frozen step's `statusOnEntry`. It does not replace the public statuses with a
generic `running`. `stepped_in` remains distinct and only a person's carry-on releases it.
Pausing a parked run retains the park; unpausing does not release that park without its proper
input. Terminal outcome takes precedence over pause and progress. The terminal transition
retires the actionable park and retains its evidence as terminal history; it preserves every
step, gate, panel, counter and outcome. Repeated terminal writes are idempotent.

The small facts include the maximum assurance raised by original and revised deliveries,
one-way-door facts, and the planner's phase count. Successful gates retain these facts for
later gates/phases. Payloads are not kept on the workflow state. `loadStepOutputsFn` reloads
each step's output from its accepted attempt, read only where the store placed it (the run its
progress is for, its phase instance, its parent round, a seat that is no panel member's, not
failed; anything else is logged and skipped, `acceptedRefusal`), and returns only the projection
the workflow reads:
`assuranceLevel`, `assuranceLevelPinned`, `oneWayDoor` and `depth`
(`core/domain/step-output-projection.ts`). If a whole payload is still needed, it is loaded
inside the activity that needs it. For example, `synthesizePhasesFn` loads the planner's output by
record id. So the size of a CR's history never reaches Temporal's blob limit.

### Gate memory, references and size

The existing `gate-cursor.ts` memory is retained for every park kind, not only an interrupted
gate. It carries accumulated producer/reviewer record references, the current failed-list
reference, revise-record references, the escalation-published bit, outstanding must-fix and
no-verdict facts, and producer-panel seats. A decision contains validator identity, its record
reference and verdict, not its full raw result.

Failed-list text currently includes verification output, reasons, anchors and person comments
(`core/review-protocol/failed-list.ts`). Preserve the exact ordered list in the activity output
that produced it, or in a persisted normalized bundle when it combines several records. State
holds a bundle/reference id and the small producer-routing facts needed by Phase 8. A person
verdict without an activity result is first retained on its durable source row. Loading the
list reconstructs the same entry ids and order used by revise `fixes`; it never abbreviates or
drops entries to meet a workflow payload limit.

Gate record sets reference a persisted bundle if their inline representation would grow too
large. This is evidence storage, not a second current-state machine. Completed cycles retain
their record/bundle references; bulky historical details are read through those references.
Serialization size is checked on candidate transitions, with a margin for an error park and
the bounded refusal list. A size failure is explicit and retains the previous valid state;
it never schedules work with an oversized seed or silently truncates evidence. The largest
fixture, long failed verification output and many panel seats must remain below the byte cap.

`reviewRounds` counts rounds in which a reviewer ran; `checkFailures` counts failed local
verification attempts. Their allowances are independent, frozen per CR, and retain explicit
grants separately from the assurance-derived base. Frozen validator roles identify which
dispatches count. A review reservation records the exact preallocated execution; the first
actual reviewer schedule charges that cycle once, before its result is awaited. Interrupted
same-cycle retries preserve the charge. A failed local check charges once for that cycle;
environment failures and other checks do not borrow the local-check lane. The execution cycle stays
monotonic even when checks fail without a review: attempt folder identity is distinct from
the number of review rounds consumed. A grant adds N rounds (default one) and records the
granting input, exact park, generation, step and cycle. Exhaustion retains the lane and next
action, so a grant can review an already-corrected delivery without another author retry.
Assurance escalation is published once per gate, preserved through parks. Historical prompt
and UI summaries use the budget captured with that cycle; absent historical counters stay unknown.
Capture and replay use the worker's workflow-generation interceptor, which also observes the
SDK scheduling boundary used by this accounting.

### Developer continuations

A running step retains bounded `activeExecutions` descriptors keyed by the actual activity
record. A continuation belongs to that exact CR, generation, execution epoch, workflow, step,
cycle and seat. Only a developer's single main seat is eligible. Completion, cancellation,
redo and owner replacement fence further reservations.

The host retains an accepted budget-ended partial submission as immutable evidence and keeps
it separate from a final delivery. A durable nudge records offered, sent or dropped status;
an offered-only recovery cannot turn a partial into a deliverable. The internal
`reserveContinuation` Update validates a small evidence header through an activity, serializes
reservations by owner, and checkpoints the per-step counter and immutable reservation ledger
before approving the next drive. Duplicate source/digest requests reuse their reservation;
changed evidence is refused. Frozen continuation count and the original deadline bound the
whole attempt. Hitting either parks `session_cap` with redo-only controls.

Saved drafts, accepted partials and fallback session anchors have separate purposes. An exact
answered ask or carried-on step-in can import progress into its authorized new record, while
old receipts and submit authority remain fenced. Segment usage and actual provider cost are
accounted once across resumes and fresh-session fallback.

### Automatic design correction

Before plan review, capture the exact accepted design and planner record identities from
their canonical opening steps. `deliveryRecordRef` changes only on accepted producer delivery,
including a successful in-gate revision; member records and record recency cannot select it.
Payload and obligation-ledger digests attest different parts of that exact base.

An upstream design finding from a frozen planner review retains one immutable correction
batch before either exhaustion or planner revision. It contains the complete ordered failed
list, rejecting-review provenance, exact accepted bases, design subsets, planner remainder,
assurance facts, retained gate budgets and exact old phase IDs. State stores compact operation
and incoming references. Missing or ambiguous frozen targets cause an explicit refusal.

Preparation captures documents and verifies exact-record immutable revisions before any
overwrite, then clears only captured session/intervention prefixes and supersedes only captured
old phase IDs. Resource guards prevent late cleanup from removing newer owners. It performs
no operator redo, Git reset, base refresh or worktree removal. The prepared stage is checkpointed
before the automatic suffix rewind and any corrected dispatch.

The scheduler reopens the earliest addressed design with its exact scoped base and findings,
runs its frozen reviews, then downstream design and planner work. Unrelated planner findings
remain in the planner subset. Assurance floors, pins and one-way-door facts survive; design
panels retain their member/consolidator contracts. Actual gate counts and explicit allowances
survive automatic rewind while old decisions are invalidated. New synthesized phase IDs have
new owners. Each addressed subset stays pending until its exact author delivery, then remains
delivered until its matching new review accepts it. Explicit person overrides retain their own
evidence. Immutable progress journals link those decisions to the original batch and survive
operator redo, recovery and terminal state through `designCorrectionHistoryRef`.
Cold-restore evidence loaders revalidate the operation, frozen definition, storage
bound and target after external awaits; no latest-record fallback is permitted.

Seed capture closes over those historical references before cutting its executable boundary.
Restore allocates record identities before copying cross-record inputs, remaps exact design
and review provenance, and retires current correction, control and execution leases. Historical
control decisions become immutable event evidence with their original owner; continuation
checkpoints retain their attested original bytes. Neither form grants authority to the new CR.

### Clearing table

| Operation | Changes | Preserves |
|---|---|---|
| Resume | Consumes the matching input and retires its park | Same step/cycle, memory, panel seats, counters, assurance |
| Resume exhausted | Adds the explicit round grant, then retires park | Spent rounds and every gate fact; no new implicit allowance |
| Override | Records who/why/input id, marks gate overridden, retires park | Gate evidence, failures and counters |
| Redo to T | Clears steps/gates/panels/counters/queued inputs from T onward in pipeline order; prepares anchors/interventions | Everything before T; old rows remain historical evidence |
| Recover restart | Allocates a new generation (`recoveryStarted`), seeds from the store's progress, applies the same suffix clearing at restart point | Everything before restart point; old generation is fenced |
| Cancel/complete | Records terminal outcome and retires active waits | All progress and evidence, kept in the store |

Returning to a CR-level planner/design step also removes later synthesized phase state. Redo
inside a phase clears that phase's suffix and all later affected phases. The planner is loaded
from the surviving designated planner record, not whichever numeric result index is highest.
The enclosing child-workflow step becomes pending while retaining its identity, references
and counters, so completed parent status cannot hide the reopened descendants. Earlier phases
and successful prefix steps keep their progress and evidence.
Stop-point arrival/release state resets when the target precedes the stop. `prepareRedoFn`
still owns branch reset, superseded phases, redo application and clearing session anchors and
step-in interventions; core computes what is invalidated without performing those effects.

Phase cleanup carries the exact old phase IDs from that clearing result, including when a
base conflict delays the redo. Supersession or reset and the redo's effects receipt commit
together after validating the current generation, execution epoch and cleared target. A
retry with an existing receipt does not reset later progress. A later conflict merge cannot
supersede the replacement phases that the same redo has already synthesized.

### Projection and generation protocol

Since workflow version 10 the progress is the CR store's (`_plans/one-cr-store.md` Phase 8;
[`arch.storage-layer`](storage-layer.md) → "The CR store"). `change_requests.cr` has `cr_id` as
primary key, `doc` jsonb (`CrView`; the progress is `doc.progress`, `{ state, updatedAt }`),
`generation`, `version`, the index columns and `updated_at`; `change_requests.cr_state` was folded
into it and dropped (`20261110500000_cr_progress`). Only `PrismaCrStore` writes it. Raw SQL names
the schema.

- Draft creation writes the change request's `cr` row and its initial progress in the creation
  transaction. Draft cancellation and a restart use the same store write (`progressWritten`,
  through `CrStoreStateProjection`) without starting a workflow.
- Initial active execution adopts its authorized generation. A checkpoint (`progressAdvanced`,
  the JSON ops from the progress the store last returned, `from: { generation, seq }`) advances
  only that generation with a strictly larger sequence. Its op id names the revision, so the same
  revision retried returns its receipt; the same op id with different changes is refused, and a
  stale document version is refused with the current document.
- Recovery moves to the next generation through `recoveryStarted` — the only change that moves
  `cr.generation` — after terminating the named old execution. An activity cannot select a larger
  number and take ownership: a write at another generation is refused for good. Restart seeds
  carry the new generation and the surviving progress; they cannot overwrite a newer restart.
- Event identity includes CR, generation and sequence (`cr.state.changed`, the id it always had).
  The event includes sequence, derived status and park metadata; the park's records are read from
  placement in the same transaction, never stored. An out-of-order write adds no new event or
  status change.
- After transaction commit the writer always notifies. A retry after commit but before notify
  therefore completes the side effect even when the progress is already stored: a repeat returns
  the events its first write appended.

Checkpoint marks a particular revision clean only after its write returns. Updates may arrive
while that activity awaits: a newer mutation remains dirty and is written before the next wait.
The store's progress comes back from every write and is what the run decides on, unless the run
moved on while the write was out. Store retries are safe; a DB outage leaves the workflow retrying
its checkpoint.

### Inputs and control

Use a discriminated input union for resume, verdict, ask answer, override, redo, step-in
carry-on and stop release. Pause/unpause and cancellation retain their established semantics
but also use the state contract: they cannot accidentally consume a park. Each input carries
an input id, source kind/id, generation and intended park id; a control valid outside a park
uses an explicit null park and a position/precondition token, never an omitted wildcard.
Round grants and overrides are distinct typed payloads. Source rows carry the full content.

The API authenticates and writes the source row first, then calls a Temporal Update with a
short deadline through `IWorkflowEngine`. Validators check shape without mutation. The
synchronous handler checks the current generation, park, allowed kind, source identity and
cycle, and returns accepted or refused. Refusals append a bounded summary to `rejected` in
the handler, because Temporal Update validators are read-only. Accepted inputs are queued
once, applied in order and checkpointed. A replay of the same input id returns its existing
result even after the park it answered has retired. Durable source disposition and Temporal
Update identity retain deduplication across continue-as-new; it is not limited to the last
twenty refused inputs.

A reconcile sweep resends source rows whose delivery/application is incomplete, idempotently.
A deadline before confirmed acceptance is reported as unconfirmed; it cannot honestly promise
that nothing changed if an Update may already have reached the worker. A confirmed unavailable
worker returns promptly with the projected state and the unapplied source row's disposition.
The UI does not report that work resumed until the Update/result or projection confirms it.
Pause and Cancel remain available when the execution is missing, closed, cannot replay or does
not acknowledge the Update. `stopped-workflow-controls.ts` stops an unresponsive execution by
its run id before applying the durable intent through the CR store. It rechecks the generation
and captured execution epoch, uses `acceptInput` / `clearFor`, retains cancelled park evidence,
and commits progress and the input receipt in one fenced write. Cancellation shares recovery's
ticket cleanup and terminal event. An unavailable Temporal service is not proof an execution
stopped; progress is never changed on that assumption.
A hard-paused execution resumes through `CrRecovery.redoFrom` at its current step, keeping earlier
work and advancing the recovery generation; Unpause is then delivered to that new execution.
CR-wide pause, unpause and cancel may issue one fresh intent after a durably refused stale
position/park envelope, provided the projected generation has not changed. The refused input
remains refused; the fresh checkpoint creates a distinct input identity. Park-specific resume,
verdicts, answers and carry-ons are never retargeted this way.

Redo instructions, preview and update-base choices remain on the redo request (the CR store's
`doc.redos`). The Update carries
its request identity and targeting metadata, not those documents. The existing
`rule.redo-through-a-request` and `arch.work-chains-and-dispatcher` describe v8's signal and
patch transport; their wording must be reconciled with this v9 contract before activation.

### Status writers found in the v8 implementation

| Existing writer | v9 destination |
|---|---|
| `infrastructure/temporal/activities/set-cr-status.ts` → `PrismaCrStateService.set` | The checkpoint write (`projectCrStateFn` in v9, `applyCrChangesFn` through the CR store since v10), replacing status-only writes and separate blocked publishes |
| `features/control.ts` cancellation before start | Draft terminal transition through projector |
| `core/pipeline/change-request-gateway.ts` `cancelDraft` | The same draft terminal path |
| `core/agent-interface/recovery.ts` `finishCancel` | Fenced terminal projection after terminating the named run |
| `infrastructure/data/prisma/PrismaChangeRequestService.ts` draft creation | Initial draft projection within creation transaction |
| `PrismaChangeRequestService.updateStatus` (calls found in test helpers) | Remove production escape hatch; fixtures explicitly create/project state |
| Manual non-determinism wedge recipe | Recovery service's terminal/restart path, not a direct status-column edit |

Stop-point, PR URL and timestamp compatibility columns become outputs of state transitions
where they describe current progress. Operational claims and source-row dispositions keep
their own concurrency contracts. No second service is allowed to advance projected progress.

### Document retention prerequisite

`CrDocumentRetention` writes rendered documents through `IProducedDocumentRepository` first and
then exports them: the worktree copy is the stored revision, written by `ICrFolderExport`
(`_plans/one-cr-store.md` 9.1). The repository retains immutable revisions and a latest-per-CR/path
view, without a document byte cap. Distinct step/cycle paths preserve each attempt. Capture
retains externally generated documents before cleanup; persistence failures prevent cleanup.
Storage ownership, shared content and CR-folder exports are described in
[`arch.storage-layer`](storage-layer.md).

| Writer | Documents to retain |
|---|---|
| `infrastructure/data/prisma/PrismaArtifactPersister.ts` | Canonical artifact, step/cycle copy, `output.md` |
| `core/deliverables/produce.ts` `deliverStepFiles` | `result.md`, `result.json`, failure/end markers, override files; covers headless and human delivery |
| `core/pipeline/start-change-request.ts` | Rendered `requirements.md`, including carried predecessor context |
| `infrastructure/agents/execution/human-loop.ts` | Step `instructions.md` |
| `core/reconcile/write-rejection.ts` | Step `rejected.md` |
| `core/deliverables/plan-file-store.ts` `CrStorePlanFileStore` | Every final/current `plan.yaml` update, rather than only the initial planner artifact; read from the store, never the worktree |

The CR-document retention port routes these writers through one persistence seam. Documents
generated externally by a person's git delivery are captured when reconciliation accepts the
delivery. Store failures must prevent declaring retention complete; cleanup requires complete
retention for every reader-needed path. Required documents retain their full content, with an
explicit failure if persistence is impossible. Do not weaken the availability promise by falling
back to whatever is now on the target branch.

`features/snapshot.ts` reads CR documents through retained storage even while the worktree exists.
`IWorkspace` confines CR-folder writes. Every stored revision is an export entry on the change
request's outbox; a step's delivery writes only its own attempt's entries into the worktree, never
commits them, and marks them exported once written. No `state.json` or `.retained/` is written. Export files never derive current progress,
and nothing reads them back as a source.
`PrismaCrSnapshotService.planFor` reads projected progress and retained planner output.
File content/listing and plan progress remain available through these durable owners. Ordinary
source-code citations remain git reads and are not evidence that a CR document was retained. Target code-map writes in
`core/activities/developer/functional-areas.ts` are repository changes, not CR document output.

### Readers and availability

`CrStateReader` returns typed state, generation, sequence and update time. Live `getState`
returns the same shape for consistency tests only. Remove `getProgress`, records-derived live
step/cycle inference and current-park inference from events. Historical park analytics and
audit timelines may still read their immutable events; they cannot choose the active park.

The published reader boundary also decodes stored checkpoint wrappers for callers that must
read inside an existing transaction. It validates the requested CR identity, schema and state
invariants, generation and sequence before deriving status. Work-item guarded completion
locks linked CR rows in sorted order, then reads their checkpoints in that same transaction;
the projector takes conflicting locks on those rows. An existing CR without a valid checkpoint
cannot authorize completion. A deleted linked CR remains a dangling link. Timing reports and
number lookups derive their displayed CR status through the same strict boundary.

| Reader family | Migration surface |
|---|---|
| Snapshot, current plan, gate budget | `PrismaCrSnapshotService`, fake snapshot service, `core/pipeline/gate-budget.ts` |
| Dashboard, Dispatcher, summaries | `core/pipeline/in-flight/pipeline-view.ts`, dispatch current-park callers |
| Current problem/park | `core/domain/park.ts`, `shared/core/domain/problem.ts`, park triage state/suggestion/staleness/action labels |
| HTTP and MCP state | `features/control.ts` workflow-status; agent-interface explain/now/waiting/ticket/act-alone tools |
| Controls and reconciliation | `dispatcher-control.ts`, `override-review.ts`, `park-resumer.ts`, `core/step-in/StepInService.ts`, `core/pipeline/release-change-request.ts`, `core/reconcile/reconcile-ticket.ts` |
| Recovery and seeds | `core/agent-interface/recovery.ts`, `infrastructure/seeds/SeedService.ts` |
| Work-item guarded completion | `work-tracking/infrastructure/data/prisma/work-items/PrismaWorkItemStore.ts` |
| Timing and number lookups | `infrastructure/data/prisma/PrismaCrTiming.ts` |
| Invariant checks | `platform/features/invariants/invariantOracle.ts` |
| Browser progress | `features/plan-progress/live-step.ts`, `derive.ts`, `components/cr-detail/gateCycleModel.ts`, `CrLiveView.tsx` |
| Document/file readers | `features/snapshot.ts`, snapshot plan reader, `ProducedDocumentRepository` consumers |

Every family must answer in every column below; tests cover each family, not merely the port.

| State or outage | Required answer |
|---|---|
| Running | Projected position, cycle and budgets at the last checkpoint |
| Each park kind | Exact park identity, cause, cycle, allowed actions and referenced evidence |
| Worker stopped | Same answer with generation/seq/time and separate worker availability |
| Workflow cannot replay | Same projected answer plus health's stuck diagnosis |
| Closed | Terminal outcome and retained progress/evidence |
| Worktree removed | Same state, document content and step-file listing from retained storage |
| After recovery restart | New generation, retained prefix and cleared suffix |
| After version bump / old queue | Frozen old application remains available until drain; new readers activate only after projection/backfill prerequisites |

Health is separate from state. A stale checkpoint is labelled “as of” its sequence/time;
unavailable health must not erase state or claim that an idle worker is conclusively down.

### v8 preservation, migration and activation

The operator requires local CR8/12/13/14 to finish on v8. Before Phase 3 code edits, freeze
the exact pre-v9 runtime and application mounts outside the editing tree. Preserve local's
DATA_DIR/SOURCE_ROOT, database, Temporal namespace, queue, SSH and governed-product mounts.

- Pin API and worker source/config, Prisma files, scripts/fixtures, both workspace package
  `dist` mounts, web source/config and `_docs/prompts`. Disable compose `develop.watch` for
  API and web. Source-only freezing is insufficient: rebuilding schemas changes their mounted
  exports immediately.
- Use a local-only overlay with explicit frozen source mounts and `develop: !reset null`.
  Inspect its resolved configuration, then recreate only local `api`, `worker` and `web` from
  that frozen tree after a green v8 replay. Never take local infrastructure down: develop
  shares its Postgres, Redis and Temporal. Keep the overlay in every local app restart path.
- The commented `worker-prev` service inherits editable `api-volumes`; merely enabling it or
  setting `TEMPORAL_TASK_QUEUE=rogo-v8` does not freeze its code. A previous worker requires
  the old image/source, old dependency/schema outputs and old mounts together.
- Run all v9 proof on owned isolated stacks until these CRs drain. Do not restart the local
  worker onto v9 or serve projection-only readers against the unprojected active v8 CRs.

The command shape, after preparing the frozen mounts and confirming replay, is
`docker compose -p rogo-local --project-directory <editing-clone> --env-file <editing-clone>/.env
-f <editing-clone>/docker-compose.yml -f <editing-clone>/docker-compose.override.yml
-f <frozen-overlay> up -d --no-deps --no-build --force-recreate api worker web`.
Retain any additional box-local compose overlays from the existing configuration. Inspect
resolved mount sources and disabled watch before executing; do not print resolved secret
values. Pin the existing v8 images rather than letting this command build from later edits.

The deployment guard already refuses a workflow-version change with CRs in flight. Prefer
drain before reader cutover. If an environment must run both versions, keep its old application
and controls isolated alongside `worker-prev`; v8 does not implement v9 Updates or the new
projection, so a bare old worker cannot satisfy the new reader contract. An active-v8
projection bridge is not implicitly authorized by terminal backfill or invented on read.

Backfill draft and closed CR projections from their existing records before activating new
readers. Preserve known terminal outcome, PR and recorded progress; missing historical details
are explicitly unknown, not manufactured round-one data. Backfill retained documents from
surviving worktrees/git/record renderers where possible and record unrecoverable historical
gaps. No backfill can honestly recover an unmerged deleted file with no surviving source.

v9 seeds use `seed: CrState`, replacing `seed.priorResults`. Recovery seeds come from the
projection and clear anchors/interventions at the restart point. Continue-as-new checkpoints
first, waits for accepted Update handlers to settle, and carries the same state/generation
and input deduplication contract to the new execution. It does not reset counters or parks.
The workflow-version bump is 8 → 9 once for the change. Preserve all twelve patch ids with
`deprecatePatch` under the repository's workflow rules; new-version behavior is unconditional.

### Build order and proof

1. Confirm this design and the local freeze before modifying active workflow/readers.
2. Build the pure schema/core and unit specs for every clearing row and invariant.
3. Add the projection table/writer, with retry, generation fencing, out-of-order sequence and
   notification-after-retry specs. Complete the document-retention prerequisite.
4. Move workflow position, step-key maps, gate memory, panels, parks and input handling onto
   state; add output loading, seeded recovery, Updates and continue-as-new in v9.
5. Move every reader family to the projection and remove current-state derivations.
6. Drain/isolate old executions, backfill and verify readiness before activating new readers.

Specs cover every park kind in rounds 1–3; same-cycle resume and producer count; single
escalation; exhausted grants/override; revise-raised assurance reaching later gates/phases;
redo to design/planner after planning; wrong-park verdict/answer/carry-on refusal; projection
and query consistency; recovery/continue-as-new; byte size; all reader availability rows;
and retained document listing/content after worktree removal.

Capture a fresh v9 replay corpus with each park kind, a round-two park and continue-as-new.
Per-phase gates are `pnpm check` and owned `e2e:smoke`; Phase 3 also requires `check:all`.
Run replay before any worker restart, preserving the local freeze until drain. Phase 5's
round-two environment-park proof verifies that the same step resumes in round two. The
real-model `cr:test` is the later release gate on develop, never a plan phase or a substitute
for these local/owned-stack proofs.

## Rationale

- v8's call stack retains a gate until normal return, but most park/re-entry paths recreate it.
  A first-class gate state preserves the same memory across every wait and restart.
- One transaction and generation fencing prevent both torn status/event updates and an old
  execution overwriting recovery progress. Notification-on-retry closes the post-commit gap.
- Reference-only state keeps Temporal payloads small while retaining exact evidence and
  allowing readers to answer after the workflow or worktree disappears.
- Intake and run analysis each wrap one activity and already store entity-specific terminal
  results (`crIntakeHeadlessWorkflow.ts`, `runAnalysisWorkflow.ts`). Neither has CR gate,
  phase or park semantics; importing this model would create a second owner for those entities.
