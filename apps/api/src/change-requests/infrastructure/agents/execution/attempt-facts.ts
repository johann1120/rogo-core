// The executor's two facts for the CR retrospective (_plans/cr-retro/detailed-design.md §4):
// `step.attempt_started` (1.3) once a step's context is gathered, and `git.delivered` (1.8a)
// once its commit is made. Both read a little more than the executor already holds, and both
// are best-effort to the last line: a failed read or emit leaves the step exactly as it was.
//
// A record placed in a round (_plans/activity-data-model.md, 3.5) takes its trigger from the
// round: the seat's first attempt in it says why the round opened (the round's `openedBy` and
// its redo request), a later one is a resume, an answer or a carry-on; `previousRecordId` and
// `attemptOfStep` count the seat's records in that round only. When the round cannot be read the
// opening the workflow told the executor stands in for it (D4: the reason never hangs on that
// read). A record with no round keeps the old rule (`stepTrigger`).

import { capList, fitPayload } from '@rogo/audit-events';
import { getLogger } from '../../../../logger.js';
import { auditPanelOf } from '../../../../platform/core/audit/panel.js';
import {
  type AppliedRedo,
  type PriorStepRecord,
  type RoundOpeningFact,
  roundAttemptTrigger,
  stepTrigger,
} from '../../../../platform/core/audit/step-trigger.js';
import { systemText } from '../../../../platform/core/audit/text.js';
import { emitAudit } from '../../../../platform/core/ports/AuditEmitter.port.js';
import { getGitService } from '../../../../shared/core/ports/GitService.port.js';
import type { RoundOpening, Seat } from '../../../core/domain/run-history.js';
import { currentRunScopeFromHistory } from '../../../core/domain/run-history-scope.js';
import { getCrStore, type ICrAttempts } from '../../../core/ports/CrStore.port.js';
import { getRedoRequests } from '../../../core/ports/RedoRequests.port.js';

export interface AttemptStartedArgs {
  changeRequestId: string;
  activityRecordId: string;
  activityType: string;
  phaseId: string | null;
  // The step's id without its cycle, and its key with it.
  stepId: string;
  stepKey: string;
  cycle: number;
  temporalAttempt: number;
  priorCommentCount: number;
  // The run's place on a panel (review-panels 5.3) — its `PanelRunContext`, or
  // anything carrying `role` and a member's `key`. Absent: read off the
  // record's own `inputData.panel`, which a panel run records (3.2).
  panel?: unknown;
  // The attempt carries on a person's step-in (04-join-any-session): trigger `carry_on`.
  carriedOn?: boolean;
  // The attempt carries the person's answers to this ask (05-asking-the-person): trigger `answer`.
  answerTo?: string | undefined;
  // The record's round and seat (activity-data-model 3.5), and the opening the workflow told for
  // that round (null when nothing told one, e.g. an inferred placement into an existing round).
  // Absent: the record has no round, and the trigger is the old rule's.
  round?: { roundId: string; seat: Seat; told: RoundOpening | null };
}

// Why an attempt ran, as `step.attempt_started` carries it and as the record
// keeps it (`activity_records.trigger`, run-analysis-service 2.1).
export type AttemptTrigger = Record<string, unknown>;

// Emits the fact and returns its payload for the record; null when it could
// not be read (best-effort, like the fact).
export async function emitStepAttemptStarted(
  // The CR store's attempts (one-cr-store 10.1): the step's earlier records are read there.
  attempts: Pick<ICrAttempts, 'find'>,
  args: AttemptStartedArgs,
): Promise<AttemptTrigger | null> {
  try {
    const facts =
      args.round === undefined
        ? await stepFacts(attempts, args)
        : await roundFacts(attempts, args, args.round);
    const { previous, attemptOfStep, trigger, redoNumber } = facts;
    const panel = args.panel ?? panelOf(facts.ownInputData);
    const payload = {
      stepId: args.stepId,
      stepKey: args.stepKey,
      cycle: args.cycle,
      attemptOfStep,
      trigger,
      temporalAttempt: args.temporalAttempt,
      ...(previous !== null && { previousRecordId: previous.id }),
      ...(previous?.errorMessage != null && { previousError: systemText(previous.errorMessage) }),
      ...(redoNumber !== undefined && { redoNumber }),
      priorCommentCount: args.priorCommentCount,
    };
    emitAudit({ type: 'step.attempt_started', subject: subjectOf({ ...args, panel }), payload });
    return payload;
  } catch (error) {
    getLogger().warn(
      { activityRecordId: args.activityRecordId, err: error },
      'audit.step_attempt_started.failed',
    );
    return null;
  }
}

