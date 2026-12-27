// What the executor does about a person's step-ins around one headless attempt
// (_plans/mvp-rework/04-join-any-session.md, "The executor"):
//
//   - before the run: the CR's carried-on steer is claimed for the first run of the same
//     `<stepId>--<activityType>`, at any cycle — one atomic claim, and a failed read fails the
//     attempt loudly — and the run carries that session on (`continueRun`, trigger `carry_on`)
//   - a run that stopped for a step-in: its row `stopped`, with when, how long the stop took and
//     01's anchor; the slot's request withdrawn. A successor of an interrupted run takes the row
//     over (`activity_record_id`)
//   - a run that ended for good while a step-in was pending — delivered, failed, cancelled: the
//     row `too_late`, the request withdrawn, a note in the run's thread
//   - an interrupted end keeps the row pending and the request on the slot: the re-run of the slot
//     reads it at its first poll and stops at its first boundary
//
// Only for a headless run on a change request whose ports are wired; never a panel member's.

import type {
  AgentConfig,
  AgentContext,
  AgentResult,
} from '../../../../agent-execution/core/domain/agent.js';
import { seatSessionKey } from '../../../../agent-execution/core/domain/session-anchor.js';
import type { SessionSeat } from '../../../../agent-execution/core/domain/session-seat.js';
import { findHostedSessionStore } from '../../../../agent-execution/core/ports/HostedSessionStore.port.js';
import { getLogger } from '../../../../logger.js';
import { WorkerInterruptedError } from '../../../core/domain/cancellation.js';
import type { ExecuteActivityInput } from '../../../core/domain/inputs.js';
import { findRunInterventions } from '../../../core/ports/RunInterventions.port.js';
import {
  findStepIns,
  type IStepIns,
  isCycleOf,
  type StepInAnchor,
  type StepInRow,
} from '../../../core/ports/StepIns.port.js';
import { emitSteppedIn } from '../../../core/step-in/step-in-audit.js';
import { carryOnContinuation, continueRun } from './session-continuation.js';

export interface StepInAttempt {
  // The carried-on steer this attempt claimed, or null.
  readonly carriedOn: StepInRow | null;
  // The run returned this result.
  returned(result: AgentResult): Promise<void>;
  // The run threw: an interruption keeps a pending step-in for the re-run; anything else ends it.
  threw(error: unknown, signal: AbortSignal | undefined): Promise<void>;
}

const NO_ATTEMPT: StepInAttempt = {
  carriedOn: null,
  returned: () => Promise.resolve(),
  threw: () => Promise.resolve(),
};

export interface StepInAttemptInput {
  readonly input: ExecuteActivityInput;
  readonly context: AgentContext;
  readonly recordId: string;
  // `runStepId`: `<stepId>--<activityType>` (and its phase, its panel member).
  readonly stepId: string;
  readonly agentConfig: Pick<AgentConfig, 'mode'>;
  // A line in the run's thread (`RunThread.onEvent`), when it has one.
  readonly note?: (text: string) => void;
}

export async function beginStepInAttempt(args: StepInAttemptInput): Promise<StepInAttempt> {
  const stepIns = findStepIns();
  const { input, context } = args;
  if (
    stepIns === undefined ||
    args.agentConfig.mode !== 'headless' ||
    input.panel?.role === 'member'
  ) {
    return NO_ATTEMPT;
  }
  // Fails loudly: a carry-on the attempt cannot read is not quietly a fresh run.
  const carriedOn = await stepIns.claimCarriedOn(input.changeRequestId, args.stepId, args.recordId);
  const resumed: { value: boolean | null } = { value: null };
  if (carriedOn !== null) carryOn(context, carriedOn, resumed);
  return {
    carriedOn,
    returned: async (result) => {
      await recordCarryOn(stepIns, carriedOn, args.recordId, resumed, args.note);
      if (result.steppedIn === undefined) {
        await tooLate(stepIns, args, `the run ended ${result.status}`);
        return;
      }
      await stopped(stepIns, args, result.steppedIn.stepInId);
    },
    threw: async (error, signal) => {
      await recordCarryOn(stepIns, carriedOn, args.recordId, resumed, args.note);
      if (interrupted(error, signal)) return;
      await tooLate(stepIns, args, 'the run failed');
    },
  };
}

// The run carries the claimed session on, under its anchor's seat (the chat's and the stopped
// run's key), with the person's words.
function carryOn(context: AgentContext, row: StepInRow, resumed: { value: boolean | null }): void {
  if (context.budgetContinuations !== undefined) context.hydrateFrom = row.activityRecordId;
  const seat = seatOf(row.anchor) ?? context.seat;
  if (seat === undefined) return;
  const name = row.carriedOnBy ?? row.requestedBy;
  const { message, freshSection } = carryOnContinuation(name, row.carryOnMessage);
  continueRun(context, {
    anchorSeat: seat,
    message,
    freshSection,
    trigger: 'carry_on',
    onResumeDecided: (value) => {
      resumed.value = value;
    },
  });
}

