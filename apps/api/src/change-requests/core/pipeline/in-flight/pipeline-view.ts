import { stopExplanationOfView } from '../../next-actions/stop-point.js';
/* eslint-disable security/detect-object-injection -- Indices pair the results of one ordered Promise.all with its input facts. */
// PipelineView over the CR workflow's own facts
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6a): one derivation
// of where each change request is and what it waits on, read by the
// Dashboard, the Work Items chips and the CR page alike.
//
// The facts come in one batch (`PipelineFactsReader`). Temporal is asked only
// what the database cannot say — whether a started, open CR's workflow can
// replay, and what activity it waits on — through the shared health memo, at
// most eight at once, and not at all while the system status says Temporal
// cannot be reached: rule 1 holds running work without it. A page that
// matters most in an outage must not wait on the outage.

import {
  type CompiledAreaIndex,
  type InFlightChangeRequest,
  isTerminalCrStatus,
  type UnreadableChangeRequest,
} from '@rogo/api-schemas';
import type { InteractiveTicketRow } from '../../../../agent-execution/core/domain/interactive-ticket.js';
import { getLogger } from '../../../../logger.js';
import type { SystemStatusReport } from '../../../../platform/core/domain/system-status.js';
import { withRunContext } from '../../../../run-context.js';
import type { LinkViewer } from '../../../../shared/core/domain/link-viewer.js';
import type { WorkflowHealth } from '../../../../shared/core/ports/WorkflowEngine.port.js';
import { skipsActivityAtDepth, stepDepthOf } from '../../domain/step-depth.js';
import { stopArrivalOf } from '../../domain/stop-arrival.js';
import { stopOf } from '../../domain/stop-point.js';
import { getCrStateReader, type ICrStateReader } from '../../ports/CrStateReader.port.js';
import type { ChangedAreas, PipelineState, PipelineView } from '../../ports/PipelineView.port.js';
import type { CrStateView } from '../../state/view.js';
import type { NeedsBase } from '../basis.js';
import { CrProjectionUnavailableError, loadCrStateView } from '../read-cr-state-view.js';
import { designedAreasOf, placeChanges } from './areas.js';
import {
  type CurrentStep,
  currentStep,
  enteredAt,
  type PlacedRecord,
  placedRecords,
  stationHistory,
  stationSteps,
} from './current-step.js';
import type { ChangeRequestFacts, PipelineFactsReader } from './facts.js';
import { plannedDatabaseTargetsOf } from './planned-database-targets.js';
import { projectedDesignOutputs } from './projected-designs.js';
import { decide } from './rules/index.js';
import type { RuleFacts, RuleOutcome, RuleThresholds } from './rules/rule.js';
import type { TypicalTimes } from './typical-times.js';
import { workFilesOf } from './work-files.js';

// The checks whose failure holds running work (rule 1): no worker polls the
// queue, or Temporal cannot be reached.
const TEMPORAL_REACHABLE = 'probe.temporal';
const HOLDING_CHECKS = ['temporal.worker_queue', TEMPORAL_REACHABLE];

// Temporal calls in flight at once, per read.
const HEALTH_CONCURRENCY = 8;

// The activity roster changes on a deploy, not between reads.
const NAMES_MEMO_MS = 60_000;

export interface PipelineViewDeps {
  dispatcherActs?: (changeRequestId: string) => Promise<boolean>;
  facts: PipelineFactsReader;
  stateReader?: ICrStateReader;
  loadStateView?: typeof loadCrStateView;
  // Temporal's view of a CR's workflow, memoised (`WorkflowHealthCache`).
  health: (changeRequestId: string) => Promise<WorkflowHealth>;
  // The system status, cached (`core/health/report.ts`).
  systemStatus: () => Promise<SystemStatusReport>;
  // A repository's code map as the functional area store holds it; null when
  // it has none or it could not be read.
  areaIndex: (repositoryId: string) => Promise<CompiledAreaIndex | null>;
  // Display names by activity type.
  activityNames: () => Promise<ReadonlyMap<string, string>>;
  // Every pending ticket, and the viewer's VS Code link on each of some
  // (`vscodeDeepLinksForTickets`).
  pendingTickets: () => Promise<InteractiveTicketRow[]>;
  vscodeLinks: (
    tickets: readonly InteractiveTicketRow[],
    viewer: LinkViewer,
  ) => Promise<Map<string, string | null>>;
  typical: Pick<TypicalTimes, 'get'>;
  now: () => Date;
  thresholds: RuleThresholds;
  // A started CR's base: the recorded one, else read once from its start
  // commit and stored (`LazyBase`, stage 4, 7b). Never rejects.
  baseOf: (cr: NeedsBase) => Promise<string | null>;
}

