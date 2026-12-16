// Every signal and query of the ONE CR workflow, installed once
// (architecture-review Phase 7). Each handler writes only its slice of the
// composed state: `core` for pause/resume/redo and session caps, `verdicts`
// for human verdicts.
//
// The declarations are exported for `wf.signal()` / `wf.query()` use in tests
// and CLI tooling.

import { isRecord } from '@rogo/api-schemas/primitives';
import * as wf from '@temporalio/workflow';

import type { CrStatus } from '../../../core/domain/workflow.js';
import { PREVIEW_LEASE_FREED_SIGNAL } from '../../../core/preview-leases/release.js';

import type {
  AskAnswerMessage,
  CarryOnMessage,
  ConversationEndedMessage,
  GateOverrideMessage,
  HumanVerdictMessage,
  ParkedGate,
  RedoFromStepMessage,
  RejectedSignal,
  ReleaseStopMessage,
} from './workflow-state.js';

export const pauseSignal = wf.defineSignal('pause');
export const resumeSignal = wf.defineSignal('resume');
// Phase 9b — the native human-verdict channel: the resolve endpoint sends
// this signal carrying the decision IN the payload; the interpreter awaits the
// matching slot (verdictSlotKey) and reads the outcome from durable state.
export const submitHumanVerdictSignal =
  wf.defineSignal<[HumanVerdictMessage]>('submitHumanVerdict');
// Operator redo — rewind the interpreter to `stepIndex` and run forward.
export const redoFromStepSignal = wf.defineSignal<[RedoFromStepMessage]>('redoFromStep');
// A hosted session ended on a spent cap (§10); the step it names parks.
export const conversationEndedSignal =
  wf.defineSignal<[ConversationEndedMessage]>('conversationEnded');
// Operator override of the parked review gate (_plans/review-override.md).
export const overrideGateSignal = wf.defineSignal<[GateOverrideMessage]>('overrideGate');
// A preview lease was released (_plans/rogo-preview-cap-and-build.md 2.2): a
// run waiting at `preview_deploy` tries again. Sent by `releasePreviewLease` to
// every waiter; no payload.
export const previewLeaseFreedSignal = wf.defineSignal(PREVIEW_LEASE_FREED_SIGNAL);
// The release of a run waiting at its stop point (_plans/mvp-rework/10-cr-orchestration.md): it
// names the arrival (`stopEpoch`) it is for, and is refused on the record unless the run waits at
// its stop and the epoch is the current one — a delayed duplicate from an earlier arrival does not
// release a later one.
export const releaseStopSignal = wf.defineSignal<[ReleaseStopMessage]>('releaseStop');

// A person's carry-on of the step they stepped into (_plans/mvp-rework/04-join-any-session.md).
// Its own signal, not `resume`: every Resume sender can raise `resumeRequested`, and only a
// person's carry-on may end a step-in.
export const carryOnSignal = wf.defineSignal<[CarryOnMessage]>('carryOn');

// A person's answers to a run's ask (_plans/mvp-rework/05-asking-the-person.md): the step waiting on
// `stepKey` re-runs with them. Buffered by ask identity: a valid answer can arrive before the wait
// registers, so the handler cannot refuse an ask it does not wait for yet; the wait consumes its
// own and drops the step key's others.
export const answerAskSignal = wf.defineSignal<[AskAnswerMessage]>('answerAsk');

