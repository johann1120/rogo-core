// Historical activity and file evidence updates are immediate. Current progress
// stays on the authoritative checkpoint until a monotonic server refetch arrives.

import { panelOfStartedEvent } from './panel';
import type {
  ActivityRecordRow,
  CrSnapshot,
  CrStatus,
  PlanFileStep,
  WorkflowDefinitionRow,
  WorkflowEventOnWire,
} from './snapshotTypes';

/**
 * Fold one live `cr.*` event into the CR snapshot state. Pure — the single source
 * of truth for how the browser projects the event log, shared by the live view
 * (CrLiveView) and the offline replay (K3). Unknown events are a no-op.
 */
export function foldCrEvent(state: CrSnapshot, ev: WorkflowEventOnWire): CrSnapshot {
  // Events carry history and invalidations, never a complete current checkpoint.
  switch (ev.type) {
    case 'cr.activity.started': {
      return upsertActivityRecord(state, ev, 'in_progress');
    }
    case 'cr.activity.completed': {
      const status = typeof ev.data['status'] === 'string' ? ev.data['status'] : 'success';
      return upsertActivityRecord(
        state,
        ev,
        ev.data['steppedIn'] === undefined ? status : 'stepped_in',
      );
    }
    case 'cr.step.reported': {
      return foldStepReported(state, ev);
    }
    default: {
      return state;
    }
  }
}

function foldStepReported(state: CrSnapshot, ev: WorkflowEventOnWire): CrSnapshot {
  const plan = state.plan;
  if (plan === null) return state;
  const planPhaseId = ev.data['planPhaseId'];
  const stepId = ev.data['stepId'];
  const status = ev.data['status'];
  if (typeof planPhaseId !== 'string' || typeof stepId !== 'string') return state;
  if (status !== 'in_progress' && status !== 'done' && status !== 'blocked') return state;

  const phase = plan.phases.find((p) => p.id === planPhaseId);
  if (phase === undefined) return state;
  if (!phase.steps.some((step) => step.id === stepId)) return state;

  const note = ev.data['note'];
  const next: PlanFileStep['status'] = status;
  const steps = phase.steps.map((step) =>
    step.id === stepId
      ? { ...step, status: next, ...(typeof note === 'string' ? { note } : {}) }
      : step,
  );
  const phases = plan.phases.map((p) => (p.id === planPhaseId ? { ...phase, steps } : p));
  return { ...state, plan: { ...plan, phases } };
}

function upsertActivityRecord(
  state: CrSnapshot,
  ev: WorkflowEventOnWire,
  status: string,
): CrSnapshot {
  const id = ev.data['activityRecordId'];
  const activityType = ev.data['activityType'];
  if (typeof id !== 'string' || typeof activityType !== 'string') return state;
  const phaseId = (ev.data['phaseId'] as string | null | undefined) ?? null;
  const occurredAt = ev.occurredAt;
  const outputData = (ev.data['outputData'] as Record<string, unknown> | null | undefined) ?? null;
  const errorMessage = (ev.data['errorMessage'] as string | null | undefined) ?? null;
  // A panel run (`cr.activity.started` carries `panel: {role, key?}`,
  // review-panels 5.1): kept as `inputData.panel` on the row this creates, so a
  // freshly started member is a member — never the step's state, never a redo —
  // before the refetch brings its whole input.
  const panel = panelOfStartedEvent(ev.data);
  // The started event also names the run's step folder and cycle, so the row
  // lands in its round (a per-cycle pick reads `parameters.cycle`) before the
  // refetch brings its whole input.
  const inputData = startedInputData(ev.data, panel);

  const apply = (rows: ActivityRecordRow[]): ActivityRecordRow[] => {
    const existing = rows.find((r) => r.id === id);
    if (existing) {
      return rows.map((r) =>
        r.id === id
          ? {
              ...r,
              status,
              outputData: outputData ?? r.outputData,
              errorMessage: errorMessage ?? r.errorMessage,
              completedAt: status === 'in_progress' ? r.completedAt : occurredAt,
            }
          : r,
      );
    }
    return [
      ...rows,
      {
        id,
        changeRequestId: state.changeRequest.id,
        phaseId,
        activityType,
        agentId: (ev.data['agentId'] as string | null | undefined) ?? null,
        status,
        attemptNumber: (ev.data['attemptNumber'] as number | undefined) ?? 1,
        inputData,
        outputData,
        errorMessage,
        startedAt: status === 'in_progress' ? occurredAt : null,
        completedAt: status === 'in_progress' ? null : occurredAt,
      },
    ];
  };

  if (phaseId === null) {
    return { ...state, crActivityRecords: apply(state.crActivityRecords) };
  }
  return {
    ...state,
    phases: state.phases.map((p) =>
      p.phase.id === phaseId ? { ...p, activityRecords: apply(p.activityRecords) } : p,
    ),
  };
}