// One CR decided: its placed records, its step and its state.
interface Decided {
  cr: ChangeRequestFacts;
  placed: PlacedRecord[];
  step: CurrentStep;
  outcome: RuleOutcome;
  names: ReadonlyMap<string, string>;
  view: CrStateView;
}

export class CorePipelineView implements PipelineView {
  private names: { at: number; value: ReadonlyMap<string, string> } | null = null;

  constructor(private readonly deps: PipelineViewDeps) {}

  async history(input: {
    repositoryIds: string[];
    cursor?: string;
  }): Promise<import('@rogo/api-schemas').InFlightHistoryPage> {
    const page = await this.deps.facts.history({ ...input, limit: 50 });
    const items = await Promise.all(
      page.facts.map(async (cr) => {
        let projection = cr.projection;
        if (projection === undefined) {
          const projections = await (this.deps.stateReader ?? getCrStateReader()).readMany([cr.id]);
          projection = projections[0];
        }
        if (projection === undefined) throw new CrProjectionUnavailableError(cr.id);
        const view = await (this.deps.loadStateView ?? loadCrStateView)(projection, cr.definition);
        const lifecycle = view.state.lifecycle;
        if (lifecycle.kind !== 'terminal')
          throw new Error(`History selected non-terminal CR ${cr.id}`);
        const done = doneOf(cr, new Date(lifecycle.at), view);
        const completedOutcome = done?.merged
          ? ('merged' as const)
          : ('completed_unmerged' as const);
        return {
          type: 'change_request' as const,
          id: cr.id,
          number: cr.number,
          displayNumber: `CR-${String(cr.number)}`,
          repositoryId: cr.repositoryId,
          title: cr.title,
          status: cr.status,
          workItemId: null,
          state: cr.status === 'completed' ? ('done' as const) : null,
          outcome: lifecycle.outcome === 'completed' ? completedOutcome : lifecycle.outcome,
          terminalAt: lifecycle.at,
          prUrl: view.state.delivery.pr?.url ?? cr.prUrl,
          mergeSha: done?.mergeSha ?? null,
          mergedAt: done?.mergedAt ?? null,
        };
      }),
    );
    return { items, nextCursor: page.nextCursor };
  }
  async inFlight(input: {
    repositoryIds: string[];
    doneSince: Date;
    unmerged?: { seen: readonly string[] };
  }): Promise<InFlightChangeRequest[]> {
    if (input.repositoryIds.length === 0) return [];
    const facts = await this.deps.facts.open(input);
    const [decided, indexes, bases] = await Promise.all([
      this.decideAll(facts),
      this.indexesOf(facts.map((cr) => cr.repositoryId)),
      this.basesOf(facts),
    ]);
    const switchReads = new Map<string, Promise<boolean | null>>();
    await Promise.all(
      decided
        .filter((entry) => entry.cr.stop?.stopAfter != null)
        .map(async (entry) => {
          if (!switchReads.has(entry.cr.repositoryId)) {
            const read =
              this.deps.dispatcherActs === undefined
                ? Promise.resolve(null)
                : this.deps.dispatcherActs(entry.cr.id).catch((error: unknown) => {
                    getLogger().warn(
                      { err: error, repositoryId: entry.cr.repositoryId },
                      'stop_point.dispatcher_state_unread',
                    );
                    return null;
                  });
            switchReads.set(entry.cr.repositoryId, read);
          }
          await switchReads.get(entry.cr.repositoryId);
        }),
    );
    const switches = new Map(
      await Promise.all([...switchReads].map(async ([id, read]) => [id, await read] as const)),
    );
    const now = this.deps.now();
    const typical = new Map(Object.entries(this.deps.typical.get()));
    return decided.map((d) =>
      toView(d, {
        index: indexes.get(d.cr.repositoryId) ?? null,
        baseSha: bases.get(d.cr.id) ?? null,
        typical,
        now,
        dispatcherActs: switches.get(d.cr.repositoryId) ?? null,
      }),
    );
  }

