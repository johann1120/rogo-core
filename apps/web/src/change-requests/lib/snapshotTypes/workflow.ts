// The workflow definition the rail and the diagram render, and the live event
// wire format — `cr-page`.

import type {
  BaseConflictSummary,
  CrGateValidatorRole,
  CrStatus,
  SubmittedStep,
} from '@rogo/api-schemas';

export type StepKind = 'activity' | 'gate_cycle' | 'child_workflow' | 'branch';

export interface ActivityStepConfig {
  statusOnEntry?: CrStatus;
  onFailed?: { rerunStep: number; max: number };
}
export interface GateCycleStepConfig {
  statusOnEntry?: CrStatus;
  producerActivityType: string;
  validatorActivityTypes: string[];
  validatorRoles?: Record<string, CrGateValidatorRole>;
  // Every validator the gate MIGHT use, across levels. The list that applies
  // is the one for the resolved assurance level — without it a reader cannot
  // tell "this reviewer was not wanted here" from "this reviewer never ran".
  validatorsByLevel?: Record<string, string[]>;
  doerFlow?: { name: string; evidence?: boolean };
  maxCycles: number;
  approvalPolicy: 'all' | 'majority';
  onBlock: 'notify_human' | 'fail';
  // Optional display name authored in the workflow definition; rendered verbatim.
  label?: string;
}
export interface BranchStepConfig {
  statusOnEntry?: CrStatus;
  cases: { whenField: string; equals: string | number | boolean; goto: number }[];
  default?: number;
}
export interface ChildWorkflowStepConfig {
  statusOnEntry?: CrStatus;
  // 'phase' fans out into phase groups; 'request_intake' expands into the
  // Facts → Conversation → Confirm → Persist stage group (request-intake §11.4).
  workflowKind: 'phase' | 'request_intake';
  iterateOver?: 'phases';
}

interface BaseStepRow {
  id: string;
  stepIndex: number;
  nextStepIndex: number | null;
}

export type WorkflowStepRow =
  | (BaseStepRow & { kind: 'activity'; activityType: string; config: ActivityStepConfig })
  | (BaseStepRow & { kind: 'gate_cycle'; activityType: null; config: GateCycleStepConfig })
  | (BaseStepRow & { kind: 'child_workflow'; activityType: null; config: ChildWorkflowStepConfig })
  // Flow control, not work. It reaches the snapshot like any other step and
  // is filtered out of both views (`renderableSteps`) — a branch has no
  // activity record, so rendering one would show a node that never completes.
  | (BaseStepRow & { kind: 'branch'; activityType: null; config: BranchStepConfig });

export interface WorkflowDefinitionRow {
  id: string;
  name: string;
  kind: 'cr' | 'phase';
  version: number;
  scopeLevel: 'global' | 'client' | 'customer' | 'repository' | 'change_request';
  scopeId: string | null;
  steps: WorkflowStepRow[];
}

// Phase 10 — a gate that ran out of review cycles. `passed: true` means the
// gate let the work through under a pass-on-exhaustion policy (minimal
// depth); `passed: false` is a park and reads as the blocker banner.
export interface GateExhaustion {
  phaseId: string | null;
  // The gate's producer activityType (e.g. 'solution_architect').
  producer: string;
  validators: string[];
  // The reviewers' rejection comments, "[cycle N][validator] text".
  accumulated: string[];
  passed: boolean;
  mustFixOutstanding: boolean;
  occurredAt: string;
}

// The review gate the CR is parked on — what the Override action overrides
// (_plans/review-override.md). From the last `cr.blocked`; null unless the CR
// is `blocked` there.
export interface PhaseCloserBlock {
  activityRecordId: string;
  steps: SubmittedStep[];
  statusesReadable: boolean;
}

export interface ParkedGateView {
  stepIndex: number;
  phaseId: string | null;
  producer: string;
  reason: string | null;
  closer?: PhaseCloserBlock;
}

// What went wrong with a blocked or failed CR, read from storage on every
// open (failures-always-visible 2.1): the banner and the rail read this, never
// the live event alone. Null while nothing failed, and during a person's wait.
// What one reviewer that sent the work back said, when a review gate ran out
// of cycles and parked (api `ProblemReview`, core/domain/problem.ts): its
// verdict-level lists, each opening with its summary.
export interface ProblemReview {
  activityType: string;
  activityRecordId: string;
  lists: string[][];
}

export interface CrProblem {
  kind: 'blocked' | 'failed';
  reason: string | null;
  stepIndex: number | null;
  phaseId: string | null;
  activityType: string | null;
  activityRecordId: string | null;
  // Only a gate that ran out of cycles can be overridden.
  overridable: boolean;
  // The reviewers that rejected in the gate's last cycle, read from storage.
  // Optional: a live park's overlay (`foldBlocked`) has none until the
  // refetch, and neither does a snapshot from an api before it.
  reviews?: ProblemReview[];
  // The merge conflict with the target branch this park is
  // (_plans/merge-conflict-with-main.md 3.1), read from storage; null for
  // every other problem. Optional: a snapshot from an api before it has none.
  conflict?: BaseConflictSummary | null;
  at: string;
  // What the failure was decided on — a judge's reply, bounded at 4 KB and
  // secret-scrubbed — read from the problem's record's stored cause chain
  // (_plans/run-logging/run-logging-and-error-handling.md 2.11). Absent when
  // none was kept, and from an api before it.
  evidence?: string;
}

// A review gate an operator overrode (`cr.gate.overridden`): the reviewers'
// verdicts stand, and this says who passed the gate anyway, and why.
export interface GateOverride {
  phaseId: string | null;
  stepIndex: number;
  producer: string;
  by: string;
  reason: string;
  blockedReason: string | null;
  occurredAt: string;
  closer?: PhaseCloserBlock;
}

// Wire format the Socket.io client + replay endpoint deliver.
export interface WorkflowEventOnWire {
  type: string;
  correlationId: string;
  changeRequestId: string;
  phaseId: string | null;
  occurredAt: string;
  data: Record<string, unknown>;
}
