import type { CrState, CrStateGate } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { hashDefinitions } from '../../../src/change-requests/core/domain/definition-snapshot.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import {
  designEvidenceRefs,
  designRecordIds,
  type ProjectedDesignEvidence,
  type ProjectedDesignRecord,
  projectedDesignOutputs,
  projectedProducerDeliveries,
} from '../../../src/change-requests/core/pipeline/in-flight/projected-designs.js';
import { clearFor } from '../../../src/change-requests/core/state/clear.js';
import { createCrState, createDraftState } from '../../../src/change-requests/core/state/create.js';

function fixture() {
  const definition = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
  // The snapshot the readers take (its record ids stated, as the store derives them).
  const state: CrState = {
    ...createCrState({ crId: 'owned-cr', definitionHash: hashDefinitions(definition) }),
    gates: {},
    park: null,
    steps: Object.fromEntries(
      definition.cr.steps.map((row) => [
        `cr/${row.id}`,
        {
          stepIndex: row.stepIndex,
          kind: row.kind,
          activityType: row.activityType,
          statusOnEntry: row.config.statusOnEntry ?? 'design',
          status: 'pending',
          cycle: 0,
          recordIds: [],
        },
      ]),
    ),
  };
  const recordsById = new Map<string, ProjectedDesignRecord>();
  const evidenceById = new Map<string, ProjectedDesignEvidence>();
  const key = 'cr/default-cr-4';
  const step = new Map(Object.entries(state.steps)).get(key);
  if (step === undefined) throw new Error('missing frozen detailed design row');
  step.status = 'success';
  step.cycle = 1;
  step.recordIds = ['accepted'];
  const accepted = { areas: ['payments'] };
  recordsById.set('accepted', {
    id: 'accepted',
    changeRequestId: state.crId,
    activityType: 'detailed_design',
    status: 'success',
    outputData: accepted,
  });
  return { state, definition, recordsById, evidenceById, step, key, accepted };
}
function requiredValue<T>(values: ReadonlyMap<string, T>, id: string): T {
  const value = values.get(id);
  if (value === undefined) throw new Error(`Missing declared fixture ${id}`);
  return value;
}
function legacyArchiveId(crId: string): string {
  // eslint-disable-next-line sonarjs/hashing -- Reproduces the migration's public archive identity.
  return `legacy-${createHash('md5').update(crId).digest('hex')}`;
}
function revise(f: ReturnType<typeof fixture>, output?: Record<string, unknown>) {
  const gate: CrStateGate = {
    cycle: 2,
    at: 'validators',
    reviewRounds: 1,
    checkFailures: 0,
    roundAllowance: 5,
    checkAllowance: 3,
    decisions: {},
    recordIds: ['revision', 'reviewer'],
    accumulatedRecordIds: [],
    reviseRecordIds: ['revision'],
    failedListRef: { kind: 'failed_list', id: 'revise-evidence' },
    escalationPublished: false,
    mustFixOutstanding: false,
    noVerdictRef: null,
    producerPanelSeats: [],
    outcome: 'open',
    overrideRef: null,
  };
  f.state.gates['cr/default-cr-5'] = gate;
  f.step.recordIds.push('revision');
  f.recordsById.set('revision', {
    id: 'revision',
    changeRequestId: f.state.crId,
    activityType: 'detailed_design',
    status: 'success',
    outputData: { areas: ['stale-raw'] },
  });
  f.evidenceById.set('revise-evidence', {
    id: 'revise-evidence',
    changeRequestId: f.state.crId,
    payload: { memory: { reviseOutputs: [output ?? { areas: ['ledger'] }] } },
  });
  return gate;
}