  unreadable(repositoryIds: string[]): Promise<UnreadableChangeRequest[]> {
    return repositoryIds.length === 0
      ? Promise.resolve([])
      : this.deps.facts.unreadable(repositoryIds);
  }

  async states(
    changeRequestIds: string[],
    options?: { versioned: true },
  ): Promise<Map<string, PipelineState>> {
    const out = new Map<string, PipelineState>();
    if (changeRequestIds.length === 0) return out;
    const facts = await this.deps.facts.byIds(changeRequestIds);
    for (const { cr, outcome, view } of await this.decideAll(facts)) {
      out.set(
        cr.id,
        cr.status === 'failed' || cr.status === 'cancelled'
          ? { state: null, attention: null, since: null }
          : {
              state: outcome.state,
              attention: outcome.attention,
              since: outcome.since.toISOString(),
              ...(options?.versioned === true && {
                positionVersion: {
                  generation: view.projection.generation,
                  seq: view.projection.seq,
                },
              }),
            },
      );
    }
    return out;
  }

  async changedAreas(changeRequestIds: string[]): Promise<Map<string, ChangedAreas>> {
    const out = new Map<string, ChangedAreas>();
    if (changeRequestIds.length === 0) return out;
    const facts = await this.deps.facts.byIds(changeRequestIds, 'design');
    const indexes = await this.indexesOf(facts.map((cr) => cr.repositoryId));
    for (const cr of facts) {
      out.set(cr.id, {
        repositoryId: cr.repositoryId,
        areas: areasOf(cr, indexes.get(cr.repositoryId) ?? null),
      });
    }
    return out;
  }

  async editorLinks(ticketIds: string[], viewer: LinkViewer): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>(ticketIds.map((id) => [id, null]));
    if (ticketIds.length === 0) return out;
    const asked = new Set(ticketIds);
    const pending = await this.deps.pendingTickets();
    const tickets = pending.filter((t) => asked.has(t.id));
    const links = await this.deps.vscodeLinks(tickets, viewer);
    for (const [id, href] of links) out.set(id, href);
    return out;
  }

  typicalTimes(): Record<string, number> {
    return this.deps.typical.get();
  }

  // ── the derivation ─────────────────────────────────────────────────────────

  private async decideAll(facts: ChangeRequestFacts[]): Promise<Decided[]> {
    if (facts.length === 0) return [];
    const missing = facts.filter((cr) => cr.projection === undefined).map((cr) => cr.id);
    const [status, names, projected] = await Promise.all([
      this.statusOrNone(),
      this.activityNames(),
      missing.length === 0
        ? Promise.resolve([])
        : (this.deps.stateReader ?? getCrStateReader()).readMany(missing),
    ]);
    const byId = new Map(
      [
        ...facts.flatMap((cr) => (cr.projection === undefined ? [] : [cr.projection])),
        ...projected,
      ].map((projection) => [projection.state.crId, projection]),
    );
    const views = await Promise.all(
      facts.map(async (cr) => {
        const projection = byId.get(cr.id);
        if (projection === undefined) throw new CrProjectionUnavailableError(cr.id);
        return (this.deps.loadStateView ?? loadCrStateView)(projection, cr.definition);
      }),
    );
    facts = facts.map((cr, index) => withProjectedFacts(cr, views[index]));
    const failing = new Set(status.checks.filter((c) => !c.passed).map((c) => c.id));
    const holdingCheck = HOLDING_CHECKS.find((id) => failing.has(id)) ?? null;
    const health = failing.has(TEMPORAL_REACHABLE)
      ? new Map<string, WorkflowHealth>()
      : await this.healthOf(facts.filter((cr) => asksTemporal(cr)));
    const now = this.deps.now();
    return facts.map((cr, index) => {
      const view = views[index];
      if (view === undefined) throw new Error('missing projected view');
      const placed = placedRecords(cr);
      const step = currentStep(cr, names, placed, view);
      const ruleFacts: RuleFacts = {
        cr: {
          ...cr,
          records: cr.records.filter((record) => view.currentRecordIds.includes(record.id)),
        },
        now,
        step,
        park: view.park,
        health: health.get(cr.id) ?? null,
        holdingCheck,
        names,
        thresholds: this.deps.thresholds,
      };
      return { cr, placed, step, outcome: decide(ruleFacts), names, view };
    });
  }

  // ── the reads around the facts ─────────────────────────────────────────────

  // The system status never fails a read: without it, nothing is held.
  private async statusOrNone(): Promise<SystemStatusReport> {
    try {
      return await this.deps.systemStatus();
    } catch (error) {
      getLogger().warn({ err: error }, 'pipeline_view.system_status_unread');
      return { status: 'operational', version: '', uptimeSeconds: 0, checks: [] };
    }
  }

  // At most eight at once. A probe that fails says nothing: the CR is decided
  // from the database alone, as when Temporal is not asked.
  private async healthOf(facts: ChangeRequestFacts[]): Promise<Map<string, WorkflowHealth>> {
    const out = new Map<string, WorkflowHealth>();
    const queue = facts.map((cr) => cr.id);
    const worker = async (): Promise<void> => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        try {
          out.set(id, await this.deps.health(id));
        } catch (error) {
          // Unreachable for this one: no health.
          withRunContext({ changeRequestId: id }, () => {
            getLogger().debug({ err: error }, 'pipeline_view.health_unread');
          });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(HEALTH_CONCURRENCY, queue.length) }, worker));
    return out;
  }

  private async indexesOf(repositoryIds: string[]): Promise<Map<string, CompiledAreaIndex | null>> {
    const unique = [...new Set(repositoryIds)];
    return new Map(
      await Promise.all(
        unique.map(
          async (id) =>
            [
              id,
              await this.deps.areaIndex(id).catch((error: unknown) => {
                getLogger().warn(
                  { err: error, repositoryId: id },
                  'pipeline_view.area_index_unread',
                );
                return null;
              }),
            ] as const,
        ),
      ),
    );
  }

  // Each CR's base. Only a CR started before 7b with no base recorded costs
  // anything, and only on its first read.
  private async basesOf(facts: ChangeRequestFacts[]): Promise<Map<string, string | null>> {
    return new Map(
      await Promise.all(facts.map(async (cr) => [cr.id, await this.deps.baseOf(cr)] as const)),
    );
  }

  private async activityNames(): Promise<ReadonlyMap<string, string>> {
    const now = Date.now();
    if (this.names !== null && now - this.names.at < NAMES_MEMO_MS) return this.names.value;
    // A roster that cannot be read leaves the last one, or the types' own names.
    const value = await this.deps.activityNames().catch((error: unknown) => {
      getLogger().warn({ err: error }, 'pipeline_view.activity_names_unread');
      return this.names?.value ?? new Map<string, string>();
    });
    this.names = { at: now, value };
    return value;
  }
}

