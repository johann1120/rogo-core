import type { BudgetContinuationStop } from '../../../agent-execution/core/ports/BudgetContinuations.port.js';
import type { FlowSelection } from '../doer-flows/shared/flow.js';
// Workflow + phase domain shapes for the Phase 5 Temporal interpreter.
// Lives in core/ so workflow files + activities + services can speak the
// same vocabulary without leaking Prisma or Temporal types.

import type {
  CrCauseKind,
  CrGateValidatorRole,
  CrProgressPark,
  CrSignalOutcome,
  CrStatus,
  InFlightState,
  TicketKind,
  WorkItemStatus,
  WorkSignalDecision,
} from '@rogo/api-schemas';
// The status vocabulary lives in @rogo/api-schemas (Phase 8) — one enum for
// the wire, the domain, the workflow projection and the web.
import type { PanelRole } from './activity-panel.js';
import type { PhaseCloserBlock } from './phase-closer-block.js';

export type { CrStatus } from '@rogo/api-schemas';

export type PhaseStatus =
  | 'pending'
  | 'in_progress'
  | 'completed'
  | 'failed'
  | 'blocked'
  | 'cancelled';

export type StepKind = 'activity' | 'gate_cycle' | 'child_workflow';

// What a row that dispatches a doer/reviewer level carries of the level's declaration
// (plan-review-on-the-shared-doer-reviewer-base 5.2), written when the step tables are built
// (`doer-reviewer/gate-rows.ts`), so the workflow and every reader of a frozen row read them off the
// row — never off a declaration, never off an activity type. Absent on a row frozen before them:
// such a row reads as the legacy answers (`pipeline/legacy-row-declarations.ts`).
export interface LevelRowDeclaration {
  completionInput?: import('./completion-input.js').CompletionInput;
  completionPolicy?: import('../doer-reviewer/completion-sources.js').CompletionDeclaration;
  // The doers of every level this one builds on, root first (its `parent` chain and each
  // `parentWhenSkipped`): the architect and the detailed design under the planner's gate.
  upstreamProducers?: string[];
  // Whether the level's gate routes a design correction to an upstream doer (the planner's).
  routesDesignCorrections?: boolean;
  // Whether the level's doer's run continues over a budget ceiling (the developer's).
  continuesAcrossBudget?: boolean;
  stepSources?: string[];
  upstreamThroughLevel?: string;
}

export interface ActivityStepConfig extends LevelRowDeclaration {
  statusOnEntry?: CrStatus;
  // No per-step retry policy: a failed step PARKS the CR (`blocked`, with the
  // error as the reason) and Resume re-runs it — architecture-review Phase 5.
  // How long a HUMAN step waits before proceeding on defaults — a Temporal
  // duration string ('7 days', '4h'). Design-stage req §36: a blocking
  // requester question parks the workflow, and a park with no stated end is
  // how a change request quietly dies. Only steps that seed one get a timer;
  // every existing human step still waits unbounded (**O**).
  // Facts this step states outright — the things an activity is TOLD rather
  // than allowed to infer (design-stage req §12). Merged over the facts the
  // interpreter derives, so a step that spells one out wins.
  parameters?: Record<string, unknown>;
  // Not run at these triage depths (design-levels-adoption 9.1): the detailed design and its review
  // at `minimal`. Absent — every definition frozen before it — the step always runs.
  skipAtDepth?: StepDepthSkip;
  // Parameters told on top of `parameters` at a triage depth (design-levels-adoption 9.2): the
  // planner told no detailed design ran at `minimal`. Absent: `parameters` alone, at every depth.
  depthParameters?: StepDepthParameters;
  selectsTests?: boolean;
}

// The triage depths a step is read against (`designDepthSchema`): spelled out, never an index.
export type StepDepth = 'minimal' | 'full';

// A step skipped at the triage depth read off one earlier step's output (`depth`, hoisted by the
// design triage) — the same shape as `depth_overrides.source_step`.
export interface StepDepthSkip {
  sourceStep: number;
  depths: StepDepth[];
}

