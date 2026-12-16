// `unblock_cr` (_plans/dispatcher-keeps-work-moving.md, Phase 3): for a running change request that
// is stuck or failed — never a person's turn — what to do about it, and, in act mode, doing it.
// The Dispatcher, the `unblock_cr` tool, its route and the CR page all call this one port
// (`IUnblock`), so they can never disagree. The implementation is `core/unblock/UnblockService.ts`.
//
// It reads and acts only through the ports declared here, wired at the root:
//   - `IUnblockFacts`: what the classification reads (`core/unblock/read-facts.ts` composes the
//     existing ports into it).
//   - `IUnblockHistory`: what it already did for a change request — the narrow face of dispatch's
//     `IActionHistory` (`dispatch/core/ports/ActionHistory.port.ts`, rows in `dispatch.actions`),
//     declared here so change-requests never imports dispatch. Structurally compatible: the root
//     passes the dispatch store in as it is.
//   - `IUnblockActs`: the existing acts it calls (`retry_step`, `reconcile_cr`, `recover_cr`, the
//     redo of the step, the merge resolution). A park's Resume goes through `IParkResumer` and
//     park triage's automatic Resume (`considerParkResume`), which it reaches directly.
//
// The port takes no lock: the acting lock is the Dispatcher's. An act is made idempotent by the
// history's claim instead — two callers reading the same allowance cannot both send.

import type { Attention, FailureClass } from '@rogo/api-schemas';

import type { RecoveryCause } from './CrRecovery.port.js';

export type UnblockMode = 'read' | 'act';

// ── the facts ───────────────────────────────────────────────────────────────

export interface UnblockPark {
  // Its `cr.blocked` event id; null on a park archived without one (nothing can claim it).
  readonly eventId: string | null;
  readonly at: Date;
  // A run that was interrupted (a worker shutdown, a lost heartbeat), not one that failed.
  readonly cause: 'interrupted' | null;
  readonly blockKind: string | null;
  readonly reason: string | null;
  readonly stepIndex: number | null;
  readonly phaseId: string | null;
  readonly activityType: string | null;
  // A review gate is named on the park (an exhausted gate, or a gate step that failed).
  readonly gate: boolean;
  // The canonical park's own cause (`CrStatePark.cause`): a person's (`not_converging`) is a
  // person's turn, never `unblock_cr`'s (_plans/next-actions.md 4.3). Absent on facts that
  // predate it.
  readonly ownCause?: { readonly kind: string; readonly code: string } | null;
  readonly ranOutOfCycles: boolean;
  // How many times the workflow resumed this step after an interruption, in its current durable
  // step state (redo and recovery clear it).
  readonly interruptResumes: number;
}

export interface UnblockFailure {
  // The failed activity record and its attempt.
  readonly recordId: string;
  readonly attemptNumber: number;
  readonly failureClass: FailureClass | null;
  readonly message: string | null;
  // The cause chain's messages, outermost first, and the innermost evidence kept.
  readonly causeChain: readonly string[];
  readonly evidence: string | null;
  // The last refused submit's reason, when the step refused any.
  readonly lastRejection: string | null;
  readonly at: Date | null;
}

export interface UnblockFacts {
  readonly changeRequestId: string;
  // Null for a change request of no customer: its history cannot be written.
  readonly customerId: string | null;
  readonly repositoryId: string;
  readonly status: string;
  // What the in-flight attention rules decided (`pipeline/in-flight/rules/`): the cause and since
  // when. Null when nothing holds it.
  readonly attention: { readonly kind: Attention['kind']; readonly since: Date } | null;
  // The step it is at.
  readonly step: {
    readonly activityType: string | null;
    readonly phaseId: string | null;
    readonly stepIndex: number | null;
  };
  readonly park: UnblockPark | null;
  readonly failure: UnblockFailure | null;
  // A person stepped into the running session.
  readonly steppedIn: boolean;
  // The last thing a person did to it since it parked or got stuck (a redo, an unblock of their
  // own, a step-in); null when nothing.
  readonly personTouch: { readonly by: string; readonly at: Date; readonly what: string } | null;
  // Its provider: a subscription cooling down, a route degraded — in words; null when not.
  readonly provider: { readonly cooling: string | null; readonly degraded: string | null };
  // Park triage's automatic Resume already acted on this park (`IDecisionActions`): its owner.
  readonly parkActedBy: string | null;
}

export interface IUnblockFacts {
  // Null for a change request that does not exist.
  of(changeRequestId: string): Promise<UnblockFacts | null>;
}

// ── the history (dispatch's `IActionHistory`, narrowed) ─────────────────────

