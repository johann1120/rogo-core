// Transport shapes and unwind errors shared by the generic step executor and test drivers.
// Active progress is owned exclusively by CrProgressState in StateRuntime.
import type { CrStateInput } from '@rogo/api-schemas';
import type { PhaseCloserBlock } from '../../../core/domain/phase-closer-block.js';
import type { CrStatus } from '../../../core/domain/workflow.js';

export interface CrWorkflowResult {
  changeRequestId: string;
  finalStatus: CrStatus;
  phasesCompleted: number;
  errorMessage?: string;
}

export type HumanOutcome = 'approved' | 'rejected' | 'completed' | 'abandoned';

export interface HumanVerdictMessage {
  activityType: string;
  phaseId: string | null;
  outcome: HumanOutcome;
  comments?: string;
  routing?: Record<string, unknown>;
}

export function verdictSlotKey(phaseId: string | null, activityType: string): string {
  return `${phaseId ?? 'cr'}:${activityType}`;
}

// A person answered a run's ask (_plans/mvp-rework/05-asking-the-person.md): the answers are on the
// ask's row; the signal names the slot the step waits on and the ask it answers.
export interface AskAnswerMessage {
  stepKey: string;
  askId: string;
}

// Buffered by ask identity, so a late re-signal of an earlier ask never overwrites the current one.
export function askAnswerKey(stepKey: string, askId: string): string {
  return `${stepKey}/${askId}`;
}

export interface RedoFromStepMessage {
  stepIndex: number;
  // Present only for a redo INTO a phase's own step (the plan-progress phase
  // card's Redo action) — absent (or explicitly null) is the original,
  // unchanged CR-level redo. Old senders never included this field at all,
  // and `phaseId ?? null` in the parser reads that exactly the same as an
  // explicit null, so an in-flight workflow replaying a pre-existing signal
  // sees identical behaviour either way.
  phaseId?: string | null;
}

// The review gate the run is parked on, while it is (_plans/review-override.md).
// Exposed by `getStatus`: the api reads it to find the gate's reviewers and
// sends the override naming this same gate back.
export interface ParkedGate {
  closer?: PhaseCloserBlock;
  // The row's `stepIndex` at CR level, the phase step's position in a phase —
  // whatever the park site published on `cr.blocked`.
  stepIndex: number;
  phaseId: string | null;
  producer: string;
  // Every record the gate's run wrote, producer revisions included.
  activityRecordIds: string[];
}

// An operator's override of the parked gate: it counts as passed. Applied only
// when it names the gate the run is parked on — a stale button names one it no
// longer is, and the handler records it in `rejectedSignals` instead.
// A person's carry-on of the step they stepped into (04): sent only from a person's routes, after
// the step-in's row is `carried_on`. Applied only when it names the step-in the run is parked on.
export interface CarryOnMessage {
  stepInId: string;
  // The person's `sub`.
  by: string;
}

export interface GateOverrideMessage {
  // Required for a closer: identifies exactly the attempt being accepted.
  activityRecordId?: string;
  stepIndex: number;
  phaseId: string | null;
  // The user id the api read off the request.
  by: string;
  reason: string;
}

// Thrown by every wait a redo can interrupt — the verdict slot, the parked
// resume wait, the pause gate — and caught by exactly one place, the step
// loop, which then rewinds (architecture-review Phase 9). One mechanism: a
// redo is never a failed-shaped step result.
export class RedoRequested extends Error {
  constructor() {
    super('superseded by operator redo');
    this.name = 'RedoRequested';
  }
}

// A scheduled execute call failed after the workflow allocated its exact record identity.
// The cause stays intact for cancellation/interruption classification and the real reason.
export class RecordedActivityFailure extends Error {
  constructor(
    readonly activityRecordId: string,
    cause: Error,
  ) {
    super(cause.message, { cause });
    this.name = 'RecordedActivityFailure';
  }
}

// A hosted session hit a hard cap (budget / max turns) while a step waited on
// it (Phase 10). Thrown out of the verdict wait, caught by the step loop,
// which parks the step with the reason; Resume re-runs it with a fresh ticket
// and session.
export class SessionCapped extends Error {
  constructor(
    readonly slot: SessionCapMessage,
    readonly reason: ConversationEndedMessage['reason'],
  ) {
    super(
      reason === 'gate_defect'
        ? 'gate defect: a carried item was refused three submits in a row'
        : `session capped (${reason})`,
    );
    this.name = 'SessionCapped';
  }
}

// A signal whose payload failed validation at the handler. Signals always
// succeed at the server, so the only honest record is here: exposed by
// `getStatus`, never a thrown workflow task.
export interface RejectedSignal {
  signal: string;
  issues: string[];
}

export interface CarriedMember {
  key: string;
  agentId: string;
  recordId: string;
}

// The release of a run waiting at its stop point (10): the arrival it is for.
export interface ReleaseStopMessage {
  epoch: number;
}

// ── session caps ────────────────────────────────────────────────────

// Sent by the api when a hosted session ends on a spent cap (§10). The slot
// says WHICH step's session; the step parks (Phase 10).
export interface ConversationEndedMessage {
  reason: Extract<CrStateInput, { kind: 'session_cap' }>['reason'];
  activityType: string;
  phaseId: string | null;
  stepKey: string | null;
}

export type SessionCapMessage = ConversationEndedMessage;
