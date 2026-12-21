// The change request row, the list row, and the whole snapshot the CR page
// paints from — `cr-page`.

import type {
  Attention,
  CrGateBudgetSummary,
  CrState,
  CrStatus,
  InFlightState,
  PlanFile,
  WorkflowHealthFacts as WorkflowHealth,
} from '@rogo/api-schemas';

import type {
  ActivityLabel,
  ActivityRecordRow,
  ResolvedAgentForActivity,
  RunNode,
  UnplacedRecordRef,
} from './activities';
import type { GateCheckpoints } from './checkpoints';
import type { PhaseSnapshot } from './phases';
import type { InteractiveTicketRow } from './tickets';
import type {
  CrProblem,
  GateExhaustion,
  GateOverride,
  ParkedGateView,
  WorkflowDefinitionRow,
} from './workflow';

export interface ChangeRequestRow {
  id: string;
  repositoryId: string;
  crNumber: number;
  slug: string;
  title: string;
  description: string | null;
  status: CrStatus;
  // What the requester filed: bug | feature | change | chore. Null until
  // someone classifies — the requester at compose or the analyst at persist.
  kind: string | null;
  targetBranch: string;
  featureBranchName: string | null;
  worktreePath: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  // Bumped atomically on every write the snapshot shows (activity, phase,
  // ticket, session, status). Monotonic per CR; the client accepts a refetch
  // only when it is at or past the highest revision it has seen.
  revision: number;
  // Free-form extension point (JSONB). Today: `areas` (the analyst's
  // code-map classification, written at intake persist and what
  // every surface shows), `requestedAreas` (the owner's create-time guess)
  // and the `areasEditedBy`/`areasEditedAt` stamp an operator correction
  // leaves. Read defensively via `@/lib/crAreas`, never assumed.
  metadata?: Record<string, unknown>;
}

// The list endpoint's own row shape — carries the phase counts (over the
// live, non-superseded generation) that create/find/update never compute.
// Only `GET /api/change-requests` sends these; do not widen `ChangeRequestRow`
// itself; single-CR responses (create, get, update) have no such fields.
export interface ChangeRequestListRow extends ChangeRequestRow {
  phasesTotal: number;
  phasesCompleted: number;
}

export interface CrStop {
  readonly source?: import('@rogo/api-schemas').StopPointSource;
  readonly explanation?: import('@rogo/api-schemas').StopPointExplanation;
  readonly after: 'solution_architect' | 'detailed_design' | 'release_planner';
  readonly stoppedAt: string | null;
  readonly releasedBy: string | null;
  readonly releasedAt: string | null;
}