// Parameters a step is told at one triage depth, merged over its own.
export interface StepDepthParameters {
  sourceStep: number;
  minimal?: Record<string, unknown>;
  full?: Record<string, unknown>;
}

export interface GateCycleDepthOverrides {
  // Index of the step whose outputData hoists `depth` — the triage step.
  sourceStep: number;
  overrides: Partial<
    Record<
      'minimal' | 'full',
      {
        maxCycles?: number;
        onExhausted?: 'pass' | 'block';
      }
    >
  >;
}

// Which reviewers run at each assurance level (review-levels Phase 3).
//
// This is the mechanism `depth_overrides` could never be: depth keys only
// `minimal`/`full` and can change only cycle counts, so it cannot swap WHO
// reviews — and swapping the reviewer is the entire ladder. Depth overrides
// stay, for the cycle budget they already own.
export interface GateCycleValidatorsByLevel {
  1: [string, ...string[]];
  2: [string, ...string[]];
  3: [string, ...string[]];
}

export interface GateCycleStepConfig extends LevelRowDeclaration {
  doerFlow?: FlowSelection;
  // A review-only gate has no author to revise between rounds.
  retryProducer?: boolean;
  statusOnEntry?: CrStatus;
  producerActivityType: string;
  // Every validator this gate can run, at any level — the union when
  // `validatorsByLevel` is present. `collectActivityTypes` classifies
  // assignees from this up front, so it must name them all whichever level
  // the gate ends up at.
  validatorActivityTypes: [string, ...string[]];
  // Frozen declared purpose; runtime ordering and budgets never infer it from a type name.
  validatorRoles?: Record<string, CrGateValidatorRole>;
  // The per-level selection. Absent = the gate runs `validatorActivityTypes`
  // at every level, which is exactly how every frozen definition snapshot
  // recorded before this field existed still behaves.
  validatorsByLevel?: GateCycleValidatorsByLevel;
  // The doer/reviewer level the gate reviews (`level_id`), the level it builds on (`level_parent`,
  // null: the top level) and the one it builds on when that parent's row was skipped at the
  // triage's depth (`level_parent_when_skipped`) — the declaration's, frozen on the row
  // (plan-review-on-the-shared-doer-reviewer-base 3.1). Absent on a row frozen before: the
  // workflow then hands no upstream ids (`workflows/upstream.ts`).
  levelId?: string;
  levelParent?: string | null;
  levelParentWhenSkipped?: string;
  // Index of the step whose outputData carries the BASE assurance level (the
  // design triage). Absent = the base is the max over every step result the
  // gate can see, which is what a phase gate needs — it cannot name a step
  // index in the CR workflow at all, and reads its base from the level the
  // CR resolved before entering the phase.
  levelSource?: number;
  maxCycles: number;
  // Which frozen policy supplies this code-defined gate's rounds. Custom definitions may
  // retain an explicit budget by omitting this field.
  cycleBudget?: 'review' | 'final_review';
  l1MaxCycles?: number;
  maxCheckFailures?: number;
  approvalPolicy: 'all' | 'majority';
  onBlock: 'notify_human' | 'fail';
  // Phase 10 — what a spent cycle budget means: 'block' parks the CR (the
  // default) and 'pass' lets it through, which a must-fix comment vetoes.
  onExhausted?: 'pass' | 'block';
  // Optional display name authored in the workflow definition. The UI renders
  // this verbatim instead of composing a title from the activity types.
  label?: string;
  // Whether this gate offers the L1 discount at all (five-signal-design-triage
  // Phase 3): at assurance level 1 it runs two cycles that pass on exhaustion
  // instead of the stated budget that blocks. Absent/false = the stated budget
  // always applies — a gate that parks rather than passes says so here, and the
  // level does not overrule it.
  discountable?: boolean;
  // SUPERSEDED by `discountable` — kept for definition snapshots frozen before
  // that change, which still resolve their budget through it. New tables do not
  // write it. Remove once no such snapshot can still be running.
  depthOverrides?: GateCycleDepthOverrides;
  // Not run at these triage depths (design-levels-adoption 9.1), as its producer's step.
  skipAtDepth?: StepDepthSkip;
}

