import { readStopPointExplanation } from '../../../../change-requests/core/next-actions/read-stop-point.js';
import { planSkipsOf } from '../../../../change-requests/core/pipeline/owed-steps/owed-steps.js';
// In-memory CrSnapshotService that walks the same store as the rest of the
// fakes. Mirrors PrismaCrSnapshotService's assembly logic so default-suite
// tests verify the shape integration tests would see against Postgres.

import type { PlanFile, StopPointExplanation, StopPointSource } from '@rogo/api-schemas';
import { isTerminalCrStatus, planFileSchema } from '@rogo/api-schemas';
import { parse as parseYaml } from 'yaml';
import { harnessDisplayName } from '../../../../agent-execution/core/domain/execution-profile.js';
import { getEffectiveAgentResolver } from '../../../../agent-execution/core/ports/EffectiveAgentResolver.port.js';
import { getInteractiveTicketService } from '../../../../agent-execution/core/ports/InteractiveTicketService.port.js';
import { activityTypeDefinition } from '../../../../change-requests/core/activities/activity-types.js';
import { commentsOfAttempt } from '../../../../change-requests/core/cr-store-facts/step-comments.js';
import { recordReviewAsks } from '../../../../change-requests/core/decide/gate-ledger/review-asks.js';
import {
  crPlanFileRel,
  getDeliverableSpec,
} from '../../../../change-requests/core/deliverables/index.js';
import type {
  CrRun,
  PlacedRecord,
  RunStep,
  StepRound,
} from '../../../../change-requests/core/domain/run-history.js';
import {
  type ActivitySessionStats,
  type CrSnapshot,
  type CrStop,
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
  type RunTreeRecord,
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
} from '../../../../change-requests/core/domain/snapshot.js';
import { gateCheckpointsOf } from '../../../../change-requests/core/domain/snapshot-checkpoints.js';
import {
  costSessionOf,
  footerStatsOf,
  recordCostsOf,
} from '../../../../change-requests/core/domain/snapshot-cost.js';
import { reviewTurnField } from '../../../../change-requests/core/domain/snapshot-review-turn.js';
import type {
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../../../change-requests/core/domain/workflow.js';
import { workflowIdFor } from '../../../../change-requests/core/domain/workflow-id.js';
import { gateBudgets } from '../../../../change-requests/core/pipeline/gate-budget.js';
import { readCrStateView } from '../../../../change-requests/core/pipeline/read-cr-state-view.js';
import { withRetiredValidatorsRun } from '../../../../change-requests/core/pipeline/retired-validators-run.js';
import { getBaseConflicts } from '../../../../change-requests/core/ports/BaseConflicts.port.js';
import type { ICrSnapshotService } from '../../../../change-requests/core/ports/CrSnapshotService.port.js';
import { getPipelineView } from '../../../../change-requests/core/ports/PipelineView.port.js';
import {
  getPreviewLeaseStore,
  type IPreviewLeaseStore,
} from '../../../../change-requests/core/ports/PreviewLeaseStore.port.js';
import { getProducedDocumentRepository } from '../../../../change-requests/core/ports/ProducedDocumentRepository.port.js';
import {
  getRunHistory,
  type IRunHistory,
} from '../../../../change-requests/core/ports/RunHistory.port.js';
import { getWorkflowDefinitionService } from '../../../../change-requests/core/ports/WorkflowDefinitionService.port.js';
import {
  projectedPlan,
  projectedStop,
} from '../../../../change-requests/core/state/presentation.js';
import { protocolContractLookup } from '../../../../change-requests/core/structured-contract/protocol-lookup.js';
import { PREVIEW_MAX_CONCURRENT } from '../../../../platform/core/domain/settings/review-and-ship.js';
import { getSettings } from '../../../../platform/core/ports/Settings.port.js';
import type { LinkViewer } from '../../domain/link-viewer.js';
import { problemOf } from '../../domain/problem.js';
import { getEventLogRepository } from '../EventLogRepository.port.js';
import { getWorkflowEngine } from '../WorkflowEngine.port.js';
import type { ActivityRecordRow, InMemoryStore } from './store.js';

// Mirrors PrismaCrSnapshotService's `planFor` exactly (worktree-gated read,
// produced-document fallback, never throws) so the two services can never
// disagree about what a viewer sees.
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
  } catch {
    return null;
  }
}