export type UnblockHistoryOutcome =
  | 'done'
  | 'refused'
  | 'failed'
  | 'pending'
  | 'suggested'
  | 'none';
export type UnblockHistoryNext = 'moved' | 'same';
export const UNBLOCK_SERVICE = 'unblock_cr';

export interface UnblockHistoryEntry {
  readonly id: string;
  readonly customerId: string;
  readonly changeRequestId: string;
  // `unblock_cr`, or `next_to_run`: the store holds both services' entries.
  readonly service: string;
  readonly mode: UnblockMode;
  readonly action: string;
  readonly outcome: UnblockHistoryOutcome;
  readonly reason: string | null;
  readonly by: string;
  readonly at: Date;
  readonly claimKey: string | null;
  readonly stepKey: string | null;
  readonly fingerprint: string | null;
  readonly detail: Readonly<Record<string, unknown>>;
  readonly next: UnblockHistoryNext | null;
}

export interface UnblockHistoryWrite {
  readonly customerId: string;
  readonly changeRequestId: string;
  readonly service: typeof UNBLOCK_SERVICE;
  readonly mode: UnblockMode;
  readonly action: string;
  readonly reason: string | null;
  readonly by: string;
  readonly stepKey?: string | null;
  readonly fingerprint?: string | null;
  readonly detail?: Readonly<Record<string, unknown>>;
}

export interface IUnblockHistory {
  // A `pending` entry under its key, atomically; a taken key rejects with an error named
  // `ActionClaimedError` (`isClaimedError`).
  claim(write: UnblockHistoryWrite & { readonly claimKey: string }): Promise<UnblockHistoryEntry>;
  record(
    write: UnblockHistoryWrite & { readonly outcome: Exclude<UnblockHistoryOutcome, 'pending'> },
  ): Promise<UnblockHistoryEntry>;
  settle(
    id: string,
    outcome: Exclude<UnblockHistoryOutcome, 'pending'>,
    reason: string | null,
  ): Promise<boolean>;
  noteNext(
    changeRequestId: string,
    service: typeof UNBLOCK_SERVICE,
    next: UnblockHistoryNext,
  ): Promise<void>;
  // Newest first.
  of(
    changeRequestId: string,
    options?: { readonly limit?: number },
  ): Promise<UnblockHistoryEntry[]>;
}

// The store's refusal of a second claim of one key, recognised by its name so this domain need not
// import the dispatch class.
export function isClaimedError(error: unknown): boolean {
  return error instanceof Error && error.name === 'ActionClaimedError';
}

// ── the acts ────────────────────────────────────────────────────────────────

export type UnblockActSent =
  | { readonly sent: true; readonly detail?: string | null }
  // The act's own checks refused it: nothing was done.
  | { readonly sent: false; readonly refused: string };

// The existing acts, as the root wires them (`retry_step`'s redo of the failed step,
// `reconcile_cr`, `recover_cr`, the redo of a step, the merge resolution of a base conflict). Each
// runs its own checks; a refusal resolves `{ sent: false }`, a failure to act rejects.
export interface IUnblockActs {
  // `retry_step`: the failed step again, bound to its failed record; `feedback` (a refused
  // submit's reason) goes to the step as its instructions.
  retryStep(
    changeRequestId: string,
    request: { readonly failedRecordId: string; readonly feedback: string | null },
    by: string,
  ): Promise<UnblockActSent>;
  // The step it is at, run again (the one redo from that step).
  rerunStep(
    changeRequestId: string,
    request: { readonly activityType: string; readonly phaseId: string | null },
    by: string,
  ): Promise<UnblockActSent>;
  reconcile(changeRequestId: string, by: string): Promise<UnblockActSent>;
  recover(
    changeRequestId: string,
    request: { readonly cause: RecoveryCause },
    by: string,
  ): Promise<UnblockActSent>;
  // The merge resolution of a conflict with the target branch.
  mergeResolution(changeRequestId: string, by: string): Promise<UnblockActSent>;
}

// ── the service ─────────────────────────────────────────────────────────────

// Every class the table knows (`core/unblock/table.ts`); a model classification picks among these
// and nothing else.
export type UnblockClass =
  | 'interrupted'
  | 'transient'
  | 'provider_down'
  | 'submit_rejected'
  | 'session_capped'
  | 'base_conflict'
  | 'quiet'
  | 'not_picked_up'
  | 'cannot_replay'
  | 'gate_exhausted'
  | 'unknown';