export interface ChildWorkflowStepConfig {
  statusOnEntry?: CrStatus;
  // 'phase' — synthesize phases and loop phaseWorkflow (the historic branch).
  // 'request_intake' — only in a pre-4c CR's frozen definition; never run (4h).
  workflowKind: 'phase' | 'request_intake';
  // Only meaningful for workflowKind 'phase'.
  iterateOver?: 'phases';
}

interface BaseStepRow {
  id: string;
  stepIndex: number;
  nextStepIndex: number | null;
}

// Discriminated union — TS narrows automatically on `step.kind`. The loader
// activity parses raw `config` JSON through the matching zod schema before
// constructing one of these (P5-D18), so workflow files never call zod.
export type WorkflowStepRow =
  | (BaseStepRow & { kind: 'activity'; activityType: string; config: ActivityStepConfig })
  | (BaseStepRow & { kind: 'gate_cycle'; activityType: null; config: GateCycleStepConfig })
  | (BaseStepRow & { kind: 'child_workflow'; activityType: null; config: ChildWorkflowStepConfig });

export interface WorkflowDefinitionRow {
  id: string;
  name: string;
  kind: 'cr' | 'phase';
  version: number;
  scopeLevel: 'global' | 'client' | 'customer' | 'repository' | 'change_request';
  scopeId: string | null;
  steps: WorkflowStepRow[]; // pre-sorted by stepIndex
}

export interface StepExecutionResult {
  finding?: CrProgressPark['finding'];
  parkOutcome?: import('./step-park-outcome.js').StepParkOutcome;
  status: 'success' | 'failed' | 'blocked' | 'waiting';
  activityRecordIds: string[];
  // Exact failed calls that caused this park, excluding retained successes and older rounds.
  failedRecordIds?: string[];
  // A typed target-base check refused the call before its reviewer/author could run.
  baseCheckFailure?: 'conflict' | 'unchecked';
  outputData: Record<string, unknown> | null;
  errorMessage?: string;
  // What kind of failure the failed call was, beside `errorMessage`
  // (_plans/failure-logging-and-diagnosis.md, 2.2). The reason text keeps its leading words —
  // decision code reads them — and this says the rest; the park's reason evidence saves it.
  failure?: StepFailure;
  // Set when the step stopped because its run was interrupted, not because it failed
  // (_plans/mvp-rework/01-session-resume.md, Decision 7): the park says so (`CrBlockedData.cause`)
  // and the next drive of the seat resumes the session the interruption left.
  interrupted?: StepInterruption;
  // Set on a `blocked` result when a person stepped into the step's run and it stopped
  // (_plans/mvp-rework/04-join-any-session.md): the step parks `stepped_in` and waits for the
  // person's carry-on, never for a Resume.
  steppedIn?: StepSteppedIn;
  budgetContinuationStop?: BudgetContinuationStop;
  // Set when a person's verdict settled the step (`settle`, shared-steps.ts): what tells a
  // person's approval from a headless reviewer's in the raw result (`integrationDecisionOf`).
  byPerson?: true;
}

// A failed activity call's kind, as the workflow read it from Temporal's failure
// (_plans/failure-logging-and-diagnosis.md, 2.2). Plain JSON, bounded, never a stack: it rides in
// workflow evidence.
export interface StepFailure {
  // The type of the error that gave the innermost message (`TimeoutFailure`, `ApplicationFailure`, …).
  type: string;
  // application | timeout | server | cancelled | terminated | unknown.
  failureKind: string;
  // A TimeoutFailure's type (`START_TO_CLOSE`, `HEARTBEAT`, …).
  timeoutType?: string;
  nonRetryable?: boolean;
  // ApplicationFailure.type — the thrown error's name when Temporal converted it.
  applicationType?: string;
  // The step's activity type, as the call site knew it.
  activityType: string;
  // The underlying text, when the reason is a fixed one that drops it (an interruption's).
  message?: string;
}

// Who stepped into a step's run: the step-in's row id and the person's `sub`.
export interface StepSteppedIn {
  stepInId: string;
  by: string;
}

