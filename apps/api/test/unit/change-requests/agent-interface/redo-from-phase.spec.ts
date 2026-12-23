// The one redo from a step inside a phase (_plans/one-redo-always-available.md, Phase 2):
// `redoFrom` with `phase:<phaseId>/<stepId>` — a phase's developer step or its code review — runs the
// next generation from that step of that phase, every CR step and every earlier step of the phase
// kept, that phase and the ones after it reset. An earlier, finished phase can be redone; a later
// phase not yet reached cannot (a step before it did not finish); an unknown phase or step is
// NO_SUCH_STEP.

import { randomUUID } from 'node:crypto';
import type { CrProgressState } from '@rogo/api-schemas';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { inMemoryCrRecovery } from '../../../../src/change-requests/core/agent-interface/__fakes__/in-memory-cr-recovery.js';
import { hashDefinitions } from '../../../../src/change-requests/core/domain/definition-snapshot.js';
import { workflowIdFor } from '../../../../src/change-requests/core/domain/workflow-id.js';
import {
  parseStateStepKey,
  stateStepKey,
} from '../../../../src/change-requests/core/pipeline/redo/target.js';
import { getChangeRequestService } from '../../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import type { RedoFromRequest } from '../../../../src/change-requests/core/ports/CrRecovery.port.js';
import { getPhaseService } from '../../../../src/change-requests/core/ports/PhaseService.port.js';
import { getRedoRequests } from '../../../../src/change-requests/core/ports/RedoRequests.port.js';
import { getWorkflowDefinitionService } from '../../../../src/change-requests/core/ports/WorkflowDefinitionService.port.js';
import { person } from '../../../../src/shared/core/domain/actor.js';
import { worktreeKey } from '../../../../src/shared/core/ports/__fakes__/store.js';
import { setProjectedControlFixture } from '../../../_helpers/cr-state-controls.js';
import { placeFixtureAttempts } from '../../../_helpers/projected-cr-fixture.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  type TestHarness,
} from '../../../integration/_setup.js';

const RUN = 'run-a';
const OPERATOR = person('auth0|operator');
// The default phase definition: 0 phase planner, 1 developer, 2 its code review (the gate),
// 3 remote CI, 4 phase committer, 5 phase closer.
const PLANNER = 'default-phase-0';
const DEVELOPER = 'default-phase-1';
const CODE_REVIEW = 'default-phase-2';
const REMOTE_CI = 'default-phase-3';
// The default CR definition's phases step.
const PHASES_STEP = 'cr/default-cr-9';

let h: TestHarness;

function recovery() {
  return inMemoryCrRecovery(h.store);
}

function key(phaseId: string, stepId: string): string {
  return `phase:${phaseId}/${stepId}`;
}

function redoRequest(stepKey: string, extra: Partial<RedoFromRequest> = {}): RedoFromRequest {
  return {
    stepKey,
    expectedRunId: RUN,
    instructions: 'Cover the empty case.',
    updateBase: false,
    previewToken: null,
    by: OPERATOR,
    ...extra,
  };
}

async function recordDefinition(crId: string): Promise<void> {
  const definitions = getWorkflowDefinitionService();
  const snapshot = {
    cr: await definitions.resolveDefault('cr'),
    phase: await definitions.resolveDefault('phase'),
  };
  await getChangeRequestService().recordDefinition(crId, {
    ...snapshot,
    hash: hashDefinitions(snapshot),
  });
}

function state(crId: string, change?: (s: CrProgressState) => void): CrProgressState {
  const projection = h.store.crProjections.get(crId);
  if (projection === undefined) throw new Error('missing projection');
  change?.(projection.state);
  return projection.state;
}

interface InPhases {
  crId: string;
  phase1: string;
  phase2: string;
}

