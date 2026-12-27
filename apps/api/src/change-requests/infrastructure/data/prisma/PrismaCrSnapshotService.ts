import { DISPATCH_ACTS } from '../../../../platform/core/domain/settings/dispatcher.js';
import { stopFactsOf } from '../../../core/domain/stop-point.js';
import { stopExplanationOfView } from '../../../core/next-actions/stop-point.js';
import { planSkipsOf } from '../../../core/pipeline/owed-steps/owed-steps.js';
// Composes the CR detail read model in one round-trip. Walks
// `change_requests → repository → project → product → customer` for scope,
// fans out the workflow definitions + phases + activity records, and
// resolves the effective agent per activity_type referenced by either
// definition. Single source of truth for the UI's first paint.

import type { PrismaClient } from '@prisma/client';
import type { CrView, PlanFile } from '@rogo/api-schemas';
import { isTerminalCrStatus, planFileSchema } from '@rogo/api-schemas';
import { parse as parseYaml } from 'yaml';
import { resolveAssignmentForChangeRequest } from '../../../../agent-execution/core/assignments/resolve-for-change-request.js';
import { computeAgentName } from '../../../../agent-execution/core/domain/agent-name.js';
import { harnessDisplayName } from '../../../../agent-execution/core/domain/execution-profile.js';
import { getInteractiveTicketService } from '../../../../agent-execution/core/ports/InteractiveTicketService.port.js';
import {
  AGENT_ENTRY_SELECT,
  nameAttributes,
} from '../../../../agent-execution/infrastructure/data/prisma/agent-entry-label.js';
import { getLogger } from '../../../../logger.js';
import { PREVIEW_MAX_CONCURRENT } from '../../../../platform/core/domain/settings/review-and-ship.js';
import { getSettings } from '../../../../platform/core/ports/Settings.port.js';
import type { LinkViewer } from '../../../../shared/core/domain/link-viewer.js';
import { problemOf } from '../../../../shared/core/domain/problem.js';
import { getEventLogRepository } from '../../../../shared/core/ports/EventLogRepository.port.js';
import type { WorkflowHealth } from '../../../../shared/core/ports/WorkflowEngine.port.js';
import { mapChangeRequest } from '../../../../shared/infrastructure/data/prisma/mappers.js';
import { activityTypeDefinition } from '../../../core/activities/activity-types.js';
import { commentsOfAttempt } from '../../../core/cr-store-facts/step-comments.js';
import { recordReviewAsks } from '../../../core/decide/gate-ledger/review-asks.js';
import { crPlanFileRel, getDeliverableSpec } from '../../../core/deliverables/index.js';
import type { DefinitionSnapshot } from '../../../core/domain/definition-snapshot.js';
import type { SeatKind } from '../../../core/domain/run-history.js';
import {
  type ActivitySessionStats,
  type ActivityTraceSummary,
  type CrSnapshot,
  followUpChecksFromMetadata,
  gateExhaustionsFromEvents,
  gateOverridesFromEvents,
  isOpenRecordStatus,
  mayWaitForPreview,
  type PhaseSnapshot,
  type PreviewWait,
  previewWaitOf,
  type ResolvedAgentForActivity,
  type RunTree,
  reviewThreadsField,
  runTreeOf,
  type SessionSubscriptionLine,
  type SnapshotActivityRecord,
  sessionEffortOf,
  snapshotCommentOf,
  stepSession,
  submitRejectionsFromColumn,
  subscriptionLineFromMetadata,
  transcriptFromMetadata,
} from '../../../core/domain/snapshot.js';
import { gateCheckpointsOf } from '../../../core/domain/snapshot-checkpoints.js';
import {
  type CostRequest,
  costSessionOf,
  footerStatsOf,
  recordCostsOf,
  requestsBySession,
} from '../../../core/domain/snapshot-cost.js';
import { reviewTurnField } from '../../../core/domain/snapshot-review-turn.js';
import type {
  ScopeContext,
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../../core/domain/workflow.js';
import { deepLinksForTicket } from '../../../core/human-loop/ticket-deep-link.js';
import { currentRunPhasesOf } from '../../../core/pipeline/cr-store-phases.js';
import { gateBudgets } from '../../../core/pipeline/gate-budget.js';
import { readCrStateView } from '../../../core/pipeline/read-cr-state-view.js';
import { withRetiredValidatorsRun } from '../../../core/pipeline/retired-validators-run.js';
import type { WorkflowHealthCache } from '../../../core/pipeline/workflow-health-cache.js';
import { getActivityCatalog } from '../../../core/ports/ActivityCatalog.port.js';
import { getBaseConflicts } from '../../../core/ports/BaseConflicts.port.js';
import type { ICrSnapshotService } from '../../../core/ports/CrSnapshotService.port.js';
import type { ICrStore } from '../../../core/ports/CrStore.port.js';
import { getPipelineView, type PipelineState } from '../../../core/ports/PipelineView.port.js';
import { getPreviewLeaseStore } from '../../../core/ports/PreviewLeaseStore.port.js';
import { getProducedDocumentRepository } from '../../../core/ports/ProducedDocumentRepository.port.js';
import { getWorkflowDefinitionService } from '../../../core/ports/WorkflowDefinitionService.port.js';
import { crRunOf, runStepOf, stepRoundOf } from '../../../core/run-history/cr-store-runs.js';
import { rehydrateSlice } from '../../../core/seeds/boundaries.js';
import { projectedPlan, projectedStop } from '../../../core/state/presentation.js';
import { protocolContractLookup } from '../../../core/structured-contract/protocol-lookup.js';
import { attemptsWithSessionsIn } from './PrismaCrStoreAttempts.js';

// `CrSnapshot.plan` — the CR store's latest `plan.yaml` revision (one-cr-store
// 9.2: the store is the source, the worktree's file its export; invariant 1:
// no markdown, no cache, `planFileSchema` is the only reader). Never fails the
// snapshot: an absent or malformed plan, or a store that cannot be read, all
// resolve to `null` with a warn.
async function planFor(cr: {
  id: string;
  repositoryId: string;
  crNumber: number;
  slug: string;
}): Promise<PlanFile | null> {
  try {
    const doc = await getProducedDocumentRepository().latest(
      cr.id,
      crPlanFileRel(cr.crNumber, cr.slug),
    );
    if (doc === null) return null;
    const result = planFileSchema.safeParse(parseYaml(doc.content));
    if (!result.success) return null;
    return result.data;
  } catch (error) {
    getLogger().warn({ changeRequestId: cr.id, err: error }, 'cr_snapshot.plan.read_failed');
    return null;
  }
}

// Gate exhaustions are one event type; a CR has at most a handful. Capped
// generously anyway.
const MAX_EVENTS = 100_000;

// Phase 10 — a draft has no workflow and a terminal CR's has closed; health
// is only a question for a CR that is supposed to be moving. The probe is
// memoised in the cache PipelineView shares (`WorkflowHealthCache`).
async function healthFor(
  cache: WorkflowHealthCache,
  cr: { id: string; status: string },
): Promise<WorkflowHealth | null> {
  if (cr.status === 'draft' || isTerminalCrStatus(cr.status)) return null;
  return cache.health(cr.id).catch((error: unknown) => {
    getLogger().warn({ changeRequestId: cr.id, err: error }, 'cr_snapshot.workflow_health_unread');
    return null;
  });
}

// PipelineView's state of the CR, as the Dashboard shows it.
async function inFlightOf(crId: string): Promise<PipelineState> {
  const states = await getPipelineView().states([crId]);
  return states.get(crId) ?? { state: null, attention: null, since: null };
}

// `CrSnapshot.previewWait` (_plans/rogo-preview-cap-and-build.md, 4.2): this
// CR's lease row, the live holders and the live limit — read only for a CR at
// `preview_deploy`, so every other snapshot costs nothing more.
async function previewWaitFor(
  cr: { id: string; status: string },
  parked: boolean,
): Promise<PreviewWait | null> {
  if (!parked || !mayWaitForPreview(cr.status)) return null;
  const leases = getPreviewLeaseStore();
  const lease = await leases.find(cr.id);
  if (lease?.state !== 'waiting') return null;
  const [holders, max] = await Promise.all([
    leases.holders(),
    getSettings().get(PREVIEW_MAX_CONCURRENT),
  ]);
  return previewWaitOf({ status: cr.status, lease, holders, max });
}

export class PrismaCrSnapshotService implements ICrSnapshotService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly healthCache: WorkflowHealthCache,
    // The CR store, where the run history, the phases (6.1, 6.2) and each attempt's comments (6.3)
    // are read.
    private readonly store: () => Pick<ICrStore, 'read'>,
  ) {}

  async getSnapshot(crId: string, viewer: LinkViewer): Promise<CrSnapshot | null> {
    const storedCr = await this.prisma.changeRequest.findUnique({
      where: { id: crId },
      include: {
        repository: {
          include: {
            project: {
              include: { product: { include: { customer: { include: { client: true } } } } },
            },
          },
        },
      },
    });
    if (!storedCr) return null;
    const view = await readCrStateView(crId);
    if (view === null) return null;
    const cr = { ...storedCr, status: view.status, prUrl: view.state.delivery.pr?.url ?? null };

    const { project } = cr.repository;
    const { product } = project;
    const { customer } = product;
    const scope: ScopeContext = {
      changeRequestId: cr.id,
      repositoryId: cr.repositoryId,
      repositoryName: cr.repository.name,
      projectId: project.id,
      projectName: project.name,
      productId: product.id,
      productName: product.name,
      customerId: customer.id,
      customerName: customer.name,
      clientId: customer.clientId,
      clientName: customer.client.name,
    };

    // Phase 6 — a started CR shows the definitions it froze at /start; a
    // draft shows what it WILL run (the code). A started CR without a
    // snapshot is a data error, said loudly rather than papered over.
    const frozen = await definitionsFor(cr);
    const { seededThroughStepIndex } = frozen;
    const [recordRows, turnRows, requestRows, stored] = await Promise.all([
      // The attempts, with their sessions, through the CR store's adapter (one-cr-store 10.1).
      attemptsWithSessionsIn(this.prisma, crId),
      // G5 — captured-trace rollup per activity (one query, folded in JS).
      this.prisma.agentTurn.findMany({
        where: { changeRequestId: crId },
        select: { activityRecordId: true, tokensInput: true, tokensOutput: true, flags: true },
      }),
      // The run tree's one request read, read here so the footer's session provenance is priced
      // from the same requests (CR-17); no read is added.
      readRequestRows(this.prisma, crId),
      // The run history, the phases and the comments are the CR store's (one-cr-store 6.1–6.3).
      this.store().read(crId),
    ]);
    const requestsOfSession = requestsBySession(requestRows);
    const crView = stored?.view ?? {};
    const phaseRows = currentRunPhasesOf(crView);

    const traceByActivity = foldTraceSummaries(turnRows);

    const records: SnapshotActivityRecord[] = recordRows.map((r) => {
      // The latest session carries the model/tokens/cost the panel footer shows.
      // A failed-over attempt's row is filed after it, so not simply the last.
      const latestSession = stepSession(r.agentSessions);
      const statsOf = (session: (typeof r.agentSessions)[number]): ActivitySessionStats => ({
        model: session.model,
        tokensInput: session.tokensInput,
        tokensOutput: session.tokensOutput,
        // NULL stays NULL. `Number(null)` is 0, which would report
        // an unpriced run as a free one.
        apiCostUsd: session.apiCostUsd === null ? null : Number(session.apiCostUsd),
        ...footerStatsOf(
          costSessionOfRow(session),
          requestsOfSession.get(session.id) ?? [],
          isOpenRecordStatus(r.status),
        ),
        followUpChecks: followUpChecksFromMetadata(session.metadata),
        ...subscriptionOf(session.metadata),
      });
      return {
        id: r.id,
        changeRequestId: r.changeRequestId,
        phaseId: r.phaseId,
        activityType: r.activityType,
        agentId: r.agentId,
        status: r.status,
        attemptNumber: r.attemptNumber,
        maxAttempts: r.maxAttempts,
        inputData: (r.inputData ?? null) as Record<string, unknown> | null,
        outputData: (r.outputData ?? null) as Record<string, unknown> | null,
        errorMessage: r.errorMessage,
        deliveryError: r.deliveryError,
        correlationId: r.correlationId,
        // The run it is placed in: a reader of the flat lists scopes them to the current run
        // (`run-history-scope.ts`, with `currentRunId`) — the fake spreads it the same way.
        runId: r.runId,
        deliveredSha: r.deliveredSha,
        submitRejections: submitRejectionsFromColumn(r.submitRejections),
        lastRejection: r.lastRejection,
        submitAttempts: r.submitAttempts,
        ...reviewThreadsField(r.reviewThreads),
        reviewAsks: recordReviewAsks(
          r.activityType,
          (r.outputData ?? null) as Record<string, unknown> | null,
        ),
        startedAt: r.startedAt,
        completedAt: r.completedAt,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        comments: commentsOfAttempt(stored?.view.comments, r.id).map((c) => snapshotCommentOf(c)),
        session: latestSession === undefined ? null : statsOf(latestSession),
        ...reviewTurnField(
          {
            status: r.status,
            inputData: (r.inputData ?? null) as Record<string, unknown> | null,
            outputData: (r.outputData ?? null) as Record<string, unknown> | null,
          },
          (id) => {
            const row = r.agentSessions.find((s) => s.id === id);
            return row === undefined
              ? null
              : {
                  ...statsOf(row),
                  agentId: row.agentId,
                  harness: row.harness,
                  effort: sessionEffortOf(row.metadata),
                  status: row.status,
                  durationMs:
                    row.endedAt === null ? null : row.endedAt.getTime() - row.startedAt.getTime(),
                };
          },
        ),
        transcript: transcriptFromMetadata(latestSession?.metadata),
        traceSummary: traceByActivity.get(r.id) ?? null,
      };
    });

    const crActivityRecords = records.filter((r) => r.phaseId === null);
    // A gate's retired validators come back wherever this CR's records name
    // them, so a lens round reads in its gate as it always did — whichever
    // definition the CR is read with (`retired-validators-run.ts`).
    const crDef = withRetiredValidatorsRun(frozen.cr, crActivityRecords);
    const phaseDef = withRetiredValidatorsRun(
      frozen.phase,
      records.filter((r) => r.phaseId !== null),
    );
    const phases: PhaseSnapshot[] = view.state.phases.map((phase) => ({
      phase: {
        id: phase.id,
        changeRequestId: crId,
        phaseNumber: phase.number,
        phaseName: phase.name,
        description: phase.description,
        status: phase.status,
        commitSha: phaseRows.find((row) => row.id === phase.id)?.commitSha ?? null,
      },
      activityRecords: records.filter((record) => record.phaseId === phase.id),
    }));
    const earlierRecords = earlierRecordsOf(records, crActivityRecords, phases);

    // Everything after the rows is independent — one round of waiting, not
    // five. A refetch per burst of change has to be cheap.
    const [
      resolvedAgents,
      catalog,
      openRows,
      health,
      gateEvents,
      overrideEvents,
      plan,
      inFlight,
      baseConflict,
      previewWait,
      tree,
    ] = await Promise.all([
      resolveAgents(this.prisma, scope, crDef, phaseDef),
      getActivityCatalog().list({ limit: 500 }),
      getInteractiveTicketService().listPendingForCr(crId),
      healthFor(this.healthCache, cr),
      // Only the one event type the snapshot shows — the CR's whole log
      // filtered in JS was the single most expensive read here.
      getEventLogRepository().findByCrAndType(cr.id, 'cr.gate.max_cycles', MAX_EVENTS),
      getEventLogRepository().findByCrAndType(cr.id, 'cr.gate.overridden', MAX_EVENTS),
      planFor(cr),
      inFlightOf(cr.id),
      // A merge conflict is only ever a park's (merge-conflict-with-main 3.1).
      cr.status === 'blocked' ? getBaseConflicts().current(cr.id) : null,
      previewWaitFor(cr, view.state.park?.kind === 'preview_wait'),
      readRunTree(this.prisma, { id: crId, view: crView }, recordRows, requestRows),
    ]);
    const activities = catalog.data.map((a) => ({
      activityType: a.activityType,
      displayName: a.displayName,
    }));
    // Interactive tickets on GitHub repos carry the claude.ai/code launch URL,
    // and — for a viewer with a unix account on the box — a VS Code Remote-SSH
    // link into their own worktree.
    // The tickets the current state names (`view.currentTicketIds`) among the pending ones of the
    // current run (`listPendingForCr`, activity-data-model 5.1): a stale ref to an earlier run's
    // ticket never shows.
    const openTickets = await Promise.all(
      openRows
        .filter((ticket) => view.currentTicketIds.includes(ticket.id))
        .map(async (t) => {
          const links = await deepLinksForTicket(t, viewer);
          return {
            ...t,
            deliverableKind: getDeliverableSpec(t.activityType).kind,
            activityRole: activityTypeDefinition(t.activityType)?.role ?? null,
            deepLink: links.web,
            vscodeDeepLink: links.vscodeRemote,
          };
        }),
    );
    const gateExhaustions = gateExhaustionsFromEvents(cr.id, gateEvents);
    const parkedGate =
      view.parkedGate === null
        ? null
        : {
            stepIndex: view.parkedGate.stepIndex,
            phaseId: view.parkedGate.phaseId,
            producer: view.parkedGate.producer,
            reason: view.parkedGate.reason,
            ...(view.parkedGate.closer === undefined ? {} : { closer: view.parkedGate.closer }),
          };
    // The problem's record keeps its cause chain for the evidence it names (2.11); the chain
    // stays off the snapshot's records.
    const errorDetailById = new Map(recordRows.map((r) => [r.id, r.errorDetail]));
    const problem = problemOf({
      view,
      records: records.map((r) => ({ ...r, errorDetail: errorDetailById.get(r.id) ?? null })),
      baseConflict,
    });
    const gateOverrides = gateOverridesFromEvents(cr.id, overrideEvents);

    const projectedStopPoint = projectedStop(view, cr.stopAfter);
    let dispatcherActs: boolean | null = null;
    if (projectedStopPoint !== null) {
      try {
        dispatcherActs = await getSettings().get(DISPATCH_ACTS, {
          level: 'customer',
          id: customer.id,
        });
      } catch (error) {
        getLogger().warn(
          { err: error, changeRequestId: cr.id },
          'stop_point.dispatcher_state_unread',
        );
      }
    }
    const stopFacts = stopFactsOf(crView.control?.stop, cr);
    const stopPoint =
      projectedStopPoint === null
        ? null
        : {
            ...projectedStopPoint,
            source: stopFacts.source ?? { kind: 'unknown' as const },
            explanation: stopExplanationOfView(view, stopFacts, dispatcherActs),
          };
    return {
      projection: view.projection,
      changeRequest: mapChangeRequest(cr),
      project: { id: project.id, name: project.name },
      workflowDefinition: crDef,
      phaseWorkflowDefinition: phaseDef,
      seededThroughStepIndex,
      phases,
      crActivityRecords,
      resolvedAgents,
      openTickets,
      activities,
      health,
      gateExhaustions,
      parkedGate,
      problem,
      gateOverrides,
      plan: projectedPlan(plan, view.state),
      planSkips: await planSkipsOf(cr.id, plan),
      inFlight,
      previewWait,
      stop: stopPoint,
      ...(crView.mergeOrders === undefined ? {} : { mergeOrders: crView.mergeOrders }),
      ...(crView.baseVerification === undefined
        ? {}
        : { baseVerification: crView.baseVerification }),
      gateBudgets: gateBudgets(view.state),
      runs: tree.runs,
      currentRunId: tree.currentRunId,
      unplaced: tree.unplaced,
      earlierRecords,
      // Read over the definitions the page shows, retired validators included, so a lens round
      // sits in its gate here as it does on the rail.
      gateCheckpoints: gateCheckpointsOf({
        records,
        definition: { cr: crDef, phase: phaseDef },
        lookup: protocolContractLookup,
      }),
    };
  }
}