interface PriorRecord extends PriorStepRecord {
  readonly errorMessage: string | null;
}

interface TriggerFacts {
  previous: PriorRecord | null;
  attemptOfStep: number;
  trigger: ReturnType<typeof stepTrigger>['trigger'];
  redoNumber?: number;
  ownInputData: unknown;
}

// The old rule, for a record with no round: every record of this step id in the current run
// (activity-data-model 5.1; legacy-tolerant), whatever its cycle (its key is
// `<stepId>/cycle-<n>`), and the change request's applied redos.
async function stepFacts(
  attempts: Pick<ICrAttempts, 'find'>,
  args: AttemptStartedArgs,
): Promise<TriggerFacts> {
  const scope = await currentRunScopeFromHistory(args.changeRequestId);
  const records = await attempts.find({
    crId: args.changeRequestId,
    phaseId: args.phaseId,
    activityType: args.activityType,
    runScope: { currentRunId: scope.currentRunId, hasRuns: scope.hasRuns },
    orderBy: [{ by: 'startedAt' }],
  });
  const ofStep = records.filter((r) => stepKeyOf(r.inputData)?.startsWith(`${args.stepId}/`));
  const earlier = ofStep.filter((r) => r.id !== args.activityRecordId);
  const previous = earlier.at(-1) ?? null;
  const requests = await getRedoRequests().list(args.changeRequestId);
  const redos: AppliedRedo[] = requests.flatMap((r) =>
    r.appliedAt === null ? [] : [{ number: r.number, appliedAt: r.appliedAt }],
  );
  const { trigger, redoNumber } = stepTrigger({
    previous,
    cycle: args.cycle,
    redos,
    ...(args.carriedOn === true && { carriedOn: true }),
    ...(args.answerTo !== undefined && { answerTo: args.answerTo }),
  });
  return {
    previous,
    attemptOfStep: earlier.length + 1,
    trigger,
    ...(redoNumber !== undefined && { redoNumber }),
    ownInputData: records.find((r) => r.id === args.activityRecordId)?.inputData,
  };
}

const OPENED_BY = new Set<string>(['first', 'send_back', 'redo']);

// The round's rule: the round's stored opening, and the seat's earlier records in the round.
async function roundFacts(
  attempts: Pick<ICrAttempts, 'find'>,
  args: AttemptStartedArgs,
  round: NonNullable<AttemptStartedArgs['round']>,
): Promise<TriggerFacts> {
  let opening = round.told;
  let earlier: PriorRecord[] = [];
  let ownInputData: unknown;
  try {
    const [stored, records] = await Promise.all([
      // The round as the change request's CR store document holds it (one-cr-store 6.1).
      getCrStore()
        .read(args.changeRequestId)
        .then(
          (read) =>
            read?.view.runs
              ?.flatMap((run) => run.steps.flatMap((step) => step.rounds))
              .find((one) => one.id === round.roundId) ?? null,
        ),
      attempts.find({
        roundId: round.roundId,
        activityType: args.activityType,
        seat: round.seat,
        orderBy: [{ by: 'startedAt' }],
      }),
    ]);
    if (stored !== null && OPENED_BY.has(stored.openedBy)) {
      opening = {
        openedBy: stored.openedBy,
        redoRequestId: stored.redoRequestId,
      };
    }
    earlier = records.filter((r) => r.id !== args.activityRecordId);
    ownInputData = records.find((r) => r.id === args.activityRecordId)?.inputData;
  } catch (error) {
    // The told opening stands in (D4); with none told, the round's rule cannot run at all.
    if (opening === null) throw error;
    getLogger().warn(
      { activityRecordId: args.activityRecordId, roundId: round.roundId, err: error },
      'audit.step_attempt_started.round_unread',
    );
  }
  opening ??= { openedBy: 'first', redoRequestId: null };
  const previous = earlier.at(-1) ?? null;
  const { trigger, redoNumber } = roundAttemptTrigger({
    opening: await openingFact(args.changeRequestId, opening),
    previous,
    ...(args.carriedOn === true && { carriedOn: true }),
    ...(args.answerTo !== undefined && { answerTo: args.answerTo }),
  });
  return {
    previous,
    attemptOfStep: earlier.length + 1,
    trigger,
    ...(redoNumber !== undefined && { redoNumber }),
    ownInputData,
  };
}