export interface CrSnapshot {
  readonly mergeOrders?: import('@rogo/api-schemas').CrViewMergeOrder[];
  // The repository's checks on the base (early-lint-and-lint-limits Phase 4): `running` while
  // its commands run, then passed / red / unavailable. Absent before it starts, and from an api
  // before it.
  readonly baseVerification?: import('@rogo/api-schemas').CrViewBaseVerification;
  readonly projection: {
    readonly state: CrState;
    readonly generation: number;
    readonly seq: number;
    readonly updatedAt: string;
  };
  changeRequest: ChangeRequestRow;
  readonly project?: { readonly id: string; readonly name: string };
  workflowDefinition: WorkflowDefinitionRow;
  phaseWorkflowDefinition: WorkflowDefinitionRow;
  // Steps at or below this index were skipped by a dev seed, which carried
  // their results in. `workflowDefinition` is the whole table regardless, so
  // the rail renders them as seeded instead of leaving a gap. null normally.
  readonly seededThroughStepIndex?: number | null;
  phases: PhaseSnapshot[];
  crActivityRecords: ActivityRecordRow[];
  resolvedAgents: ResolvedAgentForActivity[];
  // Phase 9 — pending tickets driving the Waiting-for-human panel (P9-D13).
  openTickets: InteractiveTicketRow[];
  // The activity roster's display names — the ONE source of a step's name
  // on screen (git-derived done-ness Phase 5).
  activities: ActivityLabel[];
  // Phase 10 — whether the workflow can still act; null for a draft or a
  // terminal CR.
  health: WorkflowHealth | null;
  // Phase 10 — every gate that ran out of cycles, oldest first.
  gateExhaustions: GateExhaustion[];
  // The review gate the CR is parked on, and every gate an operator overrode
  // (_plans/review-override.md).
  parkedGate: ParkedGateView | null;
  // What failed, where and why (failures-always-visible 2.1). Optional on the
  // wire: a snapshot from an api before it reads as none.
  problem?: CrProblem | null;
  gateOverrides: GateOverride[];
  // Its stop point (_plans/mvp-rework/10-cr-orchestration.md): while `stoppedAt` is set it waits
  // for its release into implementation. Null (or absent, from an api before it) without one.
  stop?: CrStop | null;
  // Who stepped into which step's run (04-join-any-session): the live overlay of a `cr.stepped_in`
  // event — the feed row "<name> stepped in on <step>". Never on the wire: a refetch reads the
  // stepped-in record itself; cleared once the change request leaves `stepped_in` (or `paused`).
  steppedIn?: CrSteppedIn | null;
  // Where it is and what it waits on: the api's one derivation, the same the
  // Dashboard and the Work Items chips read (stage 3, 6a). `state` is null
  // once it failed or was cancelled.
  inFlight: {
    state: InFlightState | null;
    attention: Attention | null;
    since: string | null;
  };
  // Projected allowances use the exact CR/phase gate key; phase rows reuse step IDs.
  gateBudgets: (Omit<CrGateBudgetSummary, 'baseRoundAllowance'> & {
    stepId: string;
    stepKey: string;
    maxCycles: number;
    baseRoundAllowance: number | null;
    exhaustedBudget: 'review' | 'checks' | null;
    exhaustedResumeAt: 'validators' | 'revise' | null;
  })[];
  // `plan.yaml`, live off the worktree or the planner's own submission for a
  // done CR — never reconciled with phase-row completion itself; the plan
  // strip does that (`plan-phases-and-steps.md` Design §4).
  plan: PlanFile | null;
  // The plan's steps skipped (_plans/agent-cr-wait-note-and-step-handoff.md 5.1), each with its
  // reason and who: their phases no longer owe them. Optional on the wire: a snapshot from an api
  // before it reads as none.
  planSkips?: readonly import('@rogo/api-schemas').PlanStepSkip[];
  // `preview_deploy` waits for a preview lease (_plans/rogo-preview-cap-and-build.md, 4.2):
  // the live holders, the live limit and when this CR started waiting — the
  // same shape `cr.preview.waiting` carries. null once the lease is held, the
  // step left, or the CR ended. Optional on the wire: a snapshot from an api
  // before it reads as none.
  previewWait?: PreviewWait | null;
  // Run history (_plans/activity-data-model.md, 5.4): every run → steps → rounds → child steps →
  // records (by id), with each record's complete cost. Optional on the wire: a snapshot from an
  // api before it has none.
  runs?: RunNode[];
  // The change request's current run; null before the first start and after a stranded reset.
  currentRunId?: string | null;
  // Records no round holds (the intake; a record the backfill has not placed). Never dropped.
  unplaced?: UnplacedRecordRef[];
  // Full entries of records the tree names that `crActivityRecords` and `phases` do not carry.
  earlierRecords?: ActivityRecordRow[];
  // Each cycling gate's checkpoints per run (verified-review-cycle 5.9): every doer delivery with
  // its diff from the one before and where the round before's concerns stand. Optional on the
  // wire: a snapshot from an api before it has none, and the rounds view reads as it did.
  gateCheckpoints?: GateCheckpoints[];
}

// One CR holding a preview lease, named the way the banner names it:
// "rogo-mvp CR-12".
export interface PreviewLeaseHolder {
  changeRequestId: string;
  repositoryName: string;
  number: number;
}

export interface PreviewWait {
  holders: PreviewLeaseHolder[];
  max: number;
  since: string; // ISO
}

// A person's step-in the change request is parked on, as its `cr.stepped_in` event said.
export interface CrSteppedIn {
  readonly stepInId: string;
  // The person's `sub`.
  readonly by: string;
  readonly activityType: string | null;
  readonly phaseId: string | null;
  readonly since: string;
}