// The records neither `crActivityRecords` nor a live phase carries (a superseded phase's, an
// earlier run's): the tree names them by id, so their entries ride beside it.
function earlierRecordsOf(
  records: readonly SnapshotActivityRecord[],
  crActivityRecords: readonly SnapshotActivityRecord[],
  phases: readonly PhaseSnapshot[],
): SnapshotActivityRecord[] {
  const shown = new Set([
    ...crActivityRecords.map((r) => r.id),
    ...phases.flatMap((p) => p.activityRecords.map((r) => r.id)),
  ]);
  return records.filter((r) => !shown.has(r.id));
}

// What the run tree reads of a record row (`activity_records` with its sessions).
interface TreeRecordRow {
  id: string;
  activityType: string;
  runId: string | null;
  roundId: string | null;
  seatKind: string | null;
  seatKey: string | null;
  status: string;
  attemptNumber: number;
  createdAt: Date;
  agentSessions: readonly TreeSessionRow[];
}

// What a record's session rows carry that its cost is read from (the include returns whole rows).
interface TreeSessionRow {
  id: string;
  apiCostUsd: { toNumber(): number } | number | null;
  authMode: string | null;
  metadata: unknown;
  provider: string | null;
  model: string | null;
  answeredModel: string | null;
  tokensInput: number;
  tokensOutput: number;
  tokensCachedInput: number | null;
}

