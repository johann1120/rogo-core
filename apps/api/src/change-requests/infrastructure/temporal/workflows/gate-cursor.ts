import type { CrProgressGate, CrProgressPark } from '@rogo/api-schemas';
import type { FlowTurn } from '../../../core/doer-flows/shared/flow.js';
// Where an interrupted review gate stopped (_plans/mvp-rework/01-session-resume.md, Decision 7,
// "Gates"). A gate whose reviewer or revising producer was interrupted (a worker shutdown, a lost
// heartbeat) parks; Resume used to re-run the gate from cycle 1, which re-asks every reviewer and
// reads the interrupted one as nothing at all. Under `interrupted-gate-reentry` the gate instead
// leaves its cursor here — the cycle, the decisions already in for that round and the locals the
// next round reads — and the re-entry on the same step starts at that cycle and runs only the
// seats with no decision, so the interrupted seat finds its session's anchor again.
//
// Workflow state, never a payload: it lives as long as the park it belongs to. The gate takes it
// on its next entry whatever it holds (a cursor for another gate is dropped), and a redo or an
// override clears it, so no later run of the gate can read a stale one.

import type { CrEvidenceRef } from '@rogo/api-schemas';
import type { VerificationRefresh } from '../../../core/domain/completion-action-routing.js';
import type {
  StepExecutionResult,
  StepFailure,
  StepInterruption,
  StepSteppedIn,
} from '../../../core/domain/workflow.js';
import type { ConvergenceFix } from '../../../core/review-protocol/convergence.js';
import type { FailedEntry } from '../../../core/review-protocol/failed-list.js';

// What one agent call of a step settled to, as the gate reads it.
export interface RawExecuteResult {
  parkOutcome?: StepExecutionResult['parkOutcome'];
  status: StepExecutionResult['status'];
  activityRecordId: string | null;
  failedRecordIds?: string[];
  baseCheckFailure?: NonNullable<StepExecutionResult['baseCheckFailure']>;
  outputData: Record<string, unknown> | null;
  errorMessage: string | null;
  // A failed call's kind beside its reason (failure-logging-and-diagnosis 2.2).
  failure?: StepFailure;
  // Set only on a panel that stopped on one of its members (review-panels
  // 4.5): that member's key. Its `errorMessage` already names the step and the
  // member, so a reader prints it as it is.
  panelMember?: string;
  // Set when the result is a person's verdict — the step came back `waiting` and the verdict
  // slot answered it: the failed list reads a person's comments (`failedListOfRound`).
  byPerson?: true;
  sourceRef?: CrEvidenceRef;
  // Set when the call's run was interrupted rather than failed (01-session-resume, Decision 7).
  interrupted?: StepInterruption;
  // Set on a blocked call whose run a person stepped into (04-join-any-session).
  steppedIn?: StepSteppedIn;
  budgetContinuationStop?: StepExecutionResult['budgetContinuationStop'];
  // The attempts that asked the person before this one (05-asking-the-person), oldest first.
  askedRecordIds?: string[];
}

// The records a panel's members delivered, aligned: `memberRecordIds[i]` is the record of
// `panelKeys[i]`.
export interface PanelMembersRun {
  memberRecordIds: string[];
  panelKeys: string[];
}

// The gate's memory across its rounds — the locals the next round reads.
export interface GateMemory {
  findingProtocol?: 2;
  pendingFindings?: NonNullable<CrProgressPark['finding']>[];
  findingAnswers?: NonNullable<CrProgressGate['findingDecision']>[];
  verificationRefresh?: VerificationRefresh;
  correction?: Extract<FlowTurn, { role: 'publish' }>;
  deliveryAuthor?: string;
  accumulated: string[];
  recordIds: string[];
  // What the last round that failed failed on — the producer's revise turn is handed it.
  failedList: FailedEntry[];
  // Outputs of the producer's in-gate revise turns (the level is re-resolved from them).
  reviseOutputs: (Record<string, unknown> | null)[];
  producerDeliveryRecordId?: string | null;
  escalationPublished: boolean;
  mustFixOutstanding: boolean;
  noVerdictOutstanding: string | null;
  // The members the producer's latest panel run in this gate delivered.
  producerPanel: { last: PanelMembersRun };
  // The producer's latest delivered revise turn (verified-review-cycle 8.1): the cycle it ran
  // under — the round that judges it — the failed list it was handed, and the `fixes` rows it
  // delivered (null: none). What the convergence rule counts that round against. Absent on a
  // memory saved before it, and until a revise delivers.
  revisedAgainst?: {
    cycle: number;
    handed: FailedEntry[];
    fixes: ConvergenceFix[] | null;
    deliveryRecordId: string | null;
  };
}

export interface GateCursor {
  // Which gate: the phase it runs in (null at CR level), the row's index and its step id.
  phaseId: string | null;
  stepIndex: number;
  stepId: string;
  // Actual next stage identity. A revision after rejected cycle N is revise/cycle N+1.
  at: 'validators' | 'revise';
  cycle: number;
  // The round's decisions already in, by validator type: a validator named here is not run again.
  decided: ReadonlyMap<string, RawExecuteResult>;
  memory: GateMemory;
}

// The one slot a run keeps it in: one park at a time, so one cursor at a time.
export interface GateCursorSlot {
  held: GateCursor | null;
}

export function emptyGateCursorSlot(): GateCursorSlot {
  return { held: null };
}