// Every payload is validated AT THE HANDLER (architecture-review Phase 9).
// A signal always succeeds at the server, so a malformed one (an old client,
// a hand-sent `temporal workflow signal`) used to crash the next workflow task
// and wedge the CR. Now it is recorded in `rejectedSignals` and ignored.
//
// Hand-rolled guards, not a schema library: the workflow bundle must not carry
// one (eslint `no-restricted-imports`), and four small shapes do not need it.
export type Parsed<T> = { ok: true; value: T } | { ok: false; issues: string[] };
export type PayloadParser<T> = (payload: unknown) => Parsed<T>;
function str(r: Record<string, unknown>, key: string, issues: string[]): string | undefined {
  const v: unknown = Reflect.get(r, key);
  if (typeof v === 'string' && v.length > 0) return v;
  issues.push(`${key}: expected a non-empty string`);
  return undefined;
}
function optStr(r: Record<string, unknown>, key: string, issues: string[]): string | undefined {
  const v: unknown = Reflect.get(r, key);
  if (v === undefined) return undefined;
  if (typeof v === 'string') return v;
  issues.push(`${key}: expected a string`);
  return undefined;
}
function oneOf<const T extends readonly string[]>(
  r: Record<string, unknown>,
  key: string,
  allowed: T,
  issues: string[],
): T[number] | undefined {
  const v: unknown = Reflect.get(r, key);
  if (typeof v === 'string' && (allowed as readonly string[]).includes(v)) return v;
  issues.push(`${key}: expected one of ${allowed.join(', ')}`);
  return undefined;
}
// Present and either a non-empty string or null.
function nullableStr(
  r: Record<string, unknown>,
  key: string,
  issues: string[],
): string | null | undefined {
  const v: unknown = Reflect.get(r, key);
  if (v === null) return null;
  if (typeof v === 'string' && v.length > 0) return v;
  issues.push(`${key}: expected a non-empty string or null`);
  return undefined;
}
function nonNegInt(r: Record<string, unknown>, key: string, issues: string[]): number | undefined {
  const v: unknown = Reflect.get(r, key);
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0) return v;
  issues.push(`${key}: expected a non-negative integer`);
  return undefined;
}
function done<T>(issues: string[], build: () => T): Parsed<T> {
  return issues.length > 0 ? { ok: false, issues } : { ok: true, value: build() };
}
const NOT_OBJECT: Parsed<never> = { ok: false, issues: ['<root>: expected an object'] };

export const parseHumanVerdictMessage: PayloadParser<HumanVerdictMessage> = (payload) => {
  if (!isRecord(payload)) return NOT_OBJECT;
  const issues: string[] = [];
  const activityType = str(payload, 'activityType', issues);
  const phaseId = payload['phaseId'];
  if (phaseId !== null && (typeof phaseId !== 'string' || phaseId.length === 0)) {
    issues.push('phaseId: expected a non-empty string or null');
  }
  const outcome = oneOf(
    payload,
    'outcome',
    ['approved', 'rejected', 'completed', 'abandoned'],
    issues,
  );
  const comments = optStr(payload, 'comments', issues);
  const routing = payload['routing'];
  if (routing !== undefined && !isRecord(routing)) issues.push('routing: expected an object');
  return done(issues, () => ({
    activityType: activityType ?? '',
    phaseId: phaseId as string | null,
    outcome: outcome ?? 'abandoned',
    ...(comments !== undefined && { comments }),
    ...(isRecord(routing) && { routing }),
  }));
};

export const parseRedoFromStepMessage: PayloadParser<RedoFromStepMessage> = (payload) => {
  if (!isRecord(payload)) return NOT_OBJECT;
  const issues: string[] = [];
  const stepIndex = nonNegInt(payload, 'stepIndex', issues);
  // Absent (every signal recorded before this field existed) and explicit
  // `null` parse identically to "no phase — the original CR-level redo", so
  // an in-flight workflow replays an old signal the same way under this code.
  const rawPhaseId: unknown = Reflect.get(payload, 'phaseId');
  let phaseId: string | null = null;
  if (rawPhaseId !== undefined && rawPhaseId !== null) {
    if (typeof rawPhaseId === 'string' && rawPhaseId.length > 0) {
      phaseId = rawPhaseId;
    } else {
      issues.push('phaseId: expected a non-empty string, null, or omitted');
    }
  }
  return done(issues, () => ({ stepIndex: stepIndex ?? 0, phaseId }));
};