describe('canonical design delivery authority', () => {
  it('reads only the explicitly selected successful delivery, regardless of record insertion order', () => {
    const f = fixture();
    f.recordsById.set('newer-member', {
      id: 'newer-member',
      changeRequestId: f.state.crId,
      activityType: 'detailed_design',
      status: 'success',
      inputData: { panel: { role: 'member' } },
      outputData: { areas: ['wrong'] },
    });
    expect(projectedDesignOutputs(f)).toEqual({ architect: null, detailed: f.accepted });
    expect(designRecordIds(f.state, f.definition, f.evidenceById)).toEqual(['accepted']);
  });
  it('does not use retained history after redo clears the design step', () => {
    const f = fixture();
    f.step.status = 'pending';
    f.step.recordIds = [];
    expect(projectedDesignOutputs(f)).toEqual({ architect: null, detailed: null });
  });
  it('does not invent a missing or renamed frozen design row from defaults', () => {
    const f = fixture();
    f.definition.cr.steps = f.definition.cr.steps.filter((row) => row.id !== 'default-cr-4');
    f.state.definitionHash = hashDefinitions(f.definition);
    expect(projectedDesignOutputs(f)).toEqual({ architect: null, detailed: null });
  });
  it('rejects a started state missing its frozen definition', () => {
    const f = fixture();
    expect(() => projectedDesignOutputs({ ...f, definition: null })).toThrow(
      'no valid frozen definition',
    );
  });
  it('allows a draft without a frozen definition and does not read its history', () => {
    const f = fixture();
    f.state.lifecycle = { kind: 'draft' };
    expect(projectedDesignOutputs({ ...f, definition: null })).toEqual({
      architect: null,
      detailed: null,
    });
  });
  it('reads the exact archived terminal backfill shape as no design without scanning old records', () => {
    const f = fixture();
    f.state.steps = {};
    f.state.definitionHash = null;
    f.state.lifecycle = {
      kind: 'terminal',
      outcome: 'completed',
      at: '2026-10-23T12:00:00.000Z',
      retiredParkRef: null,
      evidenceRefs: [{ kind: 'event', id: legacyArchiveId(f.state.crId) }],
    };
    expect(projectedDesignOutputs({ ...f, definition: null })).toEqual({
      architect: null,
      detailed: null,
    });
  });
  it('reads a real clearFor cancellation of an unstarted draft without inventing designs from history', () => {
    const f = fixture();
    const cancelled = clearFor(createDraftState({ crId: f.state.crId }), {
      kind: 'terminal',
      outcome: 'cancelled',
      at: '2026-10-23T12:00:00.000Z',
    }).state;
    expect(projectedDesignOutputs({ ...f, state: cancelled as CrState, definition: null })).toEqual(
      {
        architect: null,
        detailed: null,
      },
    );
  });
  it('does not treat an empty restarted cancellation as an unstarted draft', () => {
    const f = fixture();
    const cancelled = clearFor(createDraftState({ crId: f.state.crId }), {
      kind: 'terminal',
      outcome: 'cancelled',
      at: '2026-10-23T12:00:00.000Z',
    }).state;
    cancelled.generation = 1;
    expect(() =>
      projectedDesignOutputs({ ...f, state: cancelled as CrState, definition: null }),
    ).toThrow('no valid frozen definition');
  });
  it('requires frozen authority for a terminal checkpoint outside the exact archive marker shape', () => {
    const f = fixture();
    f.state.steps = {};
    f.state.lifecycle = {
      kind: 'terminal',
      outcome: 'completed',
      at: '2026-10-23T12:00:00.000Z',
      retiredParkRef: null,
      evidenceRefs: [],
    };
    expect(() => projectedDesignOutputs({ ...f, definition: null })).toThrow(
      'no valid frozen definition',
    );
  });
  it('rejects a corrupted or foreign frozen definition', () => {
    const f = fixture();
    f.definition.cr.name = 'other frozen workflow';
    expect(() => projectedDesignOutputs(f)).toThrow('canonical definition hash');
  });
  it('rejects a canonical step that disagrees with its verified frozen row', () => {
    const f = fixture();
    f.step.activityType = 'solution_architect';
    expect(() => projectedDesignOutputs(f)).toThrow('does not match its frozen row');
  });
  it('expands compacted record IDs and preserves a newer inline hoisted revision', () => {
    const f = fixture();
    revise(f);
    f.step.recordBundleRef = { kind: 'record_bundle', id: 'old-records' };
    f.step.recordIds = ['revision'];
    f.evidenceById.set('old-records', {
      id: 'old-records',
      changeRequestId: f.state.crId,
      payload: { recordIds: ['old-member', 'accepted'] },
    });
    expect(designRecordIds(f.state, f.definition, f.evidenceById)).toEqual(['revision']);
    expect(projectedDesignOutputs(f).detailed).toEqual({ areas: ['ledger'] });
  });
  it('uses exact accepted human result output instead of the waiting record output', () => {
    const f = fixture();
    f.step.resultRef = { kind: 'record_bundle', id: 'human-result' };
    requiredValue(f.recordsById, 'accepted').status = 'waiting';
    f.evidenceById.set('human-result', {
      id: 'human-result',
      changeRequestId: f.state.crId,
      payload: {
        result: {
          status: 'success',
          activityRecordIds: ['accepted'],
          outputData: { areas: ['human'] },
        },
      },
    });
    expect(projectedDesignOutputs(f).detailed).toEqual({ areas: ['human'] });
  });
  it('does not let an older result bundle mask a newer explicit delivery', () => {
    const f = fixture();
    f.step.resultRef = { kind: 'record_bundle', id: 'old-result' };
    f.evidenceById.set('old-result', {
      id: 'old-result',
      changeRequestId: f.state.crId,
      payload: {
        result: { status: 'success', activityRecordIds: ['older'], outputData: { areas: ['old'] } },
      },
    });
    expect(projectedDesignOutputs(f).detailed).toEqual(f.accepted);
  });
  it('reads the exact accepted revision memory, ignoring later gate reviewer/member records', () => {
    const f = fixture();
    revise(f);
    f.recordsById.set('reviewer', {
      id: 'reviewer',
      changeRequestId: f.state.crId,
      activityType: 'detailed_design',
      status: 'success',
      outputData: { areas: ['reviewer-noise'] },
    });
    expect(projectedDesignOutputs(f).detailed).toEqual({ areas: ['ledger'] });
  });
  it('does not displace accepted revision memory with an unaccepted later producer failure', () => {
    const f = fixture();
    const gate = revise(f);
    gate.recordIds.push('failed-new-revision');
    f.recordsById.set('failed-new-revision', {
      id: 'failed-new-revision',
      changeRequestId: f.state.crId,
      activityType: 'detailed_design',
      status: 'failed',
      outputData: { areas: ['wrong'] },
    });
    expect(projectedDesignOutputs(f).detailed).toEqual({ areas: ['ledger'] });
  });
  it('enumerates required evidence references without loading history', () => {
    const f = fixture();
    revise(f);
    f.step.recordBundleRef = { kind: 'record_bundle', id: 'records' };
    expect(designEvidenceRefs(f.state, f.definition).map((ref) => ref.id)).toEqual([
      'records',
      'revise-evidence',
    ]);
  });
  it('rejects missing evidence rather than falling back to an old raw success', () => {
    const f = fixture();
    revise(f);
    f.evidenceById.clear();
    expect(() => projectedDesignOutputs(f)).toThrow('missing or foreign evidence');
  });
  it('rejects foreign evidence even when its key matches', () => {
    const f = fixture();
    revise(f);
    requiredValue(f.evidenceById, 'revise-evidence').changeRequestId = 'other-cr';
    expect(() => projectedDesignOutputs(f)).toThrow('missing or foreign evidence');
  });
  it('rejects a foreign delivery record instead of using another record', () => {
    const f = fixture();
    requiredValue(f.recordsById, 'accepted').changeRequestId = 'other-cr';
    expect(() => projectedDesignOutputs(f)).toThrow('missing or foreign delivery');
  });
  it('rejects a panel member selected as the primary delivery', () => {
    const f = fixture();
    requiredValue(f.recordsById, 'accepted').inputData = { panel: { role: 'member' } };
    expect(() => projectedDesignOutputs(f)).toThrow('panel member');
  });
  it('rejects malformed revision evidence rather than guessing a different output', () => {
    const f = fixture();
    revise(f);
    requiredValue(f.evidenceById, 'revise-evidence').payload = { memory: { reviseOutputs: [] } };
    expect(() => projectedDesignOutputs(f)).toThrow('does not match its record identities');
  });
  it('rejects a revision not hoisted into the design step identity', () => {
    const f = fixture();
    revise(f);
    f.step.recordIds = ['accepted'];
    expect(() => projectedDesignOutputs(f)).toThrow('explicitly hoisted');
  });
  it('reads a later producer run that supersedes the hoisted revisions from its own record', () => {
    const f = fixture();
    revise(f);
    f.step.recordIds = ['revision', 'rerun'];
    f.step.deliveryRecordRef = { kind: 'activity_record', id: 'rerun' };
    f.recordsById.set('rerun', {
      id: 'rerun',
      changeRequestId: f.state.crId,
      activityType: 'detailed_design',
      status: 'success',
      inputData: { panel: { role: 'consolidator' } },
      outputData: { areas: ['rerun'] },
    });
    expect(projectedDesignOutputs(f).detailed).toEqual({ areas: ['rerun'] });
  });
  it('rejects a delivery ordered before the last hoisted revision', () => {
    const f = fixture();
    revise(f);
    f.step.recordIds = ['accepted', 'revision'];
    f.step.deliveryRecordRef = { kind: 'activity_record', id: 'accepted' };
    expect(() => projectedDesignOutputs(f)).toThrow('explicitly hoisted');
  });
  it('rejects accepted design output missing from every authorized source', () => {
    const f = fixture();
    requiredValue(f.recordsById, 'accepted').outputData = null;
    expect(() => projectedDesignOutputs(f)).toThrow('has no output');
  });
  it('uses the exact revision owner when two frozen gates revise one producer', () => {
    const f = fixture();
    const first = revise(f, { areas: ['old'] });
    const gate = f.definition.cr.steps.find((row) => row.id === 'default-cr-5');
    if (gate === undefined) throw new Error('missing frozen gate');
    f.definition.cr.steps.push({ ...gate, id: 'second-design-gate', stepIndex: 100 });
    f.state.definitionHash = hashDefinitions(f.definition);
    f.state.steps['cr/second-design-gate'] = {
      ...requiredValue(new Map(Object.entries(f.state.steps)), 'cr/default-cr-5'),
      stepIndex: 100,
    };
    f.state.gates['cr/second-design-gate'] = {
      ...first,
      reviseRecordIds: ['second-revision'],
      failedListRef: { kind: 'failed_list', id: 'second-evidence' },
    };
    f.step.recordIds.push('second-revision');
    f.recordsById.set('second-revision', {
      id: 'second-revision',
      changeRequestId: f.state.crId,
      activityType: 'detailed_design',
      status: 'success',
      outputData: { areas: ['wrong-raw'] },
    });
    f.evidenceById.set('second-evidence', {
      id: 'second-evidence',
      changeRequestId: f.state.crId,
      payload: { memory: { reviseOutputs: [{ areas: ['current'] }] } },
    });
    expect(projectedDesignOutputs(f).detailed).toEqual({ areas: ['current'] });
  });
  it('rejects two gates claiming the same accepted revision', () => {
    const f = fixture();
    const first = revise(f);
    const row = f.definition.cr.steps.find((row) => row.id === 'default-cr-5');
    if (row === undefined) throw new Error('missing frozen gate');
    f.definition.cr.steps.push({ ...row, id: 'second-design-gate', stepIndex: 100 });
    f.state.definitionHash = hashDefinitions(f.definition);
    f.state.gates['cr/second-design-gate'] = structuredClone(first);
    expect(() => projectedDesignOutputs(f)).toThrow('ambiguous gate owners');
  });
});