// The Dashboard's row: the decision, and what the flight card shows.
function toView(
  { cr, placed, step, outcome, names, view }: Decided,
  {
    index,
    baseSha,
    typical,
    now,
    dispatcherActs,
  }: {
    index: CompiledAreaIndex | null;
    baseSha: string | null;
    typical: ReadonlyMap<string, number>;
    now: Date;
    dispatcherActs: boolean | null;
  },
): InFlightChangeRequest {
  const running = step.records.map((p) => p.record).filter((r) => r.status === 'in_progress');
  const databaseTargets = plannedDatabaseTargetsOf(designOf(cr));
  return {
    projection: {
      generation: view.projection.generation,
      seq: view.projection.seq,
      updatedAt: view.projection.updatedAt,
    },
    id: cr.id,
    number: cr.number,
    displayNumber: `CR-${String(cr.number)}`,
    repositoryId: cr.repositoryId,
    title: cr.title,
    status: cr.status,
    // A draft its start has claimed: started work for the overlap hold (Phase 5, 1.13).
    ...(cr.status === 'draft' && cr.startedBy !== null && { claimed: true as const }),
    // Frozen before the design split: its design is one step (10, step 2).
    ...(preDesignSplit(cr) && { preDesignSplit: true as const }),
    // Its triage's depth skips the detailed design (design-levels-adoption 9.4): the same.
    ...(detailedDesignSkipped(cr) && { detailedDesignSkipped: true as const }),
    // Its stop point (10): the Dispatcher's one view of it.
    ...stopOfFacts(cr, view, dispatcherActs),
    ...(cr.overlapSources !== undefined && {
      overlapSources:
        cr.overlapSources == null
          ? null
          : {
              ...cr.overlapSources,
              documents: [...cr.overlapSources.documents],
              accepted: [...cr.overlapSources.accepted],
            },
    }),
    ...(cr.overlapIdentity !== undefined && { overlapIdentity: cr.overlapIdentity }),
    ...(databaseTargets.length === 0 ? {} : { plannedDatabaseTargets: databaseTargets }),
    ...(view.steppedIn !== null && { stepped: true as const }),
    ...(cr.mergeOrders === undefined ? {} : { mergeOrders: cr.mergeOrders }),
    station: step.station,
    step: step.step,
    stationSteps: stationSteps(cr, step, names),
    state: outcome.state,
    attention: outcome.attention,
    since: outcome.since.toISOString(),
    enteredAt: enteredAt(cr, placed).toISOString(),
    lastProgressAt: latest(step.records.map((r) => r.record.lastProgressAt))?.toISOString() ?? null,
    slow: outcome.state === 'moving' ? slowOf(running, typical, now) : null,
    history: stationHistory(cr, placed, now),
    holder: isTerminalCrStatus(cr.status) ? null : holderOf(cr, running, names),
    costUsd: cr.costUsd,
    prUrl: view.state.delivery.pr?.url ?? cr.prUrl,
    ...(cr.status === 'completed'
      ? {
          outcome: doneOf(cr, outcome.since, view)?.merged
            ? ('merged' as const)
            : ('completed_unmerged' as const),
        }
      : {}),
    done: cr.status === 'completed' ? doneOf(cr, outcome.since, view) : null,
    areas: areasOf(cr, index),
    // What it was written against (stage 4, 7b).
    basis: {
      briefSha: cr.briefSha,
      baseSha,
      createdAt: cr.createdAt.toISOString(),
      startedAt: cr.startedAt?.toISOString() ?? null,
    },
  };
}