export const parseConversationEndedMessage: PayloadParser<ConversationEndedMessage> = (payload) => {
  if (!isRecord(payload)) return NOT_OBJECT;
  const issues: string[] = [];
  const reason = oneOf(payload, 'reason', ['budget', 'max_turns', 'gate_defect'], issues);
  const activityType = str(payload, 'activityType', issues);
  const phaseId = nullableStr(payload, 'phaseId', issues);
  const stepKey = nullableStr(payload, 'stepKey', issues);
  return done(issues, () => ({
    reason: reason ?? 'budget',
    activityType: activityType ?? '',
    phaseId: phaseId ?? null,
    stepKey: stepKey ?? null,
  }));
};

export const parseGateOverrideMessage: PayloadParser<GateOverrideMessage> = (payload) => {
  if (!isRecord(payload)) return NOT_OBJECT;
  const issues: string[] = [];
  const stepIndex = nonNegInt(payload, 'stepIndex', issues);
  const phaseId = nullableStr(payload, 'phaseId', issues);
  const by = str(payload, 'by', issues);
  const reason = str(payload, 'reason', issues);
  const activityRecordId =
    payload['activityRecordId'] === undefined
      ? undefined
      : str(payload, 'activityRecordId', issues);
  return done(issues, () => ({
    ...(activityRecordId !== undefined && { activityRecordId }),
    stepIndex: stepIndex ?? 0,
    phaseId: phaseId ?? null,
    by: by ?? '',
    reason: reason ?? '',
  }));
};

export const parseCarryOnMessage: PayloadParser<CarryOnMessage> = (payload) => {
  if (!isRecord(payload)) return NOT_OBJECT;
  const issues: string[] = [];
  const stepInId = str(payload, 'stepInId', issues);
  const by = str(payload, 'by', issues);
  return done(issues, () => ({ stepInId: stepInId ?? '', by: by ?? '' }));
};

export const parseAskAnswerMessage: PayloadParser<AskAnswerMessage> = (payload) => {
  if (!isRecord(payload)) return NOT_OBJECT;
  const issues: string[] = [];
  const stepKey = str(payload, 'stepKey', issues);
  const askId = str(payload, 'askId', issues);
  return done(issues, () => ({ stepKey: stepKey ?? '', askId: askId ?? '' }));
};

export const parseReleaseStopMessage: PayloadParser<ReleaseStopMessage> = (payload) => {
  if (!isRecord(payload)) return NOT_OBJECT;
  const issues: string[] = [];
  const epoch = nonNegInt(payload, 'epoch', issues);
  return done(issues, () => ({ epoch: epoch ?? 0 }));
};

export interface CrStatusQueryResult {
  status: CrStatus;
  currentStepIndex: number;
  currentActivityType: string | null;
  currentPhaseId: string | null;
  currentPhaseIndex: number;
  totalPhases: number;
  isPaused: boolean;
  resumeRequested: boolean;
  errorMessage: string | null;
  // Phase 6 — what this run was started with; null for runs from before it.
  definitionHash: string | null;
  // Phase 9 — malformed signals this run refused (bounded, newest last).
  rejectedSignals: RejectedSignal[];
  // The review gate the run is parked on, or null (_plans/review-override.md).
  // Absent from a worker that predates it.
  parkedGate?: ParkedGate | null;
  // The stop point it waits at, or null; the current arrival a release must name
  // (_plans/mvp-rework/10-cr-orchestration.md). Absent from a worker that predates them.
  stoppedAt?: string | null;
  stopEpoch?: number;
  // The step-in the run is parked on, or null (04-join-any-session) — what a carry-on must name.
  // Absent from a worker that predates it.
  steppedIn?: { stepInId: string } | null;
}

export interface CrProgressQueryResult {
  status: CrStatus;
  totalPhases: number;
  completedPhaseCount: number;
  cyclesUsedByStep: Record<number, number>;
}

// v9 exposes only the projected state shape; these compatibility types serve existing fixtures.
export { crInputUpdate, getStateQuery } from './state-updates.js';