// Mirrors PrismaCrSnapshotService's `previewWaitFor`. A spec that never wires
// a preview lease store has no CR waiting for one: the read is skipped rather
// than failing every snapshot of a CR at `final_review`.
function previewLeaseStoreIfWired(): IPreviewLeaseStore | null {
  try {
    return getPreviewLeaseStore();
  } catch {
    return null;
  }
}

async function previewWaitFor(
  cr: { id: string; status: string },
  parked: boolean,
): Promise<PreviewWait | null> {
  if (!parked || !mayWaitForPreview(cr.status)) return null;
  const leases = previewLeaseStoreIfWired();
  if (leases === null) return null;
  const lease = await leases.find(cr.id);
  if (lease?.state !== 'waiting') return null;
  const [holders, max] = await Promise.all([
    leases.holders(),
    getSettings().get(PREVIEW_MAX_CONCURRENT),
  ]);
  return previewWaitOf({ status: cr.status, lease, holders, max });
}

function runHistoryIfWired(): IRunHistory | null {
  try {
    return getRunHistory();
  } catch {
    return null;
  }
}

// Mirrors PrismaCrSnapshotService's `readRunTree` over the run history port: the change
// request's runs, steps and rounds walked through it, each record's cost from every session the
// store holds for it (the store keeps no model requests). A spec that never wires a run history
// reads every record as unplaced.
async function runTreeFor(
  store: InMemoryStore,
  crId: string,
  records: readonly ActivityRecordRow[],
): Promise<RunTree> {
  const history = runHistoryIfWired();
  const runs: CrRun[] = history === null ? [] : await history.runs(crId);
  const steps: RunStep[] = [];
  const rounds: StepRound[] = [];
  const placed = new Map<string, PlacedRecord>();
  const walk = async (h: IRunHistory, level: readonly RunStep[]): Promise<void> => {
    for (const step of level) {
      steps.push(step);
      for (const round of await h.roundsOf(step.id)) {
        rounds.push(round);
        for (const record of await h.recordsOfRound(round.id)) placed.set(record.id, record);
        await walk(h, await h.childStepsOf(round.id));
      }
    }
  };
  if (history !== null) {
    for (const run of runs) await walk(history, await history.stepsOf(run.id));
  }
  const treeRecords: RunTreeRecord[] = records.map((r) => {
    const placement = placed.get(r.id);
    return {
      id: r.id,
      activityType: r.activityType,
      runId: placement?.runId ?? r.runId ?? null,
      roundId: placement?.roundId ?? null,
      seat: placement?.seat ?? null,
      status: r.status,
      attemptNumber: r.attemptNumber,
      createdAt: r.createdAt,
    };
  });
  const sessions = [...store.agentSessions.values()].filter((s) =>
    records.some((r) => r.id === s.activityRecordId),
  );
  const current = history === null ? null : await history.currentRun(crId);
  return runTreeOf({
    currentRunId: current?.id ?? null,
    runs,
    steps,
    rounds,
    records: treeRecords,
    costs: recordCostsOf(
      records,
      sessions.map((s) => ({ ...costSessionOf(s), activityRecordId: s.activityRecordId })),
      [],
    ),
  });
}

export class FakeCrSnapshotService implements ICrSnapshotService {
  constructor(private readonly store: InMemoryStore) {}