// Why a run was interrupted: the worker shut down under it (a graceful shutdown cancels the
// attempt, or the attempt missed the force time), or its heartbeat stopped (a hard death of the
// worker: SIGKILL, OOM, host loss). A start-to-close timeout is the step's ceiling, never this.
export const STEP_INTERRUPTION_CAUSES = ['worker_shutdown', 'heartbeat', 'lease_lost'] as const;
export type StepInterruptionCause = (typeof STEP_INTERRUPTION_CAUSES)[number];

// Whether a park's cause code is an interruption — the one list every reader of a park asks, so
// a new cause is resumed like the others. `interrupted` and `heartbeat_timeout` are codes older
// parks carry.
export function isInterruptionCode(code: string): boolean {
  return (
    code === 'interrupted' ||
    code === 'heartbeat_timeout' ||
    (STEP_INTERRUPTION_CAUSES as readonly string[]).includes(code)
  );
}

// The seat the interrupted run sat in, as the workflow called it: the workflow's own step id, the
// phase, the gate cycle and the panel member. The activity type is always known.
export interface StepInterruptionSeat {
  stepId: string | null;
  phaseId: string | null;
  cycle: number | null;
  activityType: string;
  member: string | null;
}

export interface StepInterruption {
  cause: StepInterruptionCause;
  seat: StepInterruptionSeat;
}

// Mirrors the Prisma ImplementationPhase row that we care about in workflow code.
export interface PhaseRow {
  id: string;
  changeRequestId: string;
  phaseNumber: number;
  phaseName: string;
  status: PhaseStatus;
  description: string | null;
  // Set by phase_committer (Phase 8); read back by phase_closer to assert a
  // commit exists. null when the phase produced no diff.
  commitSha: string | null;
}