export async function carriedOnSeat(
  changeRequestId: string,
  stepId: string,
): Promise<SessionSeat | undefined> {
  const waiting = await findStepIns()?.unclaimedCarriedOn(changeRequestId);
  return seatOf(waiting?.find((row) => isCycleOf(row.stepKey, stepId))?.anchor ?? null);
}

function seatOf(anchor: StepInAnchor | null): SessionSeat | undefined {
  return anchor?.seat ?? undefined;
}

// Whether the carried-on run resumed the session (01's match) or started fresh.
async function recordCarryOn(
  stepIns: IStepIns,
  row: StepInRow | null,
  recordId: string,
  resumed: { value: boolean | null },
  note: ((text: string) => void) | undefined,
): Promise<void> {
  if (row === null || resumed.value === null) return;
  if (!resumed.value) {
    note?.(
      'The assignment changed since the person stepped in: this run started fresh, told what ' +
        'they said, instead of carrying on the conversation.',
    );
  }
  await stepIns.transition(row.id, ['carried_on'], 'carried_on', {
    carryOnRecordId: recordId,
    carryOnResumed: resumed.value,
  });
}

// The run stopped for the step-in: the row `stopped` with the anchor its session left, and the
// slot's request withdrawn. A successor of an interrupted run takes the row over here.
async function stopped(
  stepIns: IStepIns,
  args: StepInAttemptInput,
  stepInId: string,
): Promise<void> {
  const { input, context } = args;
  const row = await stepIns.get(stepInId);
  const at = new Date();
  const anchor = await anchorOf(context.seat);
  const done = await stepIns.transition(stepInId, ['pending'], 'stopped', {
    activityRecordId: args.recordId,
    stoppedAt: at,
    ...(row !== null && { stopWaitMs: Math.max(0, at.getTime() - row.requestedAt.getTime()) }),
    anchor,
  });
  if (done === null) {
    getLogger().warn({ stepInId, outcome: row?.outcome ?? null }, 'step_in.stop.not_pending');
  } else {
    emitSteppedIn(done, 'stopped', { stopWaitMs: done.stopWaitMs });
  }
  await findRunInterventions()?.withdraw(input.changeRequestId, context.stepKey);
  getLogger().info({ stepInId }, 'step_in.stopped');
}

// The run ended for good while a step-in was pending on its slot: too late to stop it.
async function tooLate(stepIns: IStepIns, args: StepInAttemptInput, why: string): Promise<void> {
  const { input, context } = args;
  const pending = await stepIns.pendingOfSlot(input.changeRequestId, context.stepKey);
  if (pending.length === 0) return;
  for (const row of pending) {
    const ended = await stepIns.transition(row.id, ['pending'], 'too_late', {
      endedAt: new Date(),
    });
    if (ended !== null) emitSteppedIn(ended, 'too_late', { activityRecordId: args.recordId });
    getLogger().info({ stepInId: row.id, why }, 'step_in.too_late');
  }
  await findRunInterventions()?.withdraw(input.changeRequestId, context.stepKey);
  args.note?.(`It finished before it could stop: ${why}.`);
}

// The anchor 01's driver left for the run's session.
async function anchorOf(seat: SessionSeat | undefined): Promise<StepInAnchor | null> {
  if (seat === undefined) return null;
  const key = seatSessionKey(seat);
  // An unreadable session row is recorded as no anchor, as before — the step-in then cannot
  // resume the session — and the line says why (run-logging 5.4).
  const row = await findHostedSessionStore()
    ?.get(key)
    .catch((error: unknown) => {
      getLogger().warn({ key, err: error }, 'step_in.anchor_unreadable');
      return null;
    });
  if (row === null || row === undefined) {
    return {
      key,
      providerSessionId: null,
      harness: null,
      model: null,
      cwd: null,
      agentId: null,
      seat,
    };
  }
  return {
    key,
    providerSessionId: row.providerSessionId,
    harness: row.tuple.harness,
    model: row.tuple.model,
    cwd: row.tuple.cwd,
    agentId: row.tuple.agentId,
    seat: row.seat ?? seat,
  };
}

// An interruption (the worker shutting down under the run) — not an end.
function interrupted(error: unknown, signal: AbortSignal | undefined): boolean {
  return (
    error instanceof WorkerInterruptedError || signal?.reason instanceof WorkerInterruptedError
  );
}