// The change request's model requests as the cost rules read them: each by its record and its
// own session (CR-17), never assigned to another.
type RequestRow = CostRequest & { activityRecordId: string | null };

async function readRequestRows(prisma: PrismaClient, crId: string): Promise<RequestRow[]> {
  const rows = await prisma.modelRequest.findMany({
    where: { changeRequestId: crId },
    select: {
      activityRecordId: true,
      agentSessionId: true,
      costUsd: true,
      costSource: true,
      tokensCachedInput: true,
    },
  });
  return rows.map((r) => ({
    activityRecordId: r.activityRecordId,
    agentSessionId: r.agentSessionId,
    costUsd: usdOf(r.costUsd),
    costSource: r.costSource,
    tokensCachedInput: r.tokensCachedInput,
  }));
}

function costSessionOfRow(row: TreeSessionRow) {
  return costSessionOf({ ...row, apiCostUsd: usdOf(row.apiCostUsd) });
}

// The change request's run history as the snapshot serves it (_plans/activity-data-model.md,
// 5.4): its runs, their steps and rounds (its CR store document's, one-cr-store 6.1), and each record's
// cost from every session it filed — `records` already carry them — and every request (one more
// read, unless the caller already made it). `records` are every record of the change request.
export async function readRunTree(
  prisma: PrismaClient,
  cr: { id: string; view: CrView },
  records: readonly TreeRecordRow[],
  requests?: readonly RequestRow[],
): Promise<RunTree> {
  const requestRows = requests ?? (await readRequestRows(prisma, cr.id));
  const runs = cr.view.runs ?? [];
  const costs = recordCostsOf(
    records,
    records.flatMap((r) =>
      r.agentSessions.map((s) => ({ ...costSessionOfRow(s), activityRecordId: r.id })),
    ),
    requestRows,
  );
  return runTreeOf({
    currentRunId: cr.view.currentRunId ?? null,
    runs: runs.map((run) => crRunOf(cr.id, run)),
    steps: runs.flatMap((run) => run.steps.map((step) => runStepOf(run, step))),
    rounds: runs.flatMap((run) =>
      run.steps.flatMap((step) => step.rounds.map((round) => stepRoundOf(run, step, round))),
    ),
    records: records.map((r) => ({
      id: r.id,
      activityType: r.activityType,
      runId: r.runId,
      roundId: r.roundId,
      seat:
        r.seatKind === null || r.seatKey === null
          ? null
          : { kind: r.seatKind as SeatKind, key: r.seatKey },
      status: r.status,
      attemptNumber: r.attemptNumber,
      createdAt: r.createdAt,
    })),
    costs,
  });
}