// Every workflow event type, as a runtime list (model-step-tools 1.3): a tool filter over events
// takes these as an enum.
export const WORKFLOW_EVENT_TYPES = [
  'cr.state.changed',
  // The CR store applied a change (_plans/one-cr-store.md, 3.4): which change, at which version and
  // generation, under which operation id. Appended with the document, in its transaction.
  'cr.fact.changed',
  'cr.activity.started',
  'cr.activity.completed',
  'cr.activity.blocked',
  'cr.gate.cycle.iterated',
  'cr.gate.max_cycles',
  // A depth override was discarded because the design records a one-way door
  // (design-stage req §31): the gate runs its full config instead of the
  // scaled-down one, and the reviewer is told why.
  'cr.gate.escalated',
  // G3 — a reviewer approved while the deterministic verifier rejected in the
  // same gate cycle: a probable false-success, surfaced as a first-class signal.
  'cr.review.suspected_false_success',
  // review-levels Phase 6 — an L3 rejection whose every finding died in the
  // refutation stage. The cycle passes, and the kills are on the record: a
  // reviewer whose findings keep dying is exactly the signal the levels are
  // meant to be tuned on.
  'cr.gate.findings_refuted',
  // pipeline-efficiency #8 — a design-gate round left out a concern lens
  // (cost, security, ops) the change did not need. Carries each skipped
  // lens's reason and why each lens that ran is there.
  'cr.gate.lens_skipped',
  // An operator overrode a parked review gate (_plans/review-override.md).
  'cr.gate.overridden',
  // design-review-convergence 8.4 — reviewers asked questions before their verdict; the doer's
  // answer run delivered (or did not) and the asking reviewers ran again with the answers.
  'cr.gate.questions_answered',
  // design-review-convergence 8.5 — a reviewer kept a thread disputed after two `disagree`
  // replies: the gate parks for a person instead of another cycle.
  'cr.gate.threads_escalated',
  'cr.phase.started',
  'cr.phase.completed',
  'cr.phase.failed',
  'cr.workflow.completed',
  'cr.workflow.failed',
  'cr.workflow.cancelled',
  'cr.blocked',
  // The stop point (_plans/mvp-rework/10-cr-orchestration.md): the run arrived at its stop and
  // waits to be released into implementation; then it was released.
  'cr.stopped',
  'cr.stop.released',
  // A person stepped into a running step and the CR waits for their carry-on (04).
  'cr.stepped_in',
  'cr.human.requested',
  'cr.human.resolved',
  // Request-intake child workflow (request-intake design §2.3): the
  // structured draft was submitted and awaits the owner's confirm.
  'cr.assessment.submitted',
  // "This CR moved" — the bare signal behind the page's live updates
  // (ICrChangeNotifier). Carries the new `revision`; folds nothing. The
  // archiver skips it; the fan-out forwards it.
  'cr.changed',
  // A developer's `report_step` call (`plan-phases-and-steps.md` Design §4)
  // — folded by the web into `plan.phases[].steps[]`.
  'cr.step.reported',
  // The CR's final run record is sealed (_plans/cr-retro/run-analysis-service.md,
  // 4.7), delivered from the sealed outbox: the Run Audit Service starts here.
  'cr.run_record.sealed',
  // A retrospective of the CR's run ended, finished or failed; a follow-up question in one was
  // answered (or failed); a person decided on a finding
  // (_plans/cr-retro/run-retrospective-service.md, 4.6). Announced by the reconciler, at least
  // once: the page and the bots' feed are idempotent on them.
  'cr.retrospective.finished',
  'cr.retrospective.answered',
  'cr.finding.decided',
  // The Run Audit Service wrote a sealed record's audit (_plans/cr-retro/improvement-bot.md, 2.1).
  'cr.run_audit.audited',
  // An analysis a System asked ended, answered or failed (_plans/cr-retro/improvement-bot.md,
  // 2.1): the bot polls no more. Its `changeRequestId` is the analysis's first CR, or ''.
  'run_analysis.answered',
  // `preview_deploy` found every preview lease taken and waits for one
  // (_plans/rogo-preview-cap-and-build.md, 2.3): published on entering the wait
  // and again only when the holders change. Data: `CrPreviewWaitingData`.
  'cr.preview.waiting',
  // The wait ended — the lease was taken (or the step no longer needs one).
  'cr.preview.slot_taken',
  // A change request's signal (_plans/change-request-agent-interface.md, 5.2–5.4): a change of
  // cause, or a terminal outcome, from the signal outbox. Hooked by bots. Data: `CrSignalData`.
  'cr.signal.needs_you',
  'cr.signal.stuck',
  'cr.signal.failed',
  'cr.signal.stranded',
  'cr.signal.ready',
  'cr.signal.ended',
  'cr.signal.finished',
  // A work item's signal (_plans/work-tracking-agent-interface.md, 4.1): its change requests all
  // completed, a plan rework moved a started one, it went quiet, or a System's proposal was
  // decided. Hooked by bots. Data: `WorkSignalData`; `changeRequestId` is the subject CR (the
  // closing CR, the moved CR) or ''.
  'work.signal.ready_to_close',
  'work.signal.plan_moved',
  'work.signal.stale',
  'work.signal.proposal_decided',
  'work.signal.proposal_created',
] as const;

export type WorkflowEventType = (typeof WORKFLOW_EVENT_TYPES)[number];

// Why a `cr.changed` was published — for logs and the client's telemetry,
// never for branching: every reason means the same thing, refetch.
export type CrChangeReason =
  | 'cr.status'
  | 'cr.details'
  | 'cr.started'
  | 'activity.started'
  | 'activity.completed'
  | 'activity.failed'
  | 'phase.status'
  | 'phases.synthesized'
  | 'ticket.opened'
  | 'ticket.resolved'
  | 'ticket.cancelled'
  // The reconcile's own end-of-seam bump, after the verdict is projected —
  // distinct from the ticket adapter's `ticket.resolved` so the two can be
  // told apart in a call log.
  | 'verdict.projected'
  | 'session.changed'
  | 'assessment.persisted'
  | 'step.reported'
  // A redo request written, and prepared by the workflow (stage 4, 9a).
  | 'redo.requested'
  | 'redo.prepared'
  // A restart closed every earlier run's live fact and kept the rest (activity-data-model Phase 6).
  | 'restart.closed'
  // The stop point (10): the run arrived at, left or passed its stop (`recordStopPoint`); a release
  // was asked for (`releaseChangeRequest`).
  | 'cr.stop_point'
  | 'cr.released'
  // A merge conflict with the target branch stored (merge-conflict-with-main 1.5), Claude's
  // proposals for it (2.3), a person's decision on one conflict, Claude asked again after its
  // proposal failed, and its merge written (4.1, 4.2).
  | 'base_conflict.found'
  | 'base_conflict.proposed'
  | 'base_conflict.decided'
  | 'base_conflict.requeued'
  | 'base_conflict.resolved'
  // A park's triage answered or gave up (_plans/jev/jev-pilots-implementation.md 4.2): the
  // page reads its suggestion again.
  | 'decision.park_triaged'
  // A CR entered or left the wait for a preview lease
  // (_plans/rogo-preview-cap-and-build.md, 4.2): its `previewWait` moved.
  | 'preview.waiting'
  | 'preview.slot_taken';