// Every action a row may choose; each but `wait`, `escalate` and `none` is an existing act.
export type UnblockAction =
  | 'resume_interrupted'
  | 'park_resume'
  | 'retry_step'
  | 'retry_with_feedback'
  | 'resume_session'
  | 'merge_resolution'
  | 'reconcile'
  | 'recover'
  | 'rerun_step'
  | 'wait'
  | 'escalate'
  | 'none';

// A table row: a class's own, or park triage's automatic Resume.
export type UnblockRowId = Exclude<UnblockClass, 'unknown'> | 'park_resume' | 'unknown';

export interface UnblockInput {
  readonly changeRequestId: string;
  readonly mode: UnblockMode;
  // Who calls: `system:dispatcher`, a person's id, a bot's.
  readonly by: string;
  // A person's approval of this act (the tool's approval executor sets it). It stands for the
  // policy's conditions — a row that never acts alone, a row switched off, the acts per stuck spell,
  // the grace period and "a person touched it" — never for the safety checks: a person's turn, a
  // provider cooling down, a park that is over.
  readonly approvedBy?: string | null;
  // Why the caller holds new work (the Dispatcher's `held`: switched off, no new work may start);
  // set, nothing acts alone.
  readonly held?: string | null;
}

export interface UnblockHistoryItem {
  readonly at: string;
  readonly by: string;
  readonly mode: UnblockMode;
  readonly action: string;
  readonly outcome: UnblockHistoryOutcome;
  readonly reason: string | null;
  readonly stepKey: string | null;
  readonly fingerprint: string | null;
  readonly next: UnblockHistoryNext | null;
  readonly detail: Readonly<Record<string, unknown>>;
}

// What came of a call. `read`: read mode, or act mode with nothing to send.
export type UnblockOutcome =
  | 'read'
  | 'acted'
  | 'suggested'
  | 'waiting'
  | 'escalated'
  | 'nothing'
  | 'refused'
  | 'failed'
  // Another caller holds this act's slot: nothing was sent by this call.
  | 'claimed';

// Serialisable (dates as ISO strings) and self-explanatory: the tool, the route and the page show
// it as it is.
export interface UnblockResult {
  readonly changeRequestId: string;
  readonly mode: UnblockMode;
  readonly at: string;
  // Whether it is `unblock_cr`'s to act on at all: false on a person's turn, a pause, a running
  // change request, a closed one.
  readonly mine: boolean;
  readonly classification: {
    readonly class: UnblockClass;
    // Where the class came from: the in-flight rule, the park, the failure's typed class, or a
    // model (never acting alone).
    readonly source: 'rule' | 'park' | 'failure' | 'model';
    readonly cause: Attention['kind'] | null;
    readonly fingerprint: string | null;
    readonly stepKey: string | null;
    // The stuck spell: the park, or the cause and since when.
    readonly spell: string | null;
    readonly model: {
      readonly purpose: string;
      readonly decisionId: string | null;
      readonly model: string | null;
      readonly answers: Readonly<Record<string, string>>;
      readonly class: UnblockClass | null;
    } | null;
  } | null;
  readonly row: UnblockRowId | null;
  readonly action: UnblockAction;
  readonly why: string;
  readonly needsApproval: boolean;
  // Acts with no person: a safe row, switched on, within its bounds.
  readonly alone: boolean;
  // Whether the row would act alone if switched on (off by default; 3.8).
  readonly switchedOn: boolean;
  readonly waitUntil: string | null;
  readonly budget: {
    readonly allowance: number | null;
    readonly used: number;
    readonly actsThisSpell: number;
    readonly maxActsPerSpell: number;
  };
  readonly outcome: UnblockOutcome;
  readonly outcomeDetail: string | null;
  readonly evidence: Readonly<Record<string, unknown>>;
  // The change request's `unblock_cr` history, newest first, this call's entry included.
  readonly history: readonly UnblockHistoryItem[];
  // The entry this call wrote or found; null when nothing could be written.
  readonly entryId: string | null;
}

export interface IUnblock {
  // One function for both modes; the act re-reads before its signal.
  unblock(input: UnblockInput): Promise<UnblockResult>;
  // What happened after its last act, when the caller knows the change request is no longer stuck
  // (the Dispatcher's pass): `moved` on its latest unnoted act.
  noteMoved(changeRequestId: string): Promise<void>;
}

let _impl: IUnblock | undefined;

export function registerUnblock(impl: IUnblock): void {
  _impl = impl;
}

export function getUnblock(): IUnblock {
  if (!_impl) {
    throw new Error('IUnblock not wired. Call wireApiPorts() first.');
  }
  return _impl;
}

export function resetUnblock(): void {
  _impl = undefined;
}