function startedInputData(
  data: Record<string, unknown>,
  panel: ReturnType<typeof panelOfStartedEvent>,
): Record<string, unknown> | null {
  const stepKey = data['stepKey'];
  const cycle = data['cycle'];
  const input: Record<string, unknown> = {
    ...(panel !== null && { panel }),
    ...(typeof stepKey === 'string' && { stepKey }),
    ...(typeof cycle === 'number' && { parameters: { cycle } }),
  };
  return Object.keys(input).length === 0 ? null : input;
}

// ── Offline replay (K3) ──────────────────────────────────────────────────────

// The minimal recorded-event shape the replay needs. A projection of the durable
// CR event log row; the reducer only reads type/data/occurredAt/phaseId, so the
// generated test embeds exactly these (correlationId/changeRequestId are filled in).
export interface ReplayCrEvent {
  type: string;
  data: Record<string, unknown>;
  occurredAt: string;
  phaseId?: string | null;
}

function seedDefinition(kind: 'cr' | 'phase'): WorkflowDefinitionRow {
  return {
    id: `seed-${kind}`,
    name: `seed-${kind}`,
    kind,
    version: 1,
    scopeLevel: 'global',
    scopeId: null,
    steps: [],
  };
}

/**
 * A minimal-but-type-valid CR snapshot to fold a recorded event log onto. Only
 * the fields the reducer reads (changeRequest.{id,status}, phases,
 * crActivityRecords) carry meaning; the rest are inert placeholders.
 */
export function seedCrSnapshot(crId: string, initialStatus: CrStatus): CrSnapshot {
  const now = '1970-01-01T00:00:00.000Z';
  return {
    projection: {
      generation: 0,
      seq: 0,
      updatedAt: now,
      state: {
        crId,
        schemaVersion: 1,
        generation: 0,
        executionEpoch: 0,
        seq: 0,
        correlationId: 'replay',
        definitionHash: null,
        lifecycle: { kind: 'draft' },
        position: {
          crStepKey: null,
          crStepIndex: -1,
          phaseId: null,
          phaseIndex: -1,
          phaseStepKey: null,
          phaseStepIndex: -1,
          activityType: null,
          cycle: 0,
          gateAt: null,
        },
        steps: {},
        gates: {},
        phases: [],
        panels: {},
        counters: {},
        park: null,
        inputs: [],
        rejected: [],
        control: {
          paused: false,
          pausedSince: null,
          stop: { at: null, passed: false, epoch: 0, releaseRef: null },
        },
        delivery: { pr: null, closeRecordRef: null, mergeRecordRef: null },
      },
    },
    changeRequest: {
      id: crId,
      repositoryId: 'seed-repo',
      crNumber: 0,
      slug: 'seed',
      title: 'seed',
      kind: null,
      description: null,
      status: initialStatus,
      targetBranch: 'main',
      featureBranchName: null,
      worktreePath: null,
      createdBy: null,
      createdAt: now,
      updatedAt: now,
      revision: 0,
    },
    workflowDefinition: seedDefinition('cr'),
    phaseWorkflowDefinition: seedDefinition('phase'),
    phases: [],
    crActivityRecords: [],
    resolvedAgents: [],
    openTickets: [],
    activities: [],
    health: null,
    gateExhaustions: [],
    parkedGate: null,
    gateOverrides: [],
    inFlight: { state: null, attention: null, since: null },
    gateBudgets: [],
    plan: null,
    previewWait: null,
  };
}

/**
 * Adopt a freshly-refetched server snapshot WITHOUT losing the live events
 * that arrived while it was in flight.
 *
 * A refetched snapshot (the hook's own fetch, or a `router.refresh()` prop) is
 * authoritative only as of when it was READ, and the refetch takes long
 * enough for the workflow to move underneath it.
 * Replacing state with it outright discarded everything the socket delivered
 * in that window:
 *
 *   .382  cr.human.resolved      → router.refresh() starts
 *   .497  the next activity's record is created, server-side
 *   .503  cr.activity.started    → folded; the detail panel is right
 *   ...   the refetch lands, read from BEFORE .497 → replace → record gone
 *
 * The step rail survived that (it re-derives from node status); the detail
 * panel reads `crActivityRecords`, which the replace emptied, so it showed
 * "No runs yet" for a step visibly running in the rail beside it.
 *
 * `changeRequest.updatedAt` is the snapshot's own watermark. Events at or
 * before it are already accounted for; anything after is what this snapshot
 * cannot know about, so it is re-folded on top. `foldCrEvent` upserts by
 * activityRecordId, so re-applying an event the snapshot DID cover is a
 * no-op rather than a duplicate — the filter is an optimisation, not a
 * correctness crutch.
 *
 * Returns the folded state plus the events still worth keeping, so the caller
 * can prune its buffer to the same set.
 */
export function adoptServerSnapshot(
  snapshot: CrSnapshot,
  foldedSinceReplace: readonly WorkflowEventOnWire[],
): { state: CrSnapshot; kept: WorkflowEventOnWire[] } {
  const watermark = snapshot.changeRequest.updatedAt;
  const kept = foldedSinceReplace.filter((ev) => ev.occurredAt > watermark);
  return { state: kept.reduce((acc, ev) => foldCrEvent(acc, ev), snapshot), kept };
}