// Declared and changed (`placeChanges`), and once a detailed design exists, where it lands
// (`designedAreasOf`, _plans/mvp-rework/10-cr-orchestration.md, "Designed areas") and the files its
// work touches (`workFilesOf`, _plans/dispatcher-keeps-work-moving.md, 6.2).
function areasOf(
  cr: ChangeRequestFacts,
  index: CompiledAreaIndex | null,
): InFlightChangeRequest['areas'] {
  const placed = placeChanges(index, cr.declaredAreas, cr.changedFiles);
  if (cr.projection === undefined) throw new CrProjectionUnavailableError(cr.id);
  const design = designOf(cr);
  if (design.detailed === null) return placed;
  const files = workFilesOf(design, cr.changeEvidence);
  return {
    ...placed,
    designed: designedAreasOf(index, design),
    ...(files !== undefined && { files }),
  };
}

function designOf(cr: ChangeRequestFacts) {
  if (cr.projection === undefined) throw new CrProjectionUnavailableError(cr.id);
  return (
    cr.design ??
    projectedDesignOutputs({
      state: cr.projection.state,
      definition: cr.definition,
      recordsById: new Map(
        cr.records.map((record) => [record.id, { ...record, changeRequestId: cr.id }]),
      ),
      evidenceById: new Map(),
    })
  );
}

// The stop its start was given, when it reached it and its release; nothing without one. It is
// at its stop only while its run waits there (`stopArrivalOf`, the release's own reading): a
// stored arrival its run has since left — a redo through the stop — is not a waiting one
// (prod nexus CR-9: released while its Detailed Design redo ran, refused, then held an hour).
function stopOfFacts(
  cr: ChangeRequestFacts,
  view: CrStateView,
  dispatcherActs: boolean | null,
): { stop?: InFlightChangeRequest['stop'] } {
  const after = stopOf(cr.stop?.stopAfter);
  if (after === null) return {};
  return {
    stop: {
      after,
      source: cr.stop?.source ?? { kind: 'unknown' },
      ...(cr.stop === undefined
        ? {}
        : { explanation: stopExplanationOfView(view, cr.stop, dispatcherActs) }),
      ...(cr.stop?.predecessorsOverridden === true && { predecessorsOverridden: true as const }),
      stoppedAt:
        stopArrivalOf(view.state) === null ? null : (cr.stop?.stoppedAt?.toISOString() ?? null),
      releasedAt: cr.stop?.releasedAt?.toISOString() ?? null,
    },
  };
}

// A definition frozen before the design split (07) has no `detailed_design` row. A draft has
// none frozen yet: it will run today's, which has.
function preDesignSplit(cr: ChangeRequestFacts): boolean {
  if (cr.definition === null) return false;
  return !cr.definition.cr.steps.some(
    (step) => step.kind === 'activity' && step.activityType === 'detailed_design',
  );
}