// `cr.preview.waiting`'s data: who holds the leases this CR waits for, and the
// effective max when it last checked. `since` is when this CR started waiting.
export interface CrPreviewWaitingData {
  holders: { changeRequestId: string; repositoryName: string; number: number }[];
  max: number;
  since: string;
}

export interface CrChangedData {
  revision: number;
  reason: CrChangeReason;
}

// `cr.step.reported` — a developer's `report_step` call
// (`plan-phases-and-steps.md` Design §4). `phaseId` is the phase ROW id (the
// envelope's own `phaseId` carries it too, for the archiver);
// `planPhaseId`/`stepId` are the ids as they appear in `plan.yaml`, which is
// what the web's fold keys on.
export interface CrStepReportedData {
  phaseId: string;
  planPhaseId: string;
  stepId: string;
  status: 'in_progress' | 'done' | 'blocked';
  note?: string;
  files?: string[];
  startedAt?: string;
  doneAt?: string;
  activityRecordId: string;
  occurredAt: string;
}

// `cr.run_record.sealed`'s data. Its `eventId` is `run-record:<recordId>`, so a
// redelivered outbox row is the same event.
export interface CrRunRecordSealedData {
  recordId: string;
}

// `cr.retrospective.finished`'s data: the state it ended in.
export interface CrRetrospectiveFinishedData {
  retrospectiveId: string;
  typeId: string;
  state: 'finished' | 'failed';
}

// `cr.retrospective.answered`'s data: the follow-up, by its place in the retrospective.
export interface CrRetrospectiveAnsweredData {
  retrospectiveId: string;
  seq: number;
  analysisId: string;
  state: 'answered' | 'failed';
}

// `cr.finding.decided`'s data.
export interface CrFindingDecidedData {
  retrospectiveId: string;
  findingId: string;
  decision: 'accepted' | 'not_now' | 'fixed';
  workItemId: string | null;
}

// `cr.run_audit.audited`'s data. Its `eventId` is `run-audit:<auditId>`.
export interface CrRunAuditAuditedData {
  recordId: string;
  auditId: string;
  checkSet: string;
  blockingFailed: number;
  advisoryFailed: number;
  complete: boolean;
}

// `run_analysis.answered`'s data: published only for an analysis a System asked. Its `eventId`
// is `run-analysis:<analysisId>`.
export interface RunAnalysisAnsweredData {
  analysisId: string;
  systemId: string;
  customerId: string;
  state: 'answered' | 'failed' | 'unavailable';
  kind: string | null;
}

// `cr.signal.*`'s data (`crSignalDataSchema` in `@rogo/api-schemas`): ids, the state, the cause, the
// suggested tool, a pending approval request, the outcome or the PR — scalars only, and never
// record content (rule.bot-hooks-signed-and-scoped).
export interface CrSignalData {
  // The signal outbox row.
  signalId: string;
  changeRequestId: string;
  customerId: string;
  state: InFlightState;
  // The cause's kind and key; null on `ended` and `finished`.
  causeKind: CrCauseKind | null;
  causeKey: string | null;
  suggestedTool: string | null;
  // Linked as `approvals` in a hook.
  approvalRequestId: string | null;
  // That request's web page (`ApprovalService.view(...).approveUrl`); null without one.
  approveUrl: string | null;
  // `cr.signal.ended` only.
  outcome: CrSignalOutcome | null;
  // `cr.signal.finished` only, when there is a PR.
  prUrl: string | null;
  // A Dispatcher stall's `cr.signal.stuck` only (dispatcher-keeps-work-moving 5.4): the one action
  // and its evidence (ids and kinds). Absent on every other signal.
  stall?: { action: string; evidence: Record<string, unknown> };
  mergeOrder?: {
    pairKey: string;
    leftChangeRequestId: string;
    rightChangeRequestId: string;
    firstChangeRequestId: string | null;
    degree: number;
  };
}