  // Attach the record's comments (the CR store's `doc.comments`) + latest session stats
  // (agent_sessions), mirroring PrismaCrSnapshotService.
  private enrich(record: ActivityRecordRow): SnapshotActivityRecord {
    const comments = commentsOfAttempt(
      this.store.crDocuments.get(record.changeRequestId)?.view.comments,
      record.id,
    ).map((c) => snapshotCommentOf(c));
    const sessions = [...this.store.agentSessions.values()]
      .filter((s) => s.activityRecordId === record.id)
      .toSorted((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
    const latestSession = stepSession(sessions);
    const statsOf = (one: (typeof sessions)[number]): ActivitySessionStats => ({
      model: one.model,
      tokensInput: one.tokensInput,
      tokensOutput: one.tokensOutput,
      apiCostUsd: one.apiCostUsd,
      // As the Prisma service gives them (the store keeps no model requests).
      ...footerStatsOf(costSessionOf(one), [], isOpenRecordStatus(record.status)),
      followUpChecks: followUpChecksFromMetadata(one.metadata),
      ...subscriptionOf(one.metadata),
    });
    const session = latestSession === undefined ? null : statsOf(latestSession);
    const transcript = transcriptFromMetadata(latestSession?.metadata);
    // The in-memory store doesn't track agent_turns; the captured-trace rollup
    // is exercised against the Prisma adapter (e2e). Null keeps parity here.
    // The column as the record holds it, read the way the Prisma adapter reads it.
    const { reviewThreads, ...row } = record;
    return {
      ...row,
      ...reviewThreadsField(reviewThreads),
      reviewAsks: recordReviewAsks(record.activityType, record.outputData ?? null),
      submitRejections: submitRejectionsFromColumn(record.submitRejections),
      lastRejection: record.lastRejection ?? null,
      submitAttempts: record.submitAttempts ?? null,
      comments,
      session,
      ...reviewTurnField(
        {
          status: record.status,
          inputData: record.inputData ?? null,
          outputData: record.outputData ?? null,
        },
        (id) => {
          const one = sessions.find((s) => s.id === id);
          return one === undefined
            ? null
            : {
                ...statsOf(one),
                agentId: one.agentId,
                harness: one.harness ?? null,
                effort: sessionEffortOf(one.metadata),
                status: one.status,
                durationMs:
                  one.endedAt === null ? null : one.endedAt.getTime() - one.startedAt.getTime(),
              };
        },
      ),
      transcript,
      traceSummary: null,
    };
  }

  // The fake has no DevUnixAccount wiring, so `viewer` is accepted and
  // ignored — every ticket gets a null vscodeDeepLink, matching a box with no
  // ROGO_SSH_HOST. Tests that need a real link exercise the builder directly.
  async getSnapshot(crId: string, _viewer: LinkViewer): Promise<CrSnapshot | null> {
    const storedCr = this.store.changeRequests.get(crId);
    if (!storedCr) return null;
    const view = await readCrStateView(crId);
    if (view === null) return null;
    const cr = { ...storedCr, status: view.status, prUrl: view.state.delivery.pr?.url ?? null };
    const mergeOrders = this.store.crDocuments.get(crId)?.view.mergeOrders;
    const baseVerification = this.store.crDocuments.get(crId)?.view.baseVerification;

    const repo = this.store.repositories.get(cr.repositoryId);
    if (!repo) return null;
    const project = this.store.projects.get(repo.projectId);
    if (!project) return null;
    const product = this.store.products.get(project.productId);
    if (!product) return null;
    const customer = this.store.customers.get(product.customerId);
    if (!customer) return null;

    const scope = {
      changeRequestId: cr.id,
      repositoryId: repo.id,
      customerId: customer.id,
      clientId: customer.clientId,
    };

    // Phase 6 — a started CR shows its frozen definitions; a draft the code's.
    const recorded = this.store.crDefinitions.get(crId);
    const defs = getWorkflowDefinitionService();
    const frozenCr = recorded?.cr ?? (await defs.resolveDefault('cr'));
    const frozenPhase = recorded?.phase ?? (await defs.resolveDefault('phase'));

    const phaseRows = [...this.store.implementationPhases.values()]
      .filter((p) => p.changeRequestId === crId && !this.store.supersededPhases.has(p.id))
      .toSorted((a, b) => a.phaseNumber - b.phaseNumber);

    const crRecords = [...this.store.activityRecords.values()]
      .filter((r) => r.changeRequestId === crId)
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const allRecords = crRecords.map((r) => this.enrich(r));

    const crActivityRecords = allRecords.filter((r) => r.phaseId === null);
    const crDef = withRetiredValidatorsRun(frozenCr, crActivityRecords);
    const phaseDef = withRetiredValidatorsRun(
      frozenPhase,
      allRecords.filter((r) => r.phaseId !== null),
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
      activityRecords: allRecords.filter((record) => record.phaseId === phase.id),
    }));
    const shown = new Set([
      ...crActivityRecords.map((r) => r.id),
      ...phases.flatMap((p) => p.activityRecords.map((r) => r.id)),
    ]);
    const tree = await runTreeFor(this.store, crId, crRecords);

    const resolvedAgents = await resolveAgentsForDefinitions(this.store, scope, crDef, phaseDef);
    const openRows = await getInteractiveTicketService().listPendingForCr(crId);
    // Fakes don't derive the claude.ai link — null keeps the shape honest.
    const openTickets = openRows
      .filter((ticket) => view.currentTicketIds.includes(ticket.id))
      .map((t) => ({
        ...t,
        deliverableKind: getDeliverableSpec(t.activityType).kind,
        activityRole: activityTypeDefinition(t.activityType)?.role ?? null,
        deepLink: null,
        vscodeDeepLink: null,
      }));
    const activities = [...this.store.activities.values()].map((a) => ({
      activityType: a.activityType,
      displayName: a.displayName,
    }));

    // Phase 10 — same rule as the Prisma service: health only for a CR that
    // is supposed to be moving (FakeWorkflowEngine honours store.stuckWorkflows);
    // gate exhaustions folded from the fake event log by the shared reader.
    const health =
      cr.status === 'draft' || isTerminalCrStatus(cr.status)
        ? null
        : await getWorkflowEngine()
            .health(workflowIdFor(cr.id))
            .catch(() => null);
    const gateExhaustions = gateExhaustionsFromEvents(
      cr.id,
      await getEventLogRepository().findByCrAndType(cr.id, 'cr.gate.max_cycles', 100_000),
    );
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
    const problem = problemOf({
      view,
      records: allRecords,
      baseConflict: view.state.park === null ? null : await getBaseConflicts().current(cr.id),
    });
    const gateOverrides = gateOverridesFromEvents(
      cr.id,
      await getEventLogRepository().findByCrAndType(cr.id, 'cr.gate.overridden', 100_000),
    );
    const plan = await planFor(cr);
    const states = await getPipelineView().states([cr.id]);
    const inFlight = states.get(cr.id) ?? { state: null, attention: null, since: null };
    const previewWait = await previewWaitFor(cr, view.state.park?.kind === 'preview_wait');

    const stopPoint = projectedStop(view, cr.stopAfter);
    const stopExplanation =
      stopPoint === null ? undefined : await readStopPointExplanation(crId, view);
    return {
      projection: view.projection,
      changeRequest: cr,
      workflowDefinition: crDef,
      phaseWorkflowDefinition: phaseDef,
      seededThroughStepIndex: null,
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
      stop: stopWithExplanation(
        stopPoint,
        this.store.crDocuments.get(cr.id)?.view.control?.stop.source,
        stopExplanation,
      ),
      ...(mergeOrders === undefined ? {} : { mergeOrders }),
      ...(baseVerification === undefined ? {} : { baseVerification }),
      gateBudgets: gateBudgets(view.state),
      runs: tree.runs,
      currentRunId: tree.currentRunId,
      unplaced: tree.unplaced,
      earlierRecords: allRecords.filter((r) => !shown.has(r.id)),
      // Mirrors the Prisma service: the gates' checkpoints over the definitions shown.
      gateCheckpoints: gateCheckpointsOf({
        records: allRecords,
        definition: { cr: crDef, phase: phaseDef },
        lookup: protocolContractLookup,
      }),
    };
  }
}

