import type { Viewer } from '../../../shared/core/domain/access-scope.js';
// A person's step-ins (_plans/mvp-rework/04-join-any-session.md, "Data model"): one row per
// step-in in `change_requests.step_ins`. The api writes a request (and the carry-on); the worker's
// executor stops, too-lates, takes over and claims them. Every state change is guarded by the
// outcomes it may come from, so two writers racing never both win.

export const STEP_IN_MODES = ['steer', 'copy'] as const;
export type StepInMode = (typeof STEP_IN_MODES)[number];

export const STEP_IN_OUTCOMES = [
  'pending',
  'stopped',
  'too_late',
  'withdrawn',
  'carried_on',
  'superseded',
  'open',
  'closed',
] as const;
export type StepInOutcome = (typeof STEP_IN_OUTCOMES)[number];

export interface StepInRow {
  id: string;
  changeRequestId: string;
  activityRecordId: string;
  // `<stepId>--<activityType>/cycle-<n>`, the slot.
  stepKey: string;
  phaseId: string | null;
  mode: StepInMode;
  // The person's `sub`.
  requestedBy: string;
  conversationId: string | null;
  outcome: StepInOutcome;
  // 01's anchor (`StepInAnchor`), written at the stop.
  anchor: StepInAnchor | null;
  requestedAt: Date;
  stoppedAt: Date | null;
  endedAt: Date | null;
  stopWaitMs: number | null;
  carryOnMessage: string | null;
  carriedOnBy: string | null;
  carriedOnAt: Date | null;
  carryOnRecordId: string | null;
  carryOnResumed: boolean | null;
}

// What a stopped run's session is resumed from: the key and the anchor 01's driver wrote.
export interface StepInAnchor {
  key: string;
  providerSessionId: string | null;
  harness: string | null;
  model: string | null;
  cwd: string | null;
  agentId: string | null;
  // The seat that started the provider session — whose key the chat and the carry-on take.
  seat: {
    changeRequestId: string;
    stepId: string;
    phaseId: string | null;
    cycle: number | null;
    activityType: string;
    member: string | null;
  } | null;
}

export type NewStepIn = Pick<
  StepInRow,
  | 'changeRequestId'
  | 'activityRecordId'
  | 'stepKey'
  | 'phaseId'
  | 'mode'
  | 'requestedBy'
  | 'conversationId'
  | 'outcome'
> & { id?: string };

export type StepInPatch = Partial<
  Pick<
    StepInRow,
    | 'activityRecordId'
    | 'anchor'
    | 'stoppedAt'
    | 'endedAt'
    | 'stopWaitMs'
    | 'carryOnMessage'
    | 'carriedOnBy'
    | 'carriedOnAt'
    | 'carryOnRecordId'
    | 'carryOnResumed'
    | 'conversationId'
  >
>;

// Retire the exact resource only while the canonical owner decision is still current.
export interface StepInRetirement {
  id: string;
  changeRequestId: string;
  activityRecordId: string;
  outcome: 'stopped' | 'carried_on';
  generation: number;
  seq: number;
  endedAt: Date;
}

// A second open steer on one change request (the partial unique index).
export class StepInTakenError extends Error {
  constructor(readonly changeRequestId: string) {
    super(`change request ${changeRequestId} has an open step-in already`);
    this.name = 'StepInTakenError';
  }
}

export interface IStepIns {
  // Refuses a second open steer of the change request (`StepInTakenError`).
  create(row: NewStepIn): Promise<StepInRow>;
  get(id: string): Promise<StepInRow | null>;
  remove(id: string): Promise<void>;
  // The change request's open steer (pending or stopped), or null.
  openSteerOf(changeRequestId: string): Promise<StepInRow | null>;
  listForChangeRequest(changeRequestId: string): Promise<StepInRow[]>;
  // A person's step-ins not yet over: pending, stopped, carried on, an open copy.
  listOpenBy(requestedBy: string, viewer: Viewer): Promise<StepInRow[]>;
  // The row moves to `to` only from one of `from`; null when it was not there (a lost race).
  transition(
    id: string,
    from: readonly StepInOutcome[],
    to: StepInOutcome,
    patch?: StepInPatch,
  ): Promise<StepInRow | null>;
  supersedeIfCurrent(input: StepInRetirement): Promise<StepInRow | null>;
  // Pending steers of the slot (any record of it: a successor takes over an interrupted one's).
  pendingOfSlot(changeRequestId: string, stepKey: string): Promise<StepInRow[]>;
  // The worker's claim of a carried-on steer for the first run of `stepId` (its
  // `<stepId>--<activityType>`, any cycle): the one row whose `carry_on_record_id` is still null
  // gets `recordId`, atomically. Null when there is none to claim.
  claimCarriedOn(
    changeRequestId: string,
    stepId: string,
    recordId: string,
  ): Promise<StepInRow | null>;
  // Carried-on steers no run has claimed yet.
  unclaimedCarriedOn(changeRequestId: string): Promise<StepInRow[]>;
}

let _impl: IStepIns | undefined;

export function registerStepIns(impl: IStepIns): void {
  _impl = impl;
}

// Undefined where none is wired (a spec without step-ins): the executor then skips them.
export function findStepIns(): IStepIns | undefined {
  return _impl;
}

export function getStepIns(): IStepIns {
  if (!_impl) throw new Error('IStepIns not wired. Call wireInfrastructurePorts() first.');
  return _impl;
}

export function resetStepIns(): void {
  _impl = undefined;
}

// Whether a step key (`<stepId>/cycle-<n>`) is a cycle of `stepId`.
export function isCycleOf(stepKey: string, stepId: string): boolean {
  return stepKey.startsWith(`${stepId}/`);
}