// NULL stays NULL — `Number(null)` is 0, which would report an unpriced run as a free one.
function usdOf(value: { toNumber(): number } | number | null): number | null {
  if (value === null) return null;
  return typeof value === 'number' ? value : value.toNumber();
}

// Folds the captured agent_turns for a CR into a per-activity rollup. `flags`
// is a jsonb array — non-empty means the turn raised a G5 audit flag. A CR's
// turns always name their activity (a CHECK ties the two columns together);
// the column is nullable only for a feature's runs, which have no CR.
function foldTraceSummaries(
  rows: {
    activityRecordId: string | null;
    tokensInput: number;
    tokensOutput: number;
    flags: unknown;
  }[],
): Map<string, ActivityTraceSummary> {
  const byActivity = new Map<string, ActivityTraceSummary>();
  for (const row of rows) {
    if (row.activityRecordId === null) continue;
    const summary = byActivity.get(row.activityRecordId) ?? {
      turns: 0,
      flaggedTurns: 0,
      tokensInput: 0,
      tokensOutput: 0,
    };
    summary.turns += 1;
    summary.tokensInput += row.tokensInput;
    summary.tokensOutput += row.tokensOutput;
    if (Array.isArray(row.flags) && row.flags.length > 0) summary.flaggedTurns += 1;
    byActivity.set(row.activityRecordId, summary);
  }
  return byActivity;
}

