// A person stepping into a running headless step (_plans/mvp-rework/04-join-any-session.md, "API"):
// the request, its withdrawal, the carry-on and the step-in's end when the change request moves on.
// Core: ports only.
//
//   request   a `step_ins` row (pending) and the slot's request for the worker's watch; the record
//             is read again after the request is written, and a run that ended meanwhile (its
//             `finally` may have read the slot first) withdraws it
//   withdraw  a pending step-in the run has not reached a boundary for
//   carryOn   refused until the workflow names this step-in (the projected park); then the
//             chat's live session is closed (lease and slot released), the row `carried_on` with
//             the person's words, then the park-bound `carry_on` Update. The source row and input envelope are durable; retries reuse the same
//             input even after the park has retired
//   copy      (`mode: 'copy'`, step 9) a fork of the run's session in a new `run_copy`
//             conversation, opened at once; the run is untouched. Only where the harness forks
//   note      from a copy, while the run runs: a note on the slot's list, which the runner
//             delivers at its next boundary; a run that has ended is refused `RUN_ENDED`
//   noteToRun from whoever manages the change request (an agent's `note_to_run`, Rogo after a
//             skip), with no step-in: the same push, to a running headless attempt that is not a
//             panel member, not stepped into, on a harness that takes notes
//   closeCopy the person is done with the copy
//   moved     the backstop to carry on, woken by `cr.state.changed`: the live checkpoint's exact
//             owner keeps stopped sessions through park construction and carried-on sessions
//             through successor handoff; an obsolete owner's retirement is revision-fenced
//
// A step-in is always a person's (`requestedBy` is a person's `sub`); a model's question is 05's.

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';
import type { HarnessId } from '../../../agent-execution/core/domain/execution-profile.js';
import { harnessCapabilities } from '../../../agent-execution/core/domain/execution-profile.js';
import { stepSessionKey } from '../../../agent-execution/core/domain/session-key.js';
import { getLogger } from '../../../logger.js';
import { withRunContext } from '../../../run-context.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { CrStatus } from '../domain/workflow.js';
import type { IActivityRecordRepository } from '../ports/ActivityRecordRepository.port.js';
import {
  type CrStateProjection,
  getCrStateReader,
  type ICrStateReader,
} from '../ports/CrStateReader.port.js';
import { findRunHistory } from '../ports/RunHistory.port.js';
import type { IRunInterventions, RunNote } from '../ports/RunInterventions.port.js';
import {
  type IStepIns,
  type StepInAnchor,
  type StepInRow,
  StepInTakenError,
} from '../ports/StepIns.port.js';
import { requireCrInput } from '../state/control-inputs.js';
import { statusOf } from '../state/status.js';
import { validatedCrProjection } from '../state/validated-projection.js';
import { stepInStillOwned } from './current-owner.js';
import { headlessRunConversationId } from './headless-run.js';
import { emitSteppedIn } from './step-in-audit.js';

// A refusal the routes map once: its code, its HTTP status, its message.
export class StepInRefusedError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 409,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'StepInRefusedError';
  }
}

// The step-in's chat (step 7's `StepInChat`): its live session closed before a carry-on, and the
// chat closed when the step-in ends. Absent until it is wired.
export interface StepInChatControl {
  closeDriver(stepIn: StepInRow): Promise<void>;
  closeChat(stepIn: StepInRow): Promise<void>;
}

// The copy (step 9's `RunCopyChat`): opened at once as a fork of the run's key, closed by the
// person. Absent where it is not wired: no copy is offered.
export interface RunCopyControl {
  start(input: {
    stepInId: string;
    changeRequestId: string;
    activityRecordId: string;
    runKey: string;
    by: string;
  }): Promise<{ conversationId: string; source: Omit<StepInAnchor, 'seat'> }>;
  close(conversationId: string, by: string): Promise<void>;
}