// Its frozen definition skips the detailed design at the depth its triage recorded (9.1): read off
// the latest successful triage's output, so it holds from the triage on — before the workflow
// reaches the step it skips — and a redone triage that changed its depth changes it.
function detailedDesignSkipped(cr: ChangeRequestFacts): boolean {
  if (cr.definition === null) return false;
  const triage = cr.records.findLast(
    (record) => record.activityType === 'design_triage' && record.status === 'success',
  );
  return skipsActivityAtDepth(
    cr.definition.cr.steps,
    'detailed_design',
    stepDepthOf(triage?.outputData),
  );
}

// Temporal is asked about a CR whose workflow runs: started, not closed.
function asksTemporal(cr: ChangeRequestFacts): boolean {
  return cr.status !== 'draft' && !isTerminalCrStatus(cr.status);
}

function latest(dates: (Date | null)[]): Date | null {
  return dates.reduce<Date | null>((a, b) => (b !== null && (a === null || b > a) ? b : a), null);
}

// A running step over its typical time. Without enough history, nothing.
function slowOf(
  running: ChangeRequestFacts['records'],
  typical: ReadonlyMap<string, number>,
  now: Date,
): InFlightChangeRequest['slow'] {
  for (const record of running) {
    const typicalMs = typical.get(record.activityType);
    const startedAt = record.startedAt ?? record.createdAt;
    if (typicalMs !== undefined && now.getTime() - startedAt.getTime() > typicalMs) {
      return { typicalMs };
    }
  }
  return null;
}

// Who has it: the person a ticket waits on, else what runs its step.
function holderOf(
  cr: ChangeRequestFacts,
  running: ChangeRequestFacts['records'],
  names: ReadonlyMap<string, string>,
): InFlightChangeRequest['holder'] {
  const waiting = cr.tickets.at(0);
  if (waiting !== undefined) {
    return { kind: 'person', label: waiting.assigneeUserId ?? 'Unassigned' };
  }
  const record = running.at(-1);
  if (record === undefined) return null;
  const name = names.get(record.activityType) ?? record.activityType;
  return record.mode === 'system'
    ? { kind: 'system', label: name }
    : { kind: 'agent', label: record.agentName ?? name };
}

// A host observation keeps the actual merge time even when completion was earlier.
function doneOf(
  cr: ChangeRequestFacts,
  since: Date,
  view: CrStateView,
): InFlightChangeRequest['done'] {
  const ref = view.state.delivery.mergeRecordRef;
  const closer = cr.records.find((record) => record.id === ref?.id)?.outputData;
  const sha = closer?.['mergeSha'];
  const terminalAt =
    view.state.lifecycle.kind === 'terminal' ? view.state.lifecycle.at : since.toISOString();
  const closerAt =
    ref === null
      ? null
      : (cr.records.find((record) => record.id === ref.id)?.completedAt?.toISOString() ??
        terminalAt);
  return {
    merged: ref !== null || cr.hostMerge !== undefined,
    prUrl: view.state.delivery.pr?.url ?? null,
    mergeSha: cr.hostMerge?.sha ?? (typeof sha === 'string' ? sha : null),
    mergedAt: cr.hostMerge?.at ?? closerAt,
    at: terminalAt,
  };
}

function withProjectedFacts(
  cr: ChangeRequestFacts,
  view: CrStateView | undefined,
): ChangeRequestFacts {
  if (view === undefined) throw new CrProjectionUnavailableError(cr.id);
  const { state, projection } = view;
  const ticketIds = new Set(view.currentTicketIds);
  return {
    ...cr,
    projection,
    status: view.status,
    prUrl: state.delivery.pr?.url ?? null,
    phases: state.phases.map((phase) => ({
      id: phase.id,
      number: phase.number,
      status: phase.status,
    })),
    completedAt: state.lifecycle.kind === 'terminal' ? new Date(state.lifecycle.at) : null,
    pausedAt: state.control.pausedSince === null ? null : new Date(state.control.pausedSince),
    tickets: cr.tickets.filter((ticket) => ticketIds.has(ticket.id)),
    stepIn: cr.stepIn?.id === view.steppedIn?.stepInId ? (cr.stepIn ?? null) : null,
    // The stop is the facts' own (the CR store's, one-cr-store 7.6), never rebuilt from the run's
    // state, which names its stop only once the run arrives there.
  };
}