async function resolveAgents(
  prisma: PrismaClient,
  scope: ScopeContext,
  crDef: WorkflowDefinitionRow,
  phaseDef: WorkflowDefinitionRow,
): Promise<ResolvedAgentForActivity[]> {
  const types = new Set<string>();
  for (const step of [...crDef.steps, ...phaseDef.steps]) collectActivityTypes(step, types);

  // ~30 activity types: resolve them all at once, then ONE agent read for
  // every id they resolved to — not one resolve plus one read per type.
  const resolutions = await Promise.all(
    [...types]
      .toSorted((a, b) => a.localeCompare(b))
      .map(async (activityType) => ({
        activityType,
        resolved: await resolveAssignmentForChangeRequest({
          activityType,
          repositoryId: scope.repositoryId,
          changeRequestId: scope.changeRequestId,
        }),
      })),
  );
  const agentIds = [
    ...new Set(
      resolutions.flatMap(({ resolved }) =>
        resolved?.assignment.agentId === null || resolved === null
          ? []
          : [resolved.assignment.agentId],
      ),
    ),
  ];
  const agents =
    agentIds.length === 0
      ? []
      : await prisma.agent.findMany({
          where: { id: { in: agentIds } },
          select: {
            id: true,
            type: true,
            harness: true,
            model: true,
            mode: true,
            effort: true,
            fast: true,
            subscriptionFallbacks: true,
            modelEntry: AGENT_ENTRY_SELECT,
          },
        });
  // The model word of a name is the agent's model entry's label, read the way
  // the roster reads it, or the snapshot would print a different name.
  const nameById = new Map(
    agents.map((a) => [a.id, computeAgentName({ ...a, ...nameAttributes(a) })]),
  );

  return resolutions.map(({ activityType, resolved }) => {
    if (resolved === null) {
      return {
        activityType,
        agentId: null,
        agentName: null,
        scopeLevel: 'global' as const,
        panelMemberIds: [],
      };
    }
    const agentId = resolved.assignment.agentId;
    return {
      activityType,
      agentId,
      agentName: agentId === null ? null : (nameById.get(agentId) ?? null),
      scopeLevel: resolved.resolvedFrom,
      panelMemberIds: [...resolved.assignment.panelMemberIds],
    };
  });
}