async function resolveAgentsForDefinitions(
  store: InMemoryStore,
  scope: { changeRequestId: string; repositoryId: string; customerId: string; clientId: string },
  crDef: WorkflowDefinitionRow,
  phaseDef: WorkflowDefinitionRow,
): Promise<ResolvedAgentForActivity[]> {
  const types = new Set<string>();
  for (const step of [...crDef.steps, ...phaseDef.steps]) collectActivityTypes(step, types);

  const resolver = getEffectiveAgentResolver();
  const out: ResolvedAgentForActivity[] = [];
  for (const activityType of [...types].toSorted((a, b) => a.localeCompare(b))) {
    const resolved = await resolver.resolve({
      activityType,
      repositoryId: scope.repositoryId,
      changeRequestId: scope.changeRequestId,
    });
    if (resolved === null) {
      out.push({
        activityType,
        agentId: null,
        agentName: null,
        scopeLevel: 'global',
        panelMemberIds: [],
      });
      continue;
    }
    const agentId = resolved.assignment.agentId;
    const agent = agentId === null ? undefined : store.agents.get(agentId);
    out.push({
      activityType,
      agentId,
      agentName: agent?.name ?? null,
      scopeLevel: resolved.resolvedFrom,
      panelMemberIds: [...resolved.assignment.panelMemberIds],
    });
  }
  return out;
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

// The Execution line's run record, under the harnesses' own names (D11).
function subscriptionOf(metadata: unknown): { subscription?: SessionSubscriptionLine } {
  const line = subscriptionLineFromMetadata(metadata, harnessDisplayName);
  return line === undefined ? {} : { subscription: line };
}

function stopWithExplanation(
  stop: CrStop | null,
  source: StopPointSource | undefined,
  explanation: StopPointExplanation | undefined,
): CrStop | null {
  if (stop === null) return null;
  return {
    ...stop,
    source: source ?? { kind: 'unknown' },
    ...(explanation === undefined ? {} : { explanation }),
  };
}
