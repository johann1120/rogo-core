import {
  type CrProgressPark,
  type CrProgressState,
  type CrProgressStep,
  type CrStatus,
  crStateInputSchema,
  crStatusSchema,
} from '@rogo/api-schemas';
import { vi } from 'vitest';
import {
  hashDefinitions,
  type RecordedDefinition,
} from '../../src/change-requests/core/domain/definition-snapshot.js';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { getCrControlInputs } from '../../src/change-requests/core/ports/CrControlInputs.port.js';
import { getCrStateProjection } from '../../src/change-requests/core/ports/CrStateProjection.port.js';
import { acceptInput, createCrState } from '../../src/change-requests/core/state/index.js';
import {
  createFakeCrDocument,
  seedFakeCrEvidence,
} from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import type { InMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import {
  getWorkflowEngine,
  type WorkflowUpdateInput,
} from '../../src/shared/core/ports/WorkflowEngine.port.js';
import { installCrFixture, placeFixtureAttempts } from './projected-cr-fixture.js';

export const TEST_STATE_STEP = 'cr/design--solution_architect';

// The fake workflow transport runs the real input acceptance and projection code. It does not
// execute activities: application/retirement is driven explicitly by the spec that needs it.
export function installProjectedInputUpdates(store: InMemoryStore): void {
  vi.spyOn(getWorkflowEngine(), 'update').mockImplementation(
    async <T>(request: WorkflowUpdateInput): Promise<T> => {
      if (store.updateShouldFail !== undefined) throw store.updateShouldFail;
      const input = crStateInputSchema.parse(request.args[0]);
      const projection = [...store.crProjections.values()].find(
        (entry) => request.workflowId === `cr-${entry.state.crId}`,
      );
      if (projection === undefined) throw new Error('missing projected CR');
      const prior = await getCrControlInputs().read(projection.state.crId, input.id);
      const known =
        prior?.disposition === 'applied' || prior?.disposition === 'refused'
          ? (prior.receipt ?? undefined)
          : undefined;
      const accepted = acceptInput(projection.state, input, known);
      store.sentUpdates.push(structuredClone(request));
      await getCrStateProjection().project(accepted.state, 'test-control');
      return accepted.receipt as T;
    },
  );
}

export async function projectControlState(
  store: InMemoryStore,
  crId: string,
  park: CrProgressPark | null = null,
): Promise<CrProgressState> {
  const prior = store.crProjections.get(crId);
  const state = createCrState({
    crId,
    correlationId: 'test-control',
    definitionHash: prior?.state.definitionHash ?? store.crDefinitions.get(crId)?.hash ?? null,
  });
  state.seq = (prior?.seq ?? 0) + 1;
  state.position = {
    crStepKey: TEST_STATE_STEP,
    crStepIndex: 2,
    phaseId: null,
    phaseIndex: -1,
    phaseStepKey: null,
    phaseStepIndex: -1,
    activityType: 'solution_architect',
    cycle: 1,
    gateAt: null,
  };
  state.steps = {
    [TEST_STATE_STEP]: {
      stepIndex: 2,
      kind: 'activity',
      activityType: 'solution_architect',
      statusOnEntry: 'design',
      status: 'running',
      cycle: 1,
    },
  };
  state.park = park;
  await getCrStateProjection().project(state, 'test-control');
  return state;
}

export function controlPark(
  kind: 'ask_wait' | 'stepped_in' | 'error',
  sourceId: string,
): CrProgressPark {
  const sourceKind =
    new Map<CrProgressPark['kind'], 'ask' | 'step_in' | 'control'>([
      ['ask_wait', 'ask'],
      ['stepped_in', 'step_in'],
    ]).get(kind) ?? 'control';
  const release =
    new Map<CrProgressPark['kind'], 'ask_answer' | 'carry_on' | 'resume'>([
      ['ask_wait', 'ask_answer'],
      ['stepped_in', 'carry_on'],
    ]).get(kind) ?? 'resume';
  return {
    id: `park-${sourceId}`,
    kind,
    cause: { kind: 'person', code: kind },
    reasonRef: null,
    stepKey: TEST_STATE_STEP,
    cycle: 1,
    since: new Date(0).toISOString(),
    allowedInputs: [release, 'redo', 'cancel'],
    sourceRef: { kind: sourceKind, id: sourceId },
  };
}

export interface FixtureCrState {
  status?: string | undefined;
  stepIndex?: number;
  phaseId?: string | null;
  cycle?: number;
  activityType?: string | null;
  isPaused?: boolean | undefined;
  park?: {
    kind: CrProgressPark['kind'];
    reason?: string;
    recordIds?: string[];
    sourceRef?: CrProgressPark['sourceRef'];
    closer?: unknown;
    cause?: string;
    allowedInputs?: CrProgressPark['allowedInputs'];
  } | null;
}

// Explicit fixture construction from the frozen definition. Historical events remain history;
// each test states the current projected facts here instead of asking a reader to derive them.
export function setProjectedControlFixture(
  store: InMemoryStore,
  crId: string,
  given: FixtureCrState,
): CrProgressState {
  const cr = store.changeRequests.get(crId);
  if (cr === undefined) throw new Error('missing CR fixture');
  const definition = fixtureDefinition(store, crId);
  const prior = store.crProjections.get(crId);
  const status = crStatusSchema.parse(given.status ?? cr.status);
  const state = createCrState({
    crId,
    correlationId: 'fixture-control',
    definitionHash: definition.hash,
    generation: prior?.generation ?? 0,
  });
  state.seq = (prior?.seq ?? 0) + 1;
  defineFixtureSteps(store, state, definition);
  activateFixture(store, state, definition, given, status);
  state.control.paused = given.isPaused ?? status === 'paused';
  state.control.pausedSince = state.control.paused ? new Date(0).toISOString() : null;
  if (status === 'draft') state.lifecycle = { kind: 'draft' };
  if (status === 'completed' || status === 'failed' || status === 'cancelled') {
    state.lifecycle = {
      kind: 'terminal',
      outcome: status,
      at: new Date(0).toISOString(),
      evidenceRefs: [],
      retiredParkRef: null,
    };
    state.park = null;
  }
  store.crProjections.set(crId, {
    state,
    generation: state.generation,
    seq: state.seq,
    updatedAt: new Date(0).toISOString(),
  });
  store.changeRequests.set(crId, { ...cr, status });
  // Every change request has its CR store row (one-cr-store 3.3), at its state's generation: the
  // evidence and control inputs live in it (6.5, 6.6).
  if (!store.crDocuments.has(crId)) {
    createFakeCrDocument(store, crId, { generation: state.generation, status });
  }
  return state;
}

function fixtureDefinition(store: InMemoryStore, crId: string): RecordedDefinition {
  const found = store.crDefinitions.get(crId);
  if (found !== undefined) return found;
  const snapshot = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
  const definition = { ...snapshot, hash: hashDefinitions(snapshot) };
  store.crDefinitions.set(crId, definition);
  return definition;
}
function defineFixtureSteps(
  store: InMemoryStore,
  state: CrProgressState,
  definition: RecordedDefinition,
): void {
  const crId = state.crId;
  const rows = definition.cr.steps;
  for (const row of rows)
    state.steps[`cr/${row.id}`] = {
      stepIndex: row.stepIndex,
      kind: row.kind,
      activityType: row.kind === 'activity' ? row.activityType : null,
      statusOnEntry: row.config.statusOnEntry ?? 'design',
      status: 'pending',
      cycle: 0,
    };
  const phases = [...store.implementationPhases.values()]
    .filter((phase) => phase.changeRequestId === crId)
    .toSorted((a, b) => a.phaseNumber - b.phaseNumber);
  state.phases = phases.map((phase) => ({
    id: phase.id,
    number: phase.phaseNumber,
    name: phase.phaseName,
    description: phase.description,
    status: phase.status,
  }));
  for (const phase of phases)
    for (const row of definition.phase.steps)
      state.steps[`phase:${phase.id}/${row.id}`] = {
        stepIndex: row.stepIndex,
        kind: row.kind,
        activityType: row.kind === 'activity' ? row.activityType : null,
        statusOnEntry: 'implementation',
        status: 'pending',
        cycle: 0,
      };
}
function activateFixture(
  store: InMemoryStore,
  state: CrProgressState,
  definition: RecordedDefinition,
  given: FixtureCrState,
  status: CrStatus,
): void {
  const rows = definition.cr.steps;
  const phaseId = given.phaseId ?? null;
  const preferred =
    phaseId === null
      ? rows.find((row) => row.stepIndex === given.stepIndex)
      : rows.find((row) => row.kind === 'child_workflow');
  const active =
    preferred ??
    rows.find((row) => row.config.statusOnEntry === status) ??
    rows.find((row) => row.stepIndex === 2) ??
    rows[0];
  const phaseRow =
    phaseId === null
      ? undefined
      : definition.phase.steps.find((row) => row.stepIndex === given.stepIndex);
  if (status === 'draft' || active === undefined) return;
  const crKey = `cr/${active.id}`;
  const phaseKey =
    phaseRow === undefined || phaseId === null ? null : `phase:${phaseId}/${phaseRow.id}`;
  const key = phaseKey ?? crKey;
  const cycle = given.cycle ?? 1;
  const activeStep = new Map(Object.entries(state.steps)).get(key);
  if (activeStep === undefined) throw new Error('fixture step is absent from definition');
  activeStep.status = 'running';
  activeStep.cycle = cycle;
  if (!['paused', 'blocked', 'stepped_in', 'completed', 'cancelled', 'failed'].includes(status)) {
    const crStep = new Map(Object.entries(state.steps)).get(crKey);
    if (crStep !== undefined) crStep.statusOnEntry = status;
  }
  state.position = {
    crStepKey: crKey,
    crStepIndex: active.stepIndex,
    phaseId,
    phaseIndex: phaseId === null ? -1 : state.phases.findIndex((phase) => phase.id === phaseId),
    phaseStepKey: phaseKey,
    phaseStepIndex: phaseRow?.stepIndex ?? -1,
    activityType: given.activityType === undefined ? activeStep.activityType : given.activityType,
    cycle,
    gateAt: null,
  };
  parkFixture(store, state, activeStep, given, status);
}
function parkFixture(
  store: InMemoryStore,
  state: CrProgressState,
  activeStep: CrProgressStep,
  given: FixtureCrState,
  status: CrStatus,
): void {
  const crId = state.crId;
  const key = state.position.phaseStepKey ?? state.position.crStepKey;
  if (key === null) throw new Error('park fixture has no step');
  const cycle = state.position.cycle;
  const park =
    given.park === undefined && status === 'blocked' ? { kind: 'error' as const } : given.park;
  if (park == null) return;
  const evidenceId = `fixture-evidence-${crId}-${String(state.seq)}`;
  seedFakeCrEvidence(store, crId, {
    id: evidenceId,
    generation: state.generation,
    key: evidenceId,
    kind: 'record_bundle',
    payload: {
      reason: park.reason ?? 'fixture park',
      ...(park.closer === undefined ? {} : { closer: park.closer }),
    },
    createdAt: new Date(0).toISOString(),
  });
  const allowed = park.allowedInputs ?? fixtureReleaseKinds(park.kind);
  state.park = {
    id: `fixture-park-${crId}-${String(state.seq)}`,
    kind: park.kind,
    cause: { kind: 'system', code: park.cause ?? park.kind },
    reasonRef: { kind: 'record_bundle', id: evidenceId },
    stepKey: key,
    cycle,
    since: new Date(0).toISOString(),
    allowedInputs: allowed,
    sourceRef: park.sourceRef ?? null,
    ...(park.kind === 'exhausted' ? { exhaustedBudget: 'review' } : {}),
  };
  // The records it parks on are the step's, placed in its round (one-cr-store 8.4).
  placeFixtureAttempts(
    store,
    state,
    (park.recordIds ?? []).map((recordId) => ({ key, recordId, cycle })),
  );
  if (activeStep.kind === 'gate_cycle') {
    const at = park.kind === 'exhausted' ? ('exhausted' as const) : ('validators' as const);
    Object.assign(state.gates, {
      [key]: {
        cycle,
        at,
        reviewRounds: cycle,
        checkFailures: 0,
        roundAllowance: Math.max(5, cycle),
        checkAllowance: 5,
        decisions: {},
        failedListRef: null,
        escalationPublished: false,
        mustFixOutstanding: park.kind === 'exhausted',
        noVerdictRef: null,
        producerPanelSeats: [],
        outcome: park.kind === 'exhausted' ? 'exhausted' : 'open',
        overrideRef: null,
      },
    });
    state.position.gateAt = at;
  }
}

function fixtureReleaseKinds(kind: CrProgressPark['kind']): CrProgressPark['allowedInputs'] {
  const release = new Map<CrProgressPark['kind'], CrProgressPark['allowedInputs']>([
    ['exhausted', ['grant_rounds', 'override']],
    ['stepped_in', ['carry_on']],
    ['ask_wait', ['ask_answer']],
    ['verdict_wait', ['verdict']],
    ['stop_point', ['stop_release']],
    ['preview_wait', ['preview_available']],
    ['closer', ['override']],
  ]).get(kind) ?? ['resume'];
  return [...release, 'redo', 'cancel'];
}

// An explicit setup boundary for event-rich scenarios retained from older control specs.
export function installProjectedScenario(store: InMemoryStore, crId: string): CrProgressState {
  const cr = store.changeRequests.get(crId);
  if (cr === undefined) throw new Error('missing scenario CR');
  const prior = store.crProjections.get(crId);
  if (!store.crDefinitions.has(crId)) {
    const snapshot = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
    store.crDefinitions.set(crId, { ...snapshot, hash: hashDefinitions(snapshot) });
  }
  const { projection } = installCrFixture(store, {
    crId,
    status: cr.status,
    definition: store.crDefinitions.get(crId),
    records: [...store.activityRecords.values()].filter((row) => row.changeRequestId === crId),
    events: store.eventLog.filter((row) => row.changeRequestId === crId),
    phases: [...store.implementationPhases.values()].filter((row) => row.changeRequestId === crId),
    tickets: [...store.interactiveTickets.values()].filter(
      (row) => row.changeRequestId === crId && row.status === 'pending',
    ),
  });
  projection.state.definitionHash = store.crDefinitions.get(crId)?.hash ?? null;
  projection.state.generation = prior?.generation ?? 0;
  projection.generation = projection.state.generation;
  projection.state.seq = (prior?.seq ?? 0) + 1;
  projection.seq = projection.state.seq;
  store.crProjections.set(crId, projection);
  return projection.state;
}

export function projectedInputsOf(
  store: InMemoryStore,
  kind: import('@rogo/api-schemas').CrStateInput['kind'],
) {
  expectNoLegacySignals(store);
  return store.sentUpdates.filter((entry) => crStateInputSchema.parse(entry.args[0]).kind === kind);
}
function expectNoLegacySignals(store: InMemoryStore): void {
  if (store.sentSignals.length > 0) throw new Error('Unexpected legacy workflow signal');
}