// The opening with its redo request's number, when the request can be read.
async function openingFact(
  changeRequestId: string,
  opening: RoundOpening,
): Promise<RoundOpeningFact> {
  if (opening.openedBy !== 'redo' || opening.redoRequestId === null) {
    return { openedBy: opening.openedBy };
  }
  const requests = await getRedoRequests()
    .list(changeRequestId)
    .catch((error: unknown) => {
      getLogger().warn({ err: error }, 'audit.step_attempt_started.redo_unread');
      return [];
    });
  const request = requests.find((r) => r.id === opening.redoRequestId);
  return request === undefined
    ? { openedBy: 'redo' }
    : { openedBy: 'redo', redoNumber: request.number };
}

export interface GitDeliveredArgs {
  changeRequestId: string;
  activityRecordId: string;
  activityType: string;
  phaseId: string | null;
  repositoryId: string;
  headAtStart: string | null;
  deliveredSha: string;
  // The run's place on a panel (review-panels 5.3), as on `AttemptStartedArgs`.
  panel?: unknown;
}

export async function emitGitDelivered(args: GitDeliveredArgs): Promise<void> {
  try {
    // The files the step changed: its start to its commit, paths only. With no start (a
    // worktree that did not exist yet) the commit alone is the fact.
    const changed =
      args.headAtStart === null
        ? []
        : await getGitService().changedFiles(
            args.repositoryId,
            args.changeRequestId,
            args.headAtStart,
            args.deliveredSha,
          );
    const files = capList(
      changed.map((f) => f.path),
      100,
    );
    emitAudit({
      type: 'git.delivered',
      subject: subjectOf(args),
      payload: fitPayload(
        {
          ...(args.headAtStart !== null && { headAtStart: args.headAtStart }),
          deliveredSha: args.deliveredSha,
          files: files.items,
          filesTotal: files.total,
        },
        ['files'],
      ),
    });
  } catch (error) {
    getLogger().warn(
      { activityRecordId: args.activityRecordId, err: error },
      'audit.git_delivered.failed',
    );
  }
}

function subjectOf(args: {
  changeRequestId: string;
  activityRecordId: string;
  activityType: string;
  phaseId: string | null;
  panel?: unknown;
}) {
  const panel = auditPanelOf(args.panel);
  return {
    changeRequestId: args.changeRequestId,
    activityRecordId: args.activityRecordId,
    activityType: args.activityType,
    ...(args.phaseId !== null && { phaseId: args.phaseId }),
    ...(panel !== undefined && { panel }),
  };
}

// A record's `inputData.panel`, as a panel run records it; undefined for any other record.
function panelOf(inputData: unknown): unknown {
  if (inputData === null || typeof inputData !== 'object') return undefined;
  return (inputData as { panel?: unknown }).panel;
}

function stepKeyOf(inputData: unknown): string | undefined {
  if (inputData === null || typeof inputData !== 'object') return undefined;
  const key = (inputData as { stepKey?: unknown }).stepKey;
  return typeof key === 'string' ? key : undefined;
}