// Whether a run on this harness can be copied (it forks).
export type CopyOffered = (harness: string) => boolean;

export interface StepInServiceDeps {
  readonly stepIns: () => IStepIns;
  readonly interventions: () => IRunInterventions;
  readonly records: () => Pick<IActivityRecordRepository, 'listForChangeRequest'>;
  readonly states?: () => Pick<ICrStateReader, 'read'>;
  readonly input?: typeof requireCrInput;
  // The control check every control makes (`CrNotControllableError` when the workflow cannot act).
  readonly assertCanAct?: (changeRequestId: string) => Promise<void>;
  readonly chat?: () => StepInChatControl | undefined;
  readonly copy?: () => RunCopyControl | undefined;
  readonly copyOffered?: CopyOffered;
  readonly logger: Pick<Logger, 'info' | 'warn'>;
  readonly now?: () => Date;
}

export interface StepInRequestInput {
  activityRecordId: string;
  mode: 'steer' | 'copy';
}

export interface StepInRequestResult {
  stepInId: string;
  conversationId: string | null;
}

// A note to the run named, from whoever manages the change request (`note_to_run`).
export interface RunNoteInput {
  readonly activityRecordId: string;
  readonly text: string;
  // The caller's actor id; `byName` the words the run is told it is from.
  readonly by: string;
  readonly byName?: string;
  // The attempt was named by an earlier read (an approval's gathered facts): one no longer running
  // is `STALE` — the note was meant for a run that has moved on — rather than `NOT_RUNNING`.
  readonly bound?: boolean;
}

// The attempt a note would reach now: the step it runs and its slot.
export interface RunningAttempt {
  readonly activityRecordId: string;
  readonly activityType: string;
  readonly stepKey: string;
  readonly phaseId: string | null;
  readonly harness: string | null;
}

// Where the run a person asks to step into sits, read off its record.
interface RunFacts {
  stepKey: string;
  stepId: string;
  cycle: number | null;
  phaseId: string | null;
  mode: string | null;
  harness: string | null;
  panelRole: string | null;
  status: string;
  // The run the record is in (`cr_runs.number`); null for a record placed in none, whose session
  // key is run 1's (`stepSessionKey`).
  run: number | null;
}

export class StepInService {
  private readonly now: () => Date;