function collectActivityTypes(step: WorkflowStepRow, into: Set<string>): void {
  switch (step.kind) {
    case 'activity': {
      into.add(step.activityType);
      break;
    }
    case 'gate_cycle': {
      into.add(step.config.producerActivityType);
      for (const v of step.config.validatorActivityTypes) into.add(v);
      break;
    }
    case 'child_workflow': {
      break;
    }
  }
}

async function definitionsFor(cr: {
  id: string;
  status: string;
  definitionSnapshot: unknown;
  metadata: unknown;
}): Promise<DefinitionSnapshot & { seededThroughStepIndex: number | null }> {
  const defs = getWorkflowDefinitionService();
  // A draft is exactly a CR whose workflow has not been started.
  if (cr.status === 'draft') {
    return {
      cr: await defs.resolveDefault('cr'),
      phase: await defs.resolveDefault('phase'),
      seededThroughStepIndex: null,
    };
  }
  if (cr.definitionSnapshot === null || cr.definitionSnapshot === undefined) {
    throw new Error(
      `change request ${cr.id} was started but recorded no definition snapshot — run scripts/backfill-definition-snapshot.ts`,
    );
  }
  const recorded = cr.definitionSnapshot as DefinitionSnapshot;
  // A CR started from a seed RUNS a slice and RECORDS that slice; the view
  // shows the whole pipeline (see `rehydrateSlice`). The seed says so on the
  // CR (`metadata.seed`): since stage 2's chunk 4c every CR's table starts
  // at 1, so a first row that is not 0 no longer marks a slice. Resolving the
  // default table costs a read, so only a seeded CR pays it.
  if (seedBoundaryOf(cr.metadata) === null) {
    return { ...recorded, seededThroughStepIndex: null };
  }
  const full = await defs.resolveDefault('cr');
  const { steps, seededThroughStepIndex } = rehydrateSlice(recorded.cr.steps, full.steps);
  return {
    cr: { ...recorded.cr, steps },
    phase: recorded.phase,
    seededThroughStepIndex,
  };
}

// The step a seeded CR was instantiated past (`SeedService`'s
// `metadata.seed.boundaryStepIndex`), or null for a CR no seed made.
function seedBoundaryOf(metadata: unknown): number | null {
  if (metadata === null || typeof metadata !== 'object') return null;
  const seed = (metadata as Record<string, unknown>)['seed'];
  if (seed === null || typeof seed !== 'object') return null;
  const boundary = (seed as Record<string, unknown>)['boundaryStepIndex'];
  return typeof boundary === 'number' ? boundary : null;
}

// The Execution line's run record, under the harnesses' own names (D11).
function subscriptionOf(metadata: unknown): { subscription?: SessionSubscriptionLine } {
  const line = subscriptionLineFromMetadata(metadata, harnessDisplayName);
  return line === undefined ? {} : { subscription: line };
}
