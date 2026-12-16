// What the Run Recorder reads from Rogo's own tables (_plans/cr-retro/run-analysis-service.md,
// phase 4): one adapter for the narrow source ports, so an assembler still depends on the one it
// reads. Rows leave as plain JSON — dates as ISO strings, decimals as strings, bigints as strings
// — exactly as a part keeps them.

import type { PrismaClient } from '@prisma/client';
import { areaListRowOf } from '../../../../../change-requests/core/cr-store-facts/area-list.js';
import { redosOf } from '../../../../../change-requests/core/cr-store-facts/redos.js';
import { reviewThreadsOf } from '../../../../../change-requests/core/cr-store-facts/review-threads.js';
import {
  commentsOfAttempt,
  stepCommentRowOf,
} from '../../../../../change-requests/core/cr-store-facts/step-comments.js';
import { stepInsOf } from '../../../../../change-requests/core/cr-store-facts/step-ins.js';
import { crDocsDirRel } from '../../../../../change-requests/core/deliverables/layout.js';
import { legacyReviewThreadsOf } from '../../../../../change-requests/core/domain/legacy-review-threads.js';
import { CrStorePhaseChanges } from '../../../../../change-requests/core/pipeline/cr-store-phases.js';
import type { ICrStore } from '../../../../../change-requests/core/ports/CrStore.port.js';
import { getCrStore } from '../../../../../change-requests/core/ports/CrStore.port.js';
import {
  attemptIdsOfCrIn,
  attemptKeysIn,
  attemptRunsIn,
  attemptsWithReviewThreadsIn,
  recordedAttemptIn,
} from '../../../../../change-requests/infrastructure/data/prisma/PrismaCrStoreAttempts.js';
import { runPhaseViewOf } from '../../../../../change-requests/infrastructure/data/prisma/PrismaCrStoreRuns.js';
import type { IEventLogRepository } from '../../../../../shared/core/ports/EventLogRepository.port.js';
import type {
  AttemptKey,
  AttemptMode,
  AttemptRows,
  CrRows,
  JsonRow,
  ReviewRows,
  RunEnd,
  SessionRows,
  WorkflowEventRows,
} from '../../../../core/run-record/domain/sources.js';
import type {
  AskedSource,
  AttemptSource,
  ChangeRequestSource,
  EventSource,
  FunctionalAreaListSource,
  IntakeSource,
  ReviewSource,
  StepInSource,
  WorkSource,
} from '../../../../core/run-record/ports/RunSources.port.js';

// The intake feature's owner name on its sessions and turns (`CR_INTAKE_FEATURE`).
const INTAKE_FEATURE = 'cr-intake';
const TERMINAL_EVENTS = new Set([
  'cr.workflow.completed',
  'cr.workflow.failed',
  'cr.workflow.cancelled',
]);
const ENDED = new Set(['completed', 'failed', 'cancelled']);

export function jsonRow(value: unknown): JsonRow {
  return JSON.parse(
    JSON.stringify(value, (_key, item: unknown) =>
      typeof item === 'bigint' ? item.toString() : item,
    ),
  ) as JsonRow;
}

function jsonRows(values: readonly unknown[]): JsonRow[] {
  return values.map((value) => jsonRow(value));
}

function stringsOf(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter((item): item is string => typeof item === 'string');
}

// How the attempt ran: its tickets say when a person or a hosted session did; an agent that is
// not a model (Null, system, a person) runs none.
function modeOf(agentType: string | null, ticketKinds: readonly string[]): AttemptMode {
  if (ticketKinds.includes('user_session')) return 'user_session';
  if (ticketKinds.includes('auto_session')) return 'auto_session';
  return agentType === 'model' ? 'headless' : 'no_model';
}

// How the CR's current generation's run ended (_plans/one-redo-always-available.md 1.8). The state
// record says it: its lifecycle is `terminal`, with the outcome and the moment. A redo reserves the
// next generation in it before its run starts, the row still showing the old run's end — that
// run is not ended. A CR with no state record, or whose row was ended after its state's last
// write (a path that ends the row alone), ended as the row says.
export function runEndOf(
  cr: { status: string; completedAt: Date | null; updatedAt: Date },
  state: { state: unknown; updatedAt: Date } | null,
): RunEnd | null {
  const row = ENDED.has(cr.status)
    ? { outcome: cr.status, at: cr.completedAt ?? cr.updatedAt }
    : null;
  if (state === null) return row;
  const lifecycle = lifecycleOf(state.state);
  if (lifecycle !== null)
    return { outcome: lifecycle.outcome, at: lifecycle.at ?? row?.at ?? null };
  if (row !== null && row.at.getTime() > state.updatedAt.getTime()) return row;
  return null;
}