function plannerFixture() {
  const f = fixture();
  const row = f.definition.cr.steps.find((entry) => entry.activityType === 'release_planner');
  if (row === undefined) throw new Error('missing frozen release planner row');
  const key = `cr/${row.id}`;
  const step = requiredValue(new Map(Object.entries(f.state.steps)), key);
  step.status = 'success';
  step.recordIds = ['accepted-plan'];
  step.deliveryRecordRef = { kind: 'activity_record', id: 'accepted-plan' };
  f.recordsById.set('accepted-plan', {
    id: 'accepted-plan',
    changeRequestId: f.state.crId,
    activityType: 'release_planner',
    status: 'success',
    outputData: { payload: { phases: ['accepted'] }, documents: ['plan.yaml'] },
  });
  return { ...f, plannerStep: step, plannerKey: key, plannerRow: row };
}

describe('canonical accepted planner delivery authority', () => {
  it('selects the frozen accepted planner record instead of newer successful or panel outputs', () => {
    const f = plannerFixture();
    for (const id of ['newer-plan', 'newer-member', 'old-run-plan'])
      f.recordsById.set(id, {
        id,
        changeRequestId: f.state.crId,
        activityType: 'release_planner',
        status: 'success',
        ...(id === 'newer-member' ? { inputData: { panel: { role: 'member' } } } : {}),
        outputData: { payload: { phases: [id] } },
      });
    expect(projectedProducerDeliveries(f, ['release_planner'])).toEqual([
      {
        recordId: 'accepted-plan',
        activityType: 'release_planner',
        output: requiredValue(f.recordsById, 'accepted-plan').outputData,
      },
    ]);
    expect(projectedDesignOutputs(f)).toEqual({ architect: null, detailed: f.accepted });
  });

  it('does not inherit a retained plan after its producer step is cleared for a new run', () => {
    const f = plannerFixture();
    f.plannerStep.status = 'pending';
    f.plannerStep.recordIds = [];
    delete f.plannerStep.deliveryRecordRef;
    expect(projectedProducerDeliveries(f, ['release_planner'])).toEqual([]);
  });

  it('does not infer a plan from records when its frozen definition has no planner row', () => {
    const f = plannerFixture();
    f.definition.cr.steps = f.definition.cr.steps.filter((row) => row.id !== f.plannerRow.id);
    f.state.definitionHash = hashDefinitions(f.definition);
    expect(projectedProducerDeliveries(f, ['release_planner'])).toEqual([]);
  });

  it('refuses a selected plan that is absent from the current-run record view', () => {
    const f = plannerFixture();
    f.recordsById.delete('accepted-plan');
    expect(() => projectedProducerDeliveries(f, ['release_planner'])).toThrow(
      'missing or foreign delivery record accepted-plan',
    );
  });

  it('refuses a panel member selected as the accepted planner delivery', () => {
    const f = plannerFixture();
    requiredValue(f.recordsById, 'accepted-plan').inputData = { panel: { role: 'member' } };
    expect(() => projectedProducerDeliveries(f, ['release_planner'])).toThrow('panel member');
  });

  it('refuses a foreign record even when its id matches the accepted planner reference', () => {
    const f = plannerFixture();
    requiredValue(f.recordsById, 'accepted-plan').changeRequestId = 'another-cr';
    expect(() => projectedProducerDeliveries(f, ['release_planner'])).toThrow('foreign');
  });
});

import { createHash } from 'node:crypto';