// `work.signal.*`'s data (`workSignalDataSchema` in `@rogo/api-schemas`): ids, display numbers,
// the customer (always — a work-item signal often has no CR to find it by), the state, the
// suggested tool and a pending approval request — scalars only, lists counted, and never record
// content: no title, no text (rule.bot-hooks-signed-and-scoped). The event id is
// `work-signal:<causeKey>`.
interface WorkSignalBase {
  // The signal outbox row.
  signalId: string;
  customerId: string;
  causeKey: string;
}

interface WorkItemSignalBase extends WorkSignalBase {
  workItemId: string;
  // `E-3`
  workItemNumber: string;
  state: WorkItemStatus;
  // Linked as `approvals` in a hook.
  approvalRequestId: string | null;
  approveUrl: string | null;
}

// `work.signal.ready_to_close`.
export interface WorkSignalReadyToCloseData extends WorkItemSignalBase {
  // The CR whose completion made it true; null when a link or an unlink did.
  changeRequestId: string | null;
  suggestedTool: 'mark_done';
  changeRequestCount: number;
  uncoveredCount: number;
}

// `work.signal.plan_moved`.
export interface WorkSignalPlanMovedData extends WorkItemSignalBase {
  changeRequestId: string;
  // `CR-4`
  changeRequestNumber: string;
  planVersion: number;
  suggestedTool: string;
}

// `work.signal.stale`.
export interface WorkSignalStaleData extends WorkItemSignalBase {
  // ISO 8601: the start of the quiet window.
  quietSince: string;
  days: number;
  changeRequestCount: number;
  suggestedTool: 'explain_work_item';
}

// `work.signal.proposal_decided`.
export interface WorkSignalProposalDecidedData extends WorkSignalBase {
  proposalId: string;
  proposalKey: string;
  decision: WorkSignalDecision;
  // The filed work item; null on a decline or before the filing finished.
  workItemId: string | null;
  workItemNumber: string | null;
  systemId: string;
}

// `work.signal.proposal_created`.
export interface WorkSignalProposalCreatedData extends WorkSignalBase {
  proposalId: string;
  proposalKey: string;
  fileInProjectId: string | null;
  systemId: string;
}

export type WorkSignalData =
  | WorkSignalReadyToCloseData
  | WorkSignalPlanMovedData
  | WorkSignalStaleData
  | WorkSignalProposalDecidedData
  | WorkSignalProposalCreatedData;

export interface WorkflowEvent {
  type: WorkflowEventType;
  correlationId: string;
  changeRequestId: string;
  phaseId?: string;
  occurredAt: string; // ISO 8601 — stamped inside the publishing activity (P5-D11)
  data: Record<string, unknown>;
  // Deterministic id the workflow assigns (`<workflowId>:<seq>`) so the
  // publish activity can be retried without bound: the publisher and the
  // event_log archiver dedupe on it (architecture-review Phase 5). Optional
  // because the api-side publishers (features, executor) run once, not under
  // a retry policy, and carry none.
  eventId?: string;
}

// The org chain a change request hangs off. Ids for resolution (assignment
// scopes, tenant filters); NAMES because every report and dashboard slices by
// them, and a chart of four UUIDs answers nothing. Both come out of the same
// five-deep query, so the names cost no extra round trip — returning ids alone
// threw away rows already in memory.
//
// Names are a snapshot, not a key: a renamed client renames it here on the
// next resolve, while the id it was recorded under stays the join column.
export interface ScopeContext {
  changeRequestId: string;
  repositoryId: string;
  repositoryName: string;
  projectId: string;
  projectName: string;
  productId: string;
  productName: string;
  customerId: string;
  customerName: string;
  clientId: string;
  clientName: string;
}