function lifecycleOf(state: unknown): { outcome: string; at: Date | null } | null {
  if (typeof state !== 'object' || state === null) return null;
  const lifecycle: unknown = new Map(Object.entries(state)).get('lifecycle');
  if (typeof lifecycle !== 'object' || lifecycle === null) return null;
  const fields = new Map<string, unknown>(Object.entries(lifecycle));
  const outcome = fields.get('outcome');
  if (fields.get('kind') !== 'terminal' || typeof outcome !== 'string') return null;
  const at = fields.get('at');
  const parsed = typeof at === 'string' ? new Date(at) : null;
  return { outcome, at: parsed === null || Number.isNaN(parsed.getTime()) ? null : parsed };
}

// `rows` grouped by run (_plans/activity-data-model.md 5.1, "every run" readers): runs in number
// order, a row in no run (from before the run history, or outside runs) first; the order within
// each group kept (a stable sort).
function byRun<T extends { runId: string | null }>(
  rows: readonly T[],
  runNumbers: ReadonlyMap<string, number>,
): T[] {
  const numberOf = (row: T): number =>
    row.runId === null ? 0 : (runNumbers.get(row.runId) ?? Number.MAX_SAFE_INTEGER);
  return rows.toSorted((a, b) => numberOf(a) - numberOf(b));
}