// A started change request in its implementation: two phases, on `inPhase`'s step `atStep`, its
// workflow on `RUN`. Every CR step before the phases step finished, every step of an earlier phase
// and every step before `atStep` in its own phase, each with the record it finished with.
async function inPhases(
  inPhase: 1 | 2,
  atStep: number,
  status: 'implementation' | 'failed' = 'implementation',
): Promise<InPhases> {
  const created = await seedChangeRequest(h, { title: 'Redo a phase step' });
  const cut = await getChangeRequestService().cutBranch(created.id);
  const worktree = h.store.worktrees.get(worktreeKey(cut.repositoryId, created.id));
  if (worktree === undefined) throw new Error('missing worktree fixture');
  worktree.headSha = 'c'.repeat(40);
  await recordDefinition(created.id);
  const phases = getPhaseService();
  const one = await phases.create({
    changeRequestId: created.id,
    phaseNumber: 1,
    phaseName: 'One',
  });
  const two = await phases.create({
    changeRequestId: created.id,
    phaseNumber: 2,
    phaseName: 'Two',
  });
  await phases.updateStatus(one.id, inPhase === 1 ? 'in_progress' : 'completed');
  if (inPhase === 2) await phases.updateStatus(two.id, 'in_progress');
  const current = inPhase === 1 ? one.id : two.id;
  setProjectedControlFixture(h.store, created.id, { status, phaseId: current, stepIndex: atStep });
  const intake = [...h.store.activityRecords.values()].find(
    (record) => record.changeRequestId === created.id,
  );
  if (intake === undefined) throw new Error('missing record fixture');
  state(created.id, (s) => {
    for (const [stepKey, step] of Object.entries(s.steps)) {
      if (!finishedBefore(stepKey, step.stepIndex, { phase1: one.id, inPhase, atStep })) continue;
      const id = randomUUID();
      h.store.activityRecords.set(id, {
        ...intake,
        id,
        activityType: step.activityType ?? 'design_review',
        status: 'success',
        ...(stepKey.startsWith('phase:') && { phaseId: stepKey.slice(6, stepKey.indexOf('/')) }),
      });
      step.status = 'success';
      step.cycle = 1;
      // Its attempt, placed in its round (one-cr-store 8.4).
      placeFixtureAttempts(h.store, s, [{ key: stepKey, recordId: id, cycle: 1 }]);
    }
    const phasesStep = new Map(Object.entries(s.steps)).get(PHASES_STEP);
    if (phasesStep !== undefined) phasesStep.status = 'running';
    for (const phase of s.phases) {
      if (phase.id === one.id) phase.status = inPhase === 1 ? 'in_progress' : 'completed';
      else phase.status = inPhase === 2 ? 'in_progress' : 'pending';
    }
  });
  h.store.workflowRuns = new Map([
    [
      workflowIdFor(created.id),
      {
        runId: RUN,
        status: status === 'failed' ? 'failed' : 'running',
        generation: null,
        restartOf: null,
      },
    ],
  ]);
  return { crId: created.id, phase1: one.id, phase2: two.id };
}

// Whether a step finished in the `inPhases` fixture: every CR step before the phases step, every
// step of an earlier phase, and the steps before `atStep` in the current one.
function finishedBefore(
  stepKey: string,
  stepIndex: number,
  at: { phase1: string; inPhase: 1 | 2; atStep: number },
): boolean {
  if (stepKey.startsWith('cr/')) return stepIndex < 9;
  if (stepKey.startsWith(`phase:${at.phase1}/`)) return at.inPhase === 2 || stepIndex < at.atStep;
  return at.inPhase === 2 && stepIndex < at.atStep;
}

function steps(crId: string): Map<string, CrProgressState['steps'][string]> {
  return new Map(Object.entries(state(crId).steps));
}

beforeEach(() => {
  h = buildTestApp();
});

afterEach(() => {
  resetAllPorts();
});

describe('state step keys', () => {
  it('parse and build both forms; anything else is no key', () => {
    expect(parseStateStepKey('cr/default-cr-4')).toEqual({ phaseId: null, stepId: 'default-cr-4' });
    expect(parseStateStepKey('phase:p-1/default-phase-1')).toEqual({
      phaseId: 'p-1',
      stepId: 'default-phase-1',
    });
    for (const bad of ['cr/', 'phase:p-1', 'phase:/x', 'cr/a/b', 'default-cr-4'])
      expect(parseStateStepKey(bad), bad).toBeNull();
    expect(stateStepKey({ phaseId: null, stepId: 'a' })).toBe('cr/a');
    expect(stateStepKey({ phaseId: 'p', stepId: 'a' })).toBe('phase:p/a');
  });
});