// Phase 6 — published from ActivityExecutor at the ActivityRecord
// lifecycle boundary (P6-D1). The envelope (correlationId,
// changeRequestId, occurredAt) is on the WorkflowEvent; these are the
// `data` payloads for the corresponding event types.

// A panel run's seat, as its `cr.activity.*` events carry it
// (_plans/review-panels.md 3.7): a member's role and key, or the
// consolidator's role. Absent on a single agent's run, so two runs of one
// type in one cycle can be told apart.
export interface CrActivityPanelTag {
  role: PanelRole;
  key?: string;
}

export interface CrActivityStartedData {
  activityRecordId: string;
  activityType: string;
  phaseId: string | null;
  agentId: string;
  agentName: string;
  attemptNumber: number;
  // The run's step key (`<stepId>/cycle-<n>`, a member's with its `~m<k>`)
  // and its gate round, so a live view places the row in its round.
  stepKey?: string;
  cycle?: number;
  panel?: CrActivityPanelTag;
}

export interface CrActivityCompletedData {
  activityRecordId: string;
  activityType: string;
  phaseId: string | null;
  agentId: string;
  status: 'success' | 'failed' | 'blocked' | 'waiting';
  durationMs: number;
  errorMessage: string | null;
  outputData: Record<string, unknown> | null;
  panel?: CrActivityPanelTag;
  // A `blocked` run a person stepped into (04-join-any-session): its record is `stepped_in`, and
  // every consumer keeps the status set it knows.
  steppedIn?: StepSteppedIn;
}

// Phase 9 — the two human-loop event payloads (P9-D13). They flow through
// the existing publisher / Redis loop / archiver / Socket.io fan-out / client
// reducer with no code change (OCP); older clients ignore them via the
// reducer's `default: return state`.
export interface CrHumanRequestedData {
  ticketId: string;
  activityType: string;
  phaseId: string | null;
  kind: TicketKind;
  activityRecordId: string;
}

export interface CrHumanResolvedData {
  activityType: string;
  phaseId: string | null;
  outcome: 'approved' | 'rejected' | 'completed' | 'abandoned';
}

// Phase 10 — emitted by the CR interpreter when a step parks as `blocked`.
// `blockKind` discriminates a genuine operator-blocker ('error') from a
// Phase 9 human-wait ('human', carrying a ticketId on the blocked result) so
// the notification projector and the UI can act differently with no
// double-notify (P10-D10).
export interface CrBlockedData {
  stepIndex: number;
  activityType: string | null;
  blockKind: 'error' | 'human';
  reason: string | null;
  // Present when the parked step is a review gate — the one thing the operator
  // can override (_plans/review-override.md). `phaseId` is null at CR level.
  gate?: { phaseId: string | null; producer: string; closer?: PhaseCloserBlock };
  // Present when the step parked because its run was interrupted (a worker shutdown, a lost
  // heartbeat), not because it failed (_plans/mvp-rework/01-session-resume.md, Decision 7). The
  // block stays an `error` block, so every reader of `blockKind` is unchanged; the Dispatcher
  // resumes such a park, and park triage leaves it alone.
  cause?: 'interrupted';
}

// A person stepped into a running step (_plans/mvp-rework/04-join-any-session.md): the CR parks
// `stepped_in` — not `blocked`, so nothing that acts on a park acts on it — until they carry on.
export interface CrSteppedInData {
  stepIndex: number;
  activityType: string | null;
  phaseId: string | null;
  stepInId: string;
  by: string;
}

// An operator overrode a parked review gate: it counts as passed and the run
// moved on. The reviewers' own records keep their verdicts; this and the
// `override.md` committed beside each of them are the override's record.
// `phaseId` rides on the envelope, as for every phase event.
export interface CrGateOverriddenData {
  closer?: PhaseCloserBlock;
  stepIndex: number;
  producer: string;
  by: string;
  reason: string;
  // Why the gate had parked — what the operator overrode.
  blockedReason: string | null;
}