  constructor(private readonly deps: StepInServiceDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  // Every act on a step-in runs in its change request's frame (run-logging 8.8).
  request(
    changeRequestId: string,
    input: StepInRequestInput,
    by: string,
  ): Promise<StepInRequestResult> {
    return withRunContext({ changeRequestId, activityRecordId: input.activityRecordId }, () =>
      this.requestIn(changeRequestId, input, by),
    );
  }

  private async requestIn(
    changeRequestId: string,
    input: StepInRequestInput,
    by: string,
  ): Promise<StepInRequestResult> {
    const run = await this.runOf(changeRequestId, input.activityRecordId);
    refuseRun(run);
    if (input.mode === 'copy') return this.requestCopy(changeRequestId, input, run, by);
    const conversationId = conversationOf(changeRequestId, run);
    const row = await this.create(changeRequestId, input.activityRecordId, run, by, conversationId);
    try {
      await this.deps.interventions().request(changeRequestId, run.stepKey, {
        stepInId: row.id,
        by,
        at: row.requestedAt.toISOString(),
      });
    } catch (error) {
      await this.deps.stepIns().remove(row.id);
      this.deps.logger.warn(
        { stepInId: row.id, reason: errorMessage(error), err: error },
        'step_in.request_failed',
      );
      throw new StepInRefusedError('UNAVAILABLE', 'The step-in could not reach the run', 503, {
        cause: error,
      });
    }
    // The run's own end may have read the slot before the request landed: read the record again.
    const after = await this.runOf(changeRequestId, input.activityRecordId);
    if (after.status !== 'in_progress') {
      await this.deps.interventions().withdraw(changeRequestId, run.stepKey);
      await this.deps
        .stepIns()
        .transition(row.id, ['pending'], 'withdrawn', { endedAt: this.now() });
      throw new StepInRefusedError('NOT_RUNNING', 'The run ended before it could stop', 409);
    }
    this.deps.logger.info({ stepInId: row.id, by }, 'step_in.requested');
    emitSteppedIn(row, 'requested');
    return { stepInId: row.id, conversationId };
  }

  // Ask a copy: the row (`open`), then the fork in its own conversation; a fork that cannot be
  // made takes the row with it, so nothing is recorded.
  private async requestCopy(
    changeRequestId: string,
    input: StepInRequestInput,
    run: RunFacts,
    by: string,
  ): Promise<StepInRequestResult> {
    const copy = this.deps.copy?.();
    const offered = this.deps.copyOffered ?? (() => false);
    if (copy === undefined || (run.harness !== null && !offered(run.harness))) {
      throw new StepInRefusedError('NO_FORK', 'A run on this harness cannot be copied', 422);
    }
    const row = await this.deps.stepIns().create({
      changeRequestId,
      activityRecordId: input.activityRecordId,
      stepKey: run.stepKey,
      phaseId: run.phaseId,
      mode: 'copy',
      requestedBy: by,
      conversationId: null,
      outcome: 'open',
    });
    let opened: Awaited<ReturnType<RunCopyControl['start']>>;
    try {
      opened = await copy.start({
        stepInId: row.id,
        changeRequestId,
        activityRecordId: input.activityRecordId,
        runKey: stepSessionKey({
          changeRequestId,
          stepId: run.stepId,
          cycle: run.cycle,
          run: run.run,
        }),
        by,
      });
    } catch (error) {
      await this.deps.stepIns().remove(row.id);
      this.deps.logger.warn(
        { stepInId: row.id, reason: errorMessage(error), err: error },
        'step_in.copy_failed',
      );
      throw error;
    }
    await this.deps.stepIns().transition(row.id, ['open'], 'open', {
      conversationId: opened.conversationId,
      anchor: { ...opened.source, seat: null },
    });
    emitSteppedIn(row, 'copy_opened');
    this.deps.logger.info({ stepInId: row.id, by }, 'step_in.copy_opened');
    return { stepInId: row.id, conversationId: opened.conversationId };
  }

  // A note from a copy to the run it copies, while that run runs.
  note(stepInId: string, text: string, by: string): Promise<StepInRow> {
    return this.inRowFrame(stepInId, (row) => this.noteOn(row, text, by));
  }

  private async noteOn(row: StepInRow, text: string, by: string): Promise<StepInRow> {
    const stepInId = row.id;
    if (row.mode !== 'copy' || row.outcome !== 'open') {
      throw new StepInRefusedError('NOT_OPEN', 'Notes go from an open copy only');
    }
    const run = await this.runOf(row.changeRequestId, row.activityRecordId);
    if (run.status !== 'in_progress') {
      throw new StepInRefusedError('RUN_ENDED', 'The run has ended: the note has nowhere to go');
    }
    await this.pushNote(row.changeRequestId, row.stepKey, { text, by }, { stepInId });
    this.deps.logger.info({ stepInId, by }, 'step_in.note_sent');
    emitSteppedIn(row, 'note_sent', { by });
    return row;
  }

  // A note to a running step from whoever manages the change request, with no step-in
  // (_plans/agent-cr-wait-note-and-step-handoff.md 2.2). Refused, in order: `STALE` (a bound
  // attempt that has moved on) or `NOT_RUNNING`, `PANEL_MEMBER`, `NOT_HEADLESS` (`refuseRun`'s own
  // checks — a panel's note goes to its consolidator), `STEPPED_IN` (a person is talking to it),
  // `NOTES_UNSUPPORTED` (its harness takes no note while it runs).
  noteToRun(changeRequestId: string, input: RunNoteInput): Promise<RunningAttempt> {
    return withRunContext({ changeRequestId, activityRecordId: input.activityRecordId }, () =>
      this.noteToRunIn(changeRequestId, input),
    );
  }

  private async noteToRunIn(changeRequestId: string, input: RunNoteInput): Promise<RunningAttempt> {
    const { record, run } = await this.recordOf(changeRequestId, input.activityRecordId);
    if (run.status !== 'in_progress' && input.bound === true) {
      throw new StepInRefusedError(
        'STALE',
        'The run the note was meant for has moved on: it was not sent to another step',
        409,
      );
    }
    refuseNoteRun(run);
    const open = await this.deps.stepIns().openSteerOf(changeRequestId);
    if (open !== null && open.activityRecordId === input.activityRecordId) {
      throw new StepInRefusedError(
        'STEPPED_IN',
        'A person has stepped into this run and is talking to it',
        409,
      );
    }
    if (run.harness === null || !takesNotes(run.harness)) {
      throw new StepInRefusedError(
        'NOTES_UNSUPPORTED',
        'This harness takes no note while it runs',
        422,
      );
    }
    await this.pushNote(
      changeRequestId,
      run.stepKey,
      {
        text: input.text,
        by: input.by,
        ...(input.byName !== undefined && { byName: input.byName }),
        from: 'manager',
      },
      { activityRecordId: input.activityRecordId },
    );
    this.deps.logger.info(
      { activityRecordId: input.activityRecordId, by: input.by },
      'step_in.run_note_sent',
    );
    emitRunNoteSent(changeRequestId, run, input.activityRecordId, input.by);
    return attemptOf(record.id, record.activityType, run);
  }

  // The attempt a note would reach now: the newest running headless attempt of the change request
  // that is not a panel member (a panel's note goes to its consolidator); null when none runs.
  async runningAttempt(changeRequestId: string): Promise<RunningAttempt | null> {
    const records = await this.deps.records().listForChangeRequest(changeRequestId);
    const running = records
      .filter((record) => record.status === 'in_progress')
      .map((record) => ({ record, run: runFactsOf(record) }))
      .filter(
        ({ run }) => run.mode === 'headless' && run.stepKey !== '' && run.panelRole !== 'member',
      )
      .toSorted((a, b) => b.record.createdAt.getTime() - a.record.createdAt.getTime());
    const first = running[0];
    return first === undefined
      ? null
      : attemptOf(first.record.id, first.record.activityType, { ...first.run, run: null });
  }

  // The one push both notes use: onto the slot's list, which the run's watch takes at its next
  // boundary. A push that fails is `UNAVAILABLE`.
  private async pushNote(
    changeRequestId: string,
    stepKey: string,
    note: Omit<RunNote, 'at'>,
    facts: Record<string, string>,
  ): Promise<void> {
    try {
      await this.deps.interventions().pushNote(changeRequestId, stepKey, {
        ...note,
        at: this.now().toISOString(),
      });
    } catch (error) {
      this.deps.logger.warn(
        { ...facts, reason: errorMessage(error), err: error },
        'step_in.note_failed',
      );
      throw new StepInRefusedError('UNAVAILABLE', 'The note could not reach the run', 503, {
        cause: error,
      });
    }
  }

  // The person is done with a copy.
  closeCopy(stepInId: string, by: string): Promise<StepInRow> {
    return this.inRowFrame(stepInId, (row) => this.closeCopyOf(row, by));
  }

  private async closeCopyOf(row: StepInRow, by: string): Promise<StepInRow> {
    const stepInId = row.id;
    if (row.mode !== 'copy') {
      throw new StepInRefusedError('NOT_A_COPY', 'Only a copy is closed this way');
    }
    const closed = await this.deps
      .stepIns()
      .transition(stepInId, ['open'], 'closed', { endedAt: this.now() });
    if (closed === null) return row;
    if (row.conversationId !== null) await this.deps.copy?.()?.close(row.conversationId, by);
    this.deps.logger.info({ stepInId, by }, 'step_in.copy_closed');
    return closed;
  }

  // What a person may do with a run: step in, talk once stopped, ask a copy — from the harness's
  // declaration, so the page never decides by a harness id.
  offerFor(
    changeRequestId: string,
    activityRecordId: string,
  ): Promise<{
    stepIn: boolean;
    chat: boolean;
    copy: boolean;
    reason: string | null;
    conversationId: string | null;
  }> {
    return withRunContext({ changeRequestId, activityRecordId }, () =>
      this.offerIn(changeRequestId, activityRecordId),
    );
  }

  private async offerIn(
    changeRequestId: string,
    activityRecordId: string,
  ): Promise<{
    stepIn: boolean;
    chat: boolean;
    copy: boolean;
    reason: string | null;
    conversationId: string | null;
  }> {
    const run = await this.runOf(changeRequestId, activityRecordId);
    const conversationId =
      run.mode === 'headless' && run.stepKey !== '' ? conversationOf(changeRequestId, run) : null;
    // Whether a stopped run of this harness can be talked to: asked of a stopped record too.
    const chat = run.harness === null || chatHeld(run.harness);
    try {
      refuseRun(run);
    } catch (error) {
      if (!(error instanceof StepInRefusedError)) throw error;
      return { stepIn: false, chat, copy: false, reason: error.message, conversationId };
    }
    const offered = this.deps.copyOffered ?? (() => false);
    return {
      stepIn: true,
      chat,
      copy: this.deps.copy?.() !== undefined && run.harness !== null && offered(run.harness),
      reason: null,
      conversationId,
    };
  }

  withdraw(stepInId: string, by: string): Promise<StepInRow> {
    return this.inRowFrame(stepInId, (row) => this.withdrawOf(row, by));
  }

  private async withdrawOf(row: StepInRow, by: string): Promise<StepInRow> {
    const stepInId = row.id;
    if (row.outcome === 'stopped') {
      throw new StepInRefusedError(
        'ALREADY_STOPPED',
        'The run has stopped already: carry it on instead',
      );
    }
    const done = await this.deps
      .stepIns()
      .transition(stepInId, ['pending'], 'withdrawn', { endedAt: this.now() });
    if (done === null) {
      throw new StepInRefusedError('NOT_PENDING', `The step-in is ${row.outcome}`);
    }
    await this.deps.interventions().withdraw(row.changeRequestId, row.stepKey);
    this.deps.logger.info({ stepInId, by }, 'step_in.withdrawn');
    emitSteppedIn(done, 'withdrawn', { by });
    return done;
  }

  carryOn(stepInId: string, input: { message?: string }, by: string): Promise<StepInRow> {
    return this.inRowFrame(stepInId, (row) => this.carryOnOf(row, input, by));
  }

  private async carryOnOf(
    row: StepInRow,
    input: { message?: string },
    by: string,
  ): Promise<StepInRow> {
    const stepInId = row.id;
    if (row.mode !== 'steer' || (row.outcome !== 'stopped' && row.outcome !== 'carried_on')) {
      throw new StepInRefusedError('NOT_STOPPED', `The step-in is ${row.outcome}`);
    }
    if (row.outcome === 'carried_on') {
      await this.deliverCarryOn(row, by);
      return row;
    }
    await this.deps.assertCanAct?.(row.changeRequestId);
    const projection = await this.waitingProjection(row);
    await this.deps.chat?.()?.closeDriver(row);
    const carried = await this.deps.stepIns().transition(row.id, ['stopped'], 'carried_on', {
      carryOnMessage: input.message?.trim() === '' ? null : (input.message ?? null),
      carriedOnBy: by,
      carriedOnAt: this.now(),
    });
    // Another carry-on of the same row won the race: its source owns the input; this retry uses that same identity.
    const stored = carried ?? (await this.rowOf(row.id));
    // On the record once: the carry-on that wrote the row, not a retry or a lost race.
    if (carried !== null) emitSteppedIn(row, 'carried_on', { by });
    await this.deliverCarryOn(stored, by, projection);
    this.deps.logger.info({ stepInId, by }, 'step_in.carried_on');
    return stored;
  }

  // The person's carry-on of the step-in the run is parked on — what a person's Resume of a
  // stepped-in change request is. Null when the run is parked on none.
  async carryOnParked(changeRequestId: string, by: string): Promise<StepInRow | null> {
    const projection = await (this.deps.states ?? getCrStateReader)().read(changeRequestId);
    const park = projection?.state.park;
    if (park?.kind !== 'stepped_in') return null;
    const source = [park.sourceRef, ...(park.sourceRefs ?? [])].find(
      (ref) => ref?.kind === 'step_in',
    );
    if (source == null) return null;
    return this.carryOn(source.id, {}, by);
  }

  async get(stepInId: string): Promise<StepInRow> {
    return this.rowOf(stepInId);
  }

  listForChangeRequest(changeRequestId: string): Promise<StepInRow[]> {
    return this.deps.stepIns().listForChangeRequest(changeRequestId);
  }

  listOpenBy(by: string, viewer: Viewer): Promise<StepInRow[]> {
    return this.deps.stepIns().listOpenBy(by, viewer);
  }

  // Events can arrive after newer checkpoints, or during park construction. Only the live
  // exact owner can authorize retirement; the write is fenced against a concurrent checkpoint.
  moved(changeRequestId: string, _from: CrStatus | null, _to: CrStatus): Promise<void> {
    return withRunContext({ changeRequestId }, () => this.movedIn(changeRequestId));
  }

  private async movedIn(changeRequestId: string): Promise<void> {
    const stepIns = this.deps.stepIns();
    const open = await stepIns.openSteerOf(changeRequestId);
    const carried = await stepIns.unclaimedCarriedOn(changeRequestId);
    for (const row of [...(open?.outcome === 'stopped' ? [open] : []), ...carried])
      await this.retireMovedStepIn(row);
  }

  private async retireMovedStepIn(row: StepInRow): Promise<void> {
    if (row.outcome !== 'stopped' && row.outcome !== 'carried_on') return;
    const projection = await (this.deps.states ?? getCrStateReader)().read(row.changeRequestId);
    if (projection === null) return;
    const state = validatedCrProjection(row.changeRequestId, projection);
    if (stepInStillOwned(state, row)) return;
    const ended = await this.deps.stepIns().supersedeIfCurrent({
      id: row.id,
      changeRequestId: row.changeRequestId,
      activityRecordId: row.activityRecordId,
      outcome: row.outcome,
      generation: projection.generation,
      seq: projection.seq,
      endedAt: this.now(),
    });
    if (ended === null) return;
    await this.deps.interventions().retireStepIn(row.changeRequestId, row.stepKey, row.id);
    await this.deps.chat?.()?.closeChat(ended);
    this.deps.logger.info({ stepInId: row.id, to: statusOf(state) }, 'step_in.superseded');
    emitSteppedIn(ended, 'superseded');
  }

  private async waitingProjection(row: StepInRow): Promise<CrStateProjection> {
    const projection = await (this.deps.states ?? getCrStateReader)().read(row.changeRequestId);
    const park = projection?.state.park;
    const sources = [park?.sourceRef, ...(park?.sourceRefs ?? [])];
    if (
      projection === null ||
      park?.kind !== 'stepped_in' ||
      !sources.some((source) => source?.kind === 'step_in' && source.id === row.id)
    ) {
      throw new StepInRefusedError(
        'NOT_PARKED_YET',
        'Stopped; the change request is not parked on it yet — the other reviewers finish first',
      );
    }
    return projection;
  }

  private async deliverCarryOn(
    row: StepInRow,
    by: string,
    projection?: CrStateProjection,
  ): Promise<void> {
    const receipt = await (this.deps.input ?? requireCrInput)({
      changeRequestId: row.changeRequestId,
      action: { kind: 'carry_on', stepInId: row.id },
      source: { kind: 'step_in', id: row.id },
      data: { stepInId: row.id, by: row.carriedOnBy ?? by },
      ...(projection === undefined ? {} : { projection }),
    });
    if (!receipt.accepted)
      throw new StepInRefusedError('INPUT_REFUSED', receipt.reason ?? 'The carry-on was refused');
  }

  private async create(
    changeRequestId: string,
    activityRecordId: string,
    run: RunFacts,
    by: string,
    conversationId: string | null,
  ): Promise<StepInRow> {
    try {
      return await this.deps.stepIns().create({
        changeRequestId,
        activityRecordId,
        stepKey: run.stepKey,
        phaseId: run.phaseId,
        mode: 'steer',
        requestedBy: by,
        conversationId,
        outcome: 'pending',
      });
    } catch (error) {
      if (!(error instanceof StepInTakenError)) throw error;
      const open = await this.deps.stepIns().openSteerOf(changeRequestId);
      throw new StepInRefusedError(
        'ALREADY_STEPPED_IN',
        `${open?.requestedBy ?? 'Someone'} has stepped in already`,
      );
    }
  }

  // The step-in's row, and the work on it in its change request's frame.
  private async inRowFrame<T>(stepInId: string, fn: (row: StepInRow) => Promise<T>): Promise<T> {
    const row = await this.rowOf(stepInId);
    return withRunContext(
      { changeRequestId: row.changeRequestId, activityRecordId: row.activityRecordId },
      () => fn(row),
    );
  }

  private async rowOf(stepInId: string): Promise<StepInRow> {
    const row = await this.deps.stepIns().get(stepInId);
    if (row === null) throw new StepInRefusedError('NOT_FOUND', 'No such step-in', 404);
    return row;
  }

  private async runOf(changeRequestId: string, activityRecordId: string): Promise<RunFacts> {
    const { run } = await this.recordOf(changeRequestId, activityRecordId);
    return run;
  }

  private async recordOf(
    changeRequestId: string,
    activityRecordId: string,
  ): Promise<{ record: { id: string; activityType: string }; run: RunFacts }> {
    const records = await this.deps.records().listForChangeRequest(changeRequestId);
    const record = records.find((r) => r.id === activityRecordId);
    if (record === undefined) {
      throw new StepInRefusedError('NOT_FOUND', 'No such run on this change request', 404);
    }
    return {
      record,
      run: { ...runFactsOf(record), run: await runNumberOf(changeRequestId, record.runId) },
    };
  }
}

function attemptOf(activityRecordId: string, activityType: string, run: RunFacts): RunningAttempt {
  return {
    activityRecordId,
    activityType,
    stepKey: run.stepKey,
    phaseId: run.phaseId,
    harness: run.harness,
  };
}

// The note's audit: `cr.stepped_in` `note_sent` with no step-in, `by` the caller.
function emitRunNoteSent(
  changeRequestId: string,
  run: RunFacts,
  activityRecordId: string,
  by: string,
): void {
  emitSteppedIn(
    {
      id: null,
      changeRequestId,
      activityRecordId,
      stepKey: run.stepKey,
      phaseId: run.phaseId,
      mode: null,
      requestedBy: by,
    },
    'note_sent',
    { by },
  );
}

// The number of the run a record is placed in, or null when it is in none (or run history is not
// wired here).
async function runNumberOf(
  changeRequestId: string,
  runId: string | null | undefined,
): Promise<number | null> {
  const history = findRunHistory();
  if (runId === null || runId === undefined || history === undefined) return null;
  const runs = await history.runs(changeRequestId);
  return runs.find((r) => r.id === runId)?.number ?? null;
}

function runFactsOf(record: {
  status: string;
  phaseId: string | null;
  inputData: Record<string, unknown> | null;
}): Omit<RunFacts, 'run'> {
  const input = record.inputData ?? {};
  const stepKey = typeof input['stepKey'] === 'string' ? input['stepKey'] : '';
  const cut = stepKey.lastIndexOf('/cycle-');
  const execution = (input['execution'] ?? {}) as { mode?: unknown; harness?: unknown };
  const panel = (input['panel'] ?? {}) as { role?: unknown };
  return {
    stepKey,
    stepId: cut === -1 ? stepKey : stepKey.slice(0, cut),
    cycle: cut === -1 ? null : Number(stepKey.slice(cut + '/cycle-'.length)),
    phaseId: record.phaseId,
    mode: typeof execution.mode === 'string' ? execution.mode : null,
    harness: typeof execution.harness === 'string' ? execution.harness : null,
    panelRole: typeof panel.role === 'string' ? panel.role : null,
    status: record.status,
  };
}

// The run's refusals, in the plan's order.
function refuseRun(run: RunFacts): void {
  refuseNoteRun(run);
  if (run.harness !== null && !resumes(run.harness)) {
    throw new StepInRefusedError(
      'NOT_RESUMABLE',
      'This harness cannot resume a session: its run cannot be stepped into',
      422,
    );
  }
}

// The checks a step-in and a note share: the run runs, is no panel member, and is headless.
function refuseNoteRun(run: RunFacts): void {
  if (run.status !== 'in_progress') {
    throw new StepInRefusedError('NOT_RUNNING', 'The run is not running', 409);
  }
  if (run.panelRole === 'member') {
    throw new StepInRefusedError('PANEL_MEMBER', 'A panel member cannot be stepped into', 409);
  }
  if (run.mode !== 'headless' || run.stepKey === '') {
    throw new StepInRefusedError('NOT_HEADLESS', 'Only a headless run can be stepped into', 422);
  }
}

// Whether a running headless attempt on the harness takes a note; an unknown one does not.
function takesNotes(harness: string): boolean {
  try {
    return harnessCapabilities(harness as HarnessId).notes;
  } catch (error) {
    getLogger().debug({ err: error, harness }, 'step_in.harness_unknown');
    return false;
  }
}

// Whether a stopped run on the harness can be talked to: its read-only hold is its own. A `checked`
// harness (Codex) would need a throwaway copy of the worktree, unproven (04 step 8, unverified).
function chatHeld(harness: string): boolean {
  try {
    return harnessCapabilities(harness as HarnessId).readOnly === 'held';
  } catch (error) {
    getLogger().debug({ err: error, harness }, 'step_in.harness_unknown');
    return false;
  }
}

// Whether the harness resumes a session; an unknown one does not.
function resumes(harness: string): boolean {
  try {
    return harnessCapabilities(harness as HarnessId).resumes;
  } catch (error) {
    getLogger().debug({ err: error, harness }, 'step_in.harness_unknown');
    return false;
  }
}

// The run's `headless_run` conversation: its seat's session key's id.
function conversationOf(changeRequestId: string, run: RunFacts): string | null {
  return headlessRunConversationId(
    stepSessionKey({ changeRequestId, stepId: run.stepId, cycle: run.cycle, run: run.run }),
  );
}

// ── The process's one service (the api's) ──────────────────────────────────

let _service: StepInService | undefined;

export function registerStepInService(service: StepInService): void {
  _service = service;
}

export function findStepInService(): StepInService | undefined {
  return _service;
}

export function getStepInService(): StepInService {
  if (!_service) throw new Error('StepInService not wired. Call wireApiPorts() first.');
  return _service;
}

export function resetStepInService(): void {
  _service = undefined;
}