// As `byRun`, for rows that carry their run's number — an attempt's own link (`activity_records.run`,
// one-cr-store 5.1), and what hangs off an attempt.
function byRunNumber<T extends { runNumber: number | null }>(rows: readonly T[]): T[] {
  return rows.toSorted((a, b) => (a.runNumber ?? 0) - (b.runNumber ?? 0));
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

// The run record's thread order inside a run: step, creation (ISO strings sort as times), thread id.
function compareThreads(
  a: { stepId: string; createdAt: string; threadId: string },
  b: { stepId: string; createdAt: string; threadId: string },
): number {
  return (
    compareText(a.stepId, b.stepId) ||
    compareText(a.createdAt, b.createdAt) ||
    compareText(a.threadId, b.threadId)
  );
}

export class PrismaRunSources
  implements
    AttemptSource,
    ChangeRequestSource,
    EventSource,
    IntakeSource,
    WorkSource,
    AskedSource,
    ReviewSource,
    StepInSource,
    FunctionalAreaListSource
{
  constructor(
    private readonly prisma: PrismaClient,
    private readonly eventLog: Pick<IEventLogRepository, 'allForCr'>,
    // The CR store: redos, step-ins, comments, legacy review threads and the functional area list
    // are read from its document (one-cr-store 6.3, 6.4), as their tables' rows were.
    private readonly store: () => Pick<ICrStore, 'read'>,
  ) {}

  // ── attempts ──

  async attempt(activityRecordId: string): Promise<AttemptRows | null> {
    const record = await recordedAttemptIn(this.prisma, activityRecordId);
    if (record === null) return null;
    const [sessions, modelRequests, turns, stored, tickets] = await Promise.all([
      this.prisma.agentSession.findMany({
        where: { activityRecordId },
        orderBy: { startedAt: 'asc' },
      }),
      this.prisma.modelRequest.findMany({
        where: { activityRecordId },
        // Session then index, as its turns: a request with no recorded start (CR-15)
        // keeps its place.
        orderBy: [{ agentSessionId: 'asc' }, { requestIndex: 'asc' }],
      }),
      this.prisma.agentTurn.findMany({
        where: { activityRecordId },
        orderBy: [{ agentSessionId: 'asc' }, { turnIndex: 'asc' }],
      }),
      this.store().read(record.changeRequestId),
      this.prisma.interactiveTicket.findMany({
        where: { activityRecordId },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    const events = await this.prisma.agentSessionEvent.findMany({
      where: { ticketId: { in: tickets.map((t) => t.id) } },
      orderBy: [{ sessionKey: 'asc' }, { seq: 'asc' }],
    });
    const { changeRequest, agent, ...row } = record;
    return {
      activityRecordId: record.id,
      attemptNumber: record.attemptNumber,
      changeRequestId: record.changeRequestId,
      activityType: record.activityType,
      status: record.status,
      mode: modeOf(
        agent?.type ?? null,
        tickets.map((t) => t.kind),
      ),
      captureReadyAt: record.captureReadyAt,
      headAtStart: record.headAtStart,
      deliveredSha: record.deliveredSha,
      deploySha: record.deploySha,
      correlationId: record.correlationId,
      startedAt: record.startedAt,
      repositoryId: changeRequest.repositoryId,
      crNumber: changeRequest.crNumber,
      crStartedAt: changeRequest.startedAt,
      targetBranch: changeRequest.targetBranch,
      record: jsonRow(row),
      sessions: sessions.map(
        (session): SessionRows => ({
          id: session.id,
          harness: session.harness,
          providerSessionId: session.providerSessionId,
          transcriptFiles: stringsOf(session.transcriptFiles),
          row: jsonRow(session),
        }),
      ),
      modelRequests: jsonRows(modelRequests),
      turns: jsonRows(turns),
      comments: jsonRows(
        commentsOfAttempt(stored?.view.comments, activityRecordId).map((comment) =>
          stepCommentRowOf(record.changeRequestId, comment),
        ),
      ),
      tickets: tickets.map((ticket) => ({
        row: jsonRow(ticket),
        events: jsonRows(events.filter((e) => e.ticketId === ticket.id)),
      })),
    };
  }

  // Every generation's (_plans/one-redo-always-available.md 1.8): the recorder holds those made
  // before the record's run ended. Grouped by run (_plans/activity-data-model.md 5.1): the CR's
  // runs in number order, a record outside every run (the intake, an unplaced one) first, each
  // run's in the order they started.
  async attemptsOf(changeRequestId: string): Promise<AttemptKey[]> {
    const rows = await attemptKeysIn(this.prisma, changeRequestId);
    return byRunNumber(rows).map((row) => ({
      activityRecordId: row.id,
      attemptNumber: row.attemptNumber,
      captureReady: row.captureReadyAt !== null,
      createdAt: row.createdAt,
      runId: row.runId,
    }));
  }

  // ── the change request ──

  async changeRequest(changeRequestId: string): Promise<CrRows | null> {
    const cr = await this.prisma.changeRequest.findUnique({
      where: { id: changeRequestId },
      include: {
        repository: {
          select: {
            id: true,
            name: true,
            project: {
              select: {
                id: true,
                name: true,
                product: {
                  select: {
                    id: true,
                    name: true,
                    customer: {
                      select: {
                        id: true,
                        name: true,
                        client: { select: { id: true, name: true } },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (cr === null) return null;
    // Its progress, from its CR store document (one-cr-store 8.6: what `cr_state` held).
    const found = await getCrStore().progressOf([changeRequestId]);
    const progress = found.get(changeRequestId)?.progress;
    const state =
      progress === undefined
        ? null
        : {
            generation: progress.state.generation,
            state: progress.state as unknown,
            updatedAt: new Date(progress.updatedAt),
          };
    const { repository, ...row } = cr;
    return {
      changeRequestId: cr.id,
      crNumber: cr.crNumber,
      repositoryId: cr.repositoryId,
      customerId: repository.project.product.customer.id,
      status: cr.status,
      startedAt: cr.startedAt,
      endedAt: ENDED.has(cr.status) ? (cr.completedAt ?? cr.updatedAt) : null,
      generation: state?.generation ?? 0,
      runEnd: runEndOf(cr, state),
      baseSha: cr.baseSha,
      prUrl: cr.prUrl,
      targetBranch: cr.targetBranch,
      requirementsPath: `${crDocsDirRel(cr.crNumber, cr.slug)}/requirements.md`,
      row: jsonRow(row),
      org: jsonRow(repository),
    };
  }

  // Every phase of every run, superseded included, grouped by run (a phase from before the run
  // history first), each run's by number then creation.
  // The phases are the CR store document's (one-cr-store 6.2), each written as the row
  // `implementation_phases` held, its changes as `phase_changes` held them (the diff read back
  // from its document).
  async phases(changeRequestId: string): Promise<JsonRow[]> {
    const view = await runPhaseViewOf(this.prisma, changeRequestId);
    const runs = new Map((view.runs ?? []).map((run) => [run.id, run.number]));
    const rows = (view.phases ?? [])
      .map(({ changes: _changes, ...phase }) => ({ ...phase, changeRequestId }))
      .toSorted((a, b) => a.phaseNumber - b.phaseNumber || compareText(a.createdAt, b.createdAt));
    const phases = byRun(rows, runs);
    const changes = new CrStorePhaseChanges(getCrStore);
    return await Promise.all(
      phases.map(async (phase) => {
        const stored = await changes.changesOf(phase.id);
        return jsonRow({
          ...phase,
          changes:
            stored === null
              ? null
              : { ...stored, files: [...stored.files], createdAt: stored.createdAt },
        });
      }),
    );
  }

  async redoRequests(changeRequestId: string): Promise<JsonRow[]> {
    const read = await this.store().read(changeRequestId);
    return jsonRows(redosOf(changeRequestId, read?.view.redos));
  }

  // ── events ──

  async events(changeRequestId: string): Promise<WorkflowEventRows> {
    const rows = await this.eventLog.allForCr(changeRequestId);
    return {
      rows: jsonRows(rows.map(({ occurredAt: _occurredAt, ...row }) => row)),
      hasTerminal: rows.some((row) => TERMINAL_EVENTS.has(row.eventType)),
    };
  }

  // ── intake ──

  async intakeOf(changeRequestId: string): Promise<JsonRow | null> {
    const link = await this.prisma.intakeChangeRequest.findFirst({ where: { changeRequestId } });
    if (link === null) return null;
    const intakeId = link.intakeId;
    const [intake, proposals, questions, decisions, comments, sessions, events] = await Promise.all(
      [
        this.prisma.intake.findUnique({ where: { id: intakeId } }),
        this.prisma.intakeProposal.findMany({ where: { intakeId }, orderBy: { version: 'asc' } }),
        this.prisma.intakeQuestion.findMany({ where: { intakeId } }),
        this.prisma.intakeDecision.findMany({ where: { intakeId } }),
        this.prisma.intakeComment.findMany({ where: { intakeId }, orderBy: { createdAt: 'asc' } }),
        this.prisma.agentSession.findMany({
          where: { ownerFeature: INTAKE_FEATURE, ownerId: intakeId },
          orderBy: { startedAt: 'asc' },
        }),
        this.prisma.agentSessionEvent.findMany({
          where: { sessionKey: `${INTAKE_FEATURE}:${intakeId}` },
          orderBy: { seq: 'asc' },
        }),
      ],
    );
    const turns = await this.prisma.agentTurn.findMany({
      where: { agentSessionId: { in: sessions.map((s) => s.id) } },
      orderBy: [{ agentSessionId: 'asc' }, { turnIndex: 'asc' }],
    });
    return jsonRow({
      intake,
      link,
      proposals,
      questions,
      decisions,
      comments,
      sessions,
      turns,
      events,
    });
  }

  // ── work ──

  async workOf(changeRequestId: string): Promise<JsonRow> {
    const [links, order, judgements, actions, notifications] = await Promise.all([
      this.prisma.workItemChangeRequest.findMany({ where: { changeRequestId } }),
      this.prisma.changeRequestOrder.findMany({
        where: { OR: [{ changeRequestId }, { afterId: changeRequestId }] },
      }),
      this.prisma.dispatchJudgement.findMany({ where: { changeRequestId } }),
      this.prisma.dispatchAction.findMany({ where: { changeRequestId } }),
      this.prisma.notification.findMany({ where: { changeRequestId } }),
    ]);
    const plans = await this.prisma.epicPlan.findMany({
      where: {
        OR: links.flatMap((link) =>
          link.planVersion === null
            ? []
            : [{ workItemId: link.workItemId, version: link.planVersion }],
        ),
      },
    });
    return jsonRow({ links, order, plans, judgements, actions, notifications });
  }

  // ── asked ──

  // The questions this CR's pipeline steps asked about runs, and their answers (phase 8): read
  // here, through a run source, so recording never imports analysis.
  async askedDuring(changeRequestId: string): Promise<JsonRow[]> {
    const steps = await attemptIdsOfCrIn(this.prisma, changeRequestId);
    if (steps.length === 0) return [];
    return jsonRows(
      await this.prisma.runAnalysis.findMany({
        where: { askerKind: 'step', askedByActivityId: { in: steps } },
        orderBy: { createdAt: 'asc' },
      }),
    );
  }

  // ── reviews ──

  // The CR's review threads and its review follow-ups: the work item proposals keyed
  // `review/<crId>/…` (`followUpKey`), read by the key so recording never imports the
  // change-requests domain (design-review-convergence 8.9). The threads are read from the reviewer
  // records that opened them (`activity_records.review_threads`, _plans/activity-data-model.md 5.2),
  // each with the record and run it is on, grouped by run, then by step, creation and thread id.
  async reviewsOf(changeRequestId: string): Promise<ReviewRows> {
    const [onRecords, followUps] = await Promise.all([
      this.threadsOnRecords(changeRequestId),
      this.prisma.workItemProposal.findMany({
        where: { changeRequestId, key: { startsWith: `review/${changeRequestId}/` } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    ]);
    const threads =
      onRecords.length > 0 ? onRecords : await this.threadsInLegacyTable(changeRequestId);
    return { threads, followUps: jsonRows(followUps) };
  }

  private async threadsOnRecords(changeRequestId: string): Promise<JsonRow[]> {
    const records = await attemptsWithReviewThreadsIn(this.prisma, changeRequestId);
    const threads = records.flatMap((record) =>
      legacyReviewThreadsOf(record.reviewThreads).map((thread) => ({
        ...thread,
        activityRecordId: record.id,
        runId: record.runId,
        runNumber: record.runNumber,
      })),
    );
    return jsonRows(
      byRunNumber(threads.toSorted(compareThreads)).map(({ runNumber: _run, ...thread }) => thread),
    );
  }

  // TRANSITION (_plans/activity-data-model.md 7.2 removes this function and its one call): a CR
  // whose threads the backfill (4.2) has not moved onto their records keeps them as the
  // `review_threads` rows were — in the CR store's `doc.reviewThreads` since one-cr-store 6.3 — so
  // nothing disappears before the script has run on its database. Read only when no record of the
  // CR holds a thread; such a thread is on no record and in no run.
  private async threadsInLegacyTable(changeRequestId: string): Promise<JsonRow[]> {
    const read = await this.store().read(changeRequestId);
    return jsonRows(
      reviewThreadsOf(changeRequestId, read?.view.reviewThreads).map((thread) => ({
        ...thread,
        activityRecordId: null,
        runId: null,
      })),
    );
  }

  // ── step-ins ──

  // The CR's step-ins (04-join-any-session), oldest first: a person stepping into a running step,
  // or a copy of one asked.
  // The CR's functional area list (15-functional-domain-gates), every revision oldest first.
  async functionalAreaListOf(changeRequestId: string): Promise<JsonRow[]> {
    const read = await this.store().read(changeRequestId);
    return jsonRows(
      (read?.view.areaListRevisions ?? [])
        .toSorted((a, b) => a.revision - b.revision)
        .map((revision) => areaListRowOf(changeRequestId, revision)),
    );
  }

  // Grouped by the run of the record stepped into, each with that `runId`.
  async stepInsOf(changeRequestId: string): Promise<JsonRow[]> {
    const read = await this.store().read(changeRequestId);
    const rows = stepInsOf(changeRequestId, read?.view.stepIns).toSorted(
      (a, b) => a.requestedAt.getTime() - b.requestedAt.getTime() || compareText(a.id, b.id),
    );
    if (rows.length === 0) return [];
    const attempts = await attemptRunsIn(
      this.prisma,
      rows.map((row) => row.activityRecordId),
    );
    const byId = new Map(attempts.map((attempt) => [attempt.id, attempt]));
    return jsonRows(
      byRunNumber(
        rows.map((stepIn) => ({
          ...stepIn,
          runId: byId.get(stepIn.activityRecordId)?.runId ?? null,
          runNumber: byId.get(stepIn.activityRecordId)?.runNumber ?? null,
        })),
      ).map(({ runNumber: _run, ...stepIn }) => stepIn),
    );
  }
}