describe('redoFrom a step inside a phase', () => {
  it.each([
    ['its developer', DEVELOPER, [PLANNER], 'Developer'],
    ['its code review', CODE_REVIEW, [PLANNER, DEVELOPER], 'Code review'],
  ] as const)('from %s: that step of that phase again, the steps before it kept', async (_name, stepId, kept, label) => {
    const { crId, phase1, phase2 } = await inPhases(1, 3);
    const before = structuredClone(state(crId));
    const target = key(phase1, stepId);
    const outcome = await recovery().redoFrom(crId, redoRequest(target));

    expect(outcome, JSON.stringify(outcome)).toMatchObject({
      status: 'done',
      kind: 'redo',
      runId: RUN,
      effects: { terminated: true, restarted: { generation: 1, redoRequestNumber: 1 } },
    });
    const after = h.store.crProjections.get(crId);
    expect(after).toMatchObject({ generation: 1, seq: 0 });
    expect(after?.state.position).toMatchObject({
      crStepKey: PHASES_STEP,
      phaseId: phase1,
      phaseStepKey: target,
      cycle: 0,
    });
    const now = steps(crId);
    const was = new Map(Object.entries(before.steps));
    // Every CR step before the phases step, and the phase's steps before the target: kept.
    for (const [stepKey, step] of was) {
      if (stepKey.startsWith('cr/') && step.stepIndex < 8)
        expect(now.get(stepKey), stepKey).toEqual(step);
    }
    for (const id of kept) expect(now.get(key(phase1, id)), id).toEqual(was.get(key(phase1, id)));
    // From the target on: run again.
    expect(now.get(target)?.status).toBe('pending');
    expect(now.get(key(phase1, REMOTE_CI))?.status).toBe('pending');
    expect(now.get(PHASES_STEP)?.status).toBe('pending');
    // The new run starts on that progress, read from the store (one-cr-store 8.3).
    expect(h.store.startedWorkflows.get(workflowIdFor(crId))?.input).toMatchObject({
      generation: 1,
      restartOf: RUN,
      continues: true,
    });
    expect(h.store.crProjections.get(crId)?.state.position.phaseStepKey).toBe(target);
    // The redo request names the phase and the step; the phase rows from it on are reset.
    const [row] = await getRedoRequests().list(crId);
    expect(row).toMatchObject({
      number: 1,
      phaseId: phase1,
      stepIndex: stepId === DEVELOPER ? 1 : 2,
      stepKey: `phase-1--${stepId}--`,
      label: `Phase 1: ${label}`,
      instructions: 'Cover the empty case.',
    });
    expect(row?.appliedAt).not.toBeNull();
    expect(row?.phasesSupersededAt).toBeInstanceOf(Date);
    expect(h.store.implementationPhases.get(phase1)?.status).toBe('pending');
    expect(h.store.implementationPhases.get(phase2)?.status).toBe('pending');
    expect(h.store.supersededPhases.size).toBe(0);
    expect(after?.state.phases.map((phase) => phase.id)).toEqual([phase1, phase2]);
    expect(h.audit.ofType('cr.redo_requested')).toEqual([
      expect.objectContaining({
        subject: { changeRequestId: crId, phaseId: phase1 },
        payload: expect.objectContaining({
          redoNumber: 1,
          stepIndex: stepId === DEVELOPER ? 1 : 2,
          stepKey: `phase-1--${stepId}--`,
          label: `Phase 1: ${label}`,
        }),
      }),
    ]);
    expect(h.audit.ofType('cr.recovery_requested').map((e) => e.payload)).toEqual([
      expect.objectContaining({ kind: 'redo', result: 'done' }),
    ]);
  });

  it('a failed change request: from its phase’s code review, nothing terminated', async () => {
    const { crId, phase1 } = await inPhases(1, 3, 'failed');
    const outcome = await recovery().redoFrom(crId, redoRequest(key(phase1, CODE_REVIEW)));
    expect(outcome).toMatchObject({ status: 'done', effects: { terminated: false } });
    expect(h.store.terminatedWorkflows ?? []).toEqual([]);
    expect(state(crId).lifecycle).toEqual({ kind: 'active' });
    expect(state(crId).position.phaseStepKey).toBe(key(phase1, CODE_REVIEW));
  });

  it('the step it is on passes', async () => {
    const { crId, phase1 } = await inPhases(1, 3);
    expect(await recovery().redoFrom(crId, redoRequest(key(phase1, REMOTE_CI)))).toMatchObject({
      status: 'done',
    });
  });

  it('an earlier, finished phase: redone from its developer, the phase after it reset', async () => {
    const { crId, phase1, phase2 } = await inPhases(2, 2);
    const before = structuredClone(state(crId));
    const outcome = await recovery().redoFrom(crId, redoRequest(key(phase1, DEVELOPER)));
    expect(outcome).toMatchObject({ status: 'done' });
    const now = steps(crId);
    expect(now.get(key(phase1, PLANNER))).toEqual(
      new Map(Object.entries(before.steps)).get(key(phase1, PLANNER)),
    );
    expect(now.get(key(phase1, DEVELOPER))?.status).toBe('pending');
    for (const [stepKey, step] of now)
      if (stepKey.startsWith(`phase:${phase2}/`)) expect(step.status, stepKey).toBe('pending');
    expect(state(crId).phases.map((phase) => phase.status)).toEqual(['pending', 'pending']);
    expect(h.store.implementationPhases.get(phase1)?.status).toBe('pending');
    expect(h.store.implementationPhases.get(phase2)?.status).toBe('pending');
  });

  it('a later phase not yet reached: PREDECESSOR_NOT_FINISHED, nothing done', async () => {
    const { crId, phase1, phase2 } = await inPhases(1, 3);
    const outcome = await recovery().redoFrom(crId, redoRequest(key(phase2, PLANNER)));
    expect(outcome).toMatchObject({ status: 'refused', code: 'PREDECESSOR_NOT_FINISHED' });
    expect(outcome.status === 'refused' && outcome.says).toContain(key(phase1, REMOTE_CI));
    expect(h.store.terminatedWorkflows ?? []).toEqual([]);
  });

  it('a step after the one it is on, in its own phase: PREDECESSOR_NOT_FINISHED', async () => {
    const { crId, phase1 } = await inPhases(1, 1);
    expect(await recovery().redoFrom(crId, redoRequest(key(phase1, REMOTE_CI)))).toMatchObject({
      status: 'refused',
      code: 'PREDECESSOR_NOT_FINISHED',
    });
  });

  it('an unfinished CR step before the phases step: PREDECESSOR_NOT_FINISHED', async () => {
    const { crId, phase1 } = await inPhases(1, 3);
    state(crId, (s) => {
      const step = new Map(Object.entries(s.steps)).get('cr/default-cr-8');
      if (step !== undefined) step.status = 'failed';
    });
    const outcome = await recovery().redoFrom(crId, redoRequest(key(phase1, DEVELOPER)));
    expect(outcome).toMatchObject({ status: 'refused', code: 'PREDECESSOR_NOT_FINISHED' });
    expect(outcome.status === 'refused' && outcome.says).toContain('cr/default-cr-8');
  });

  it.each([
    ['an unknown phase', (_p: InPhases) => key(randomUUID(), DEVELOPER)],
    ['an unknown step of its phase', (p: InPhases) => key(p.phase1, 'no-such-step')],
  ] as const)('%s: NO_SUCH_STEP, nothing done', async (_name, stepKeyOf) => {
    const fixture = await inPhases(1, 3);
    expect(await recovery().redoFrom(fixture.crId, redoRequest(stepKeyOf(fixture)))).toMatchObject({
      status: 'refused',
      code: 'NO_SUCH_STEP',
    });
    expect(h.store.terminatedWorkflows ?? []).toEqual([]);
  });

  it('a repeat under the same execution id: reused', async () => {
    const { crId, phase1 } = await inPhases(1, 3);
    const audit = {
      tool: 'redo_from_step',
      decision: 'approval' as const,
      reason: 'Redo the developer.',
      requestedBy: 'system:ops-bot',
      approvedBy: 'auth0|operator',
      requestId: randomUUID(),
      executionId: randomUUID(),
    };
    await recovery().redoFrom(crId, redoRequest(key(phase1, DEVELOPER), { audit }));
    expect(
      await recovery().redoFrom(crId, redoRequest(key(phase1, DEVELOPER), { audit })),
    ).toMatchObject({ status: 'reused', kind: 'redo' });
    expect(await getRedoRequests().list(crId)).toHaveLength(1);
  });
});
