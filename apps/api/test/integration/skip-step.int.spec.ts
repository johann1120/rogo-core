// `skip_step` through `rogo-cr` (_plans/agent-cr-wait-note-and-step-handoff.md 4.1–4.3): one call
// drops one plan step, whatever state it is in, and Rogo does the rest — before the phase runs the
// skip is only recorded; while the phase's developer runs it is told, as Rogo; parked on the
// phase's closer or its review gate the parked step runs again through the park's own resume.
// Nothing is redone in any of them. Each refusal answers at once; a repeat is refused ALREADY and
// re-runs nothing. (That the closer and the reviews then pass without the step is the readers'
// own spec, `owed-steps-readers.spec.ts`.)

import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { PlanFile, PlanFileStep } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { crDocsDirRel } from '../../src/change-requests/core/deliverables/layout.js';
import { owedSteps } from '../../src/change-requests/core/pipeline/owed-steps/owed-steps.js';
import { getActivityRecordRepository } from '../../src/change-requests/core/ports/ActivityRecordRepository.port.js';
import { getPlanFileStore } from '../../src/change-requests/core/ports/PlanFileStore.port.js';
import { getRedoRequests } from '../../src/change-requests/core/ports/RedoRequests.port.js';
import {
  getRunInterventions,
  registerRunInterventions,
  resetRunInterventions,
} from '../../src/change-requests/core/ports/RunInterventions.port.js';
import {
  getStepIns,
  registerStepIns,
  resetStepIns,
} from '../../src/change-requests/core/ports/StepIns.port.js';
import {
  registerStepInService,
  resetStepInService,
  StepInService,
} from '../../src/change-requests/core/step-in/StepInService.js';
import { getLogger } from '../../src/logger.js';
import {
  installProjectedInputUpdates,
  projectedInputsOf,
  setProjectedControlFixture,
} from '../_helpers/cr-state-controls.js';
import { TestRunInterventions } from '../_helpers/store-interventions.js';
import { TestStepIns } from '../_helpers/store-records.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const PATH = '/api/change-requests/agent-interface/mcp';
const PERSON = { 'x-test-user': 'ada@example.com' };
const PHASE = 'phase-1';
const SLOT = 'phase-1--default-phase-2--developer/cycle-1';
const REASON = 'S2 already covers it.';

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

function step(id: string, status: PlanFileStep['status'] = 'pending'): PlanFileStep {
  return {
    id,
    title: `Step ${id}`,
    does: [`Do ${id}`],
    files: [`src/${id}.ts`],
    doneMeans: [`${id} holds`],
    after: [],
    status,
  };
}

function plan(): PlanFile {
  return {
    version: 1,
    cr: 'CR-1',
    summary: 'Three steps',
    status: 'in_progress',
    phases: [
      {
        id: 'P1',
        title: 'Phase one',
        status: 'in_progress',
        satisfies: ['R1'],
        files: ['src/S1.ts', 'src/S2.ts', 'src/S5.ts'],
        beyondCode: [],
        steps: [step('S1', 'done'), step('S2'), step('S5')],
      },
    ],
  };
}

describe('skip_step over rogo-cr', () => {
  let h: TestHarness;
  let ops: Client;
  let interventions: TestRunInterventions;
  let id: string;

  beforeEach(async () => {
    h = buildTestApp();
    installProjectedInputUpdates(h.store);
    interventions = new TestRunInterventions(h.store);
    registerStepIns(new TestStepIns(h.store));
    registerRunInterventions(interventions);
    registerStepInService(
      new StepInService({
        stepIns: getStepIns,
        interventions: getRunInterventions,
        records: getActivityRecordRepository,
        logger: getLogger(),
      }),
    );
    await h.systems.add({
      name: 'Rogo ops bots',
      auth0ClientId: 'ops-client',
      customerId: null,
      createdBy: 'ops',
    });
    const created = await request(h.app).post('/api/dev/change-requests').set(PERSON).send({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Skip a step',
      requirements: 'r',
    });
    expect(created.status).toBe(201);
    id = created.body.data.id as string;
    expect((await request(h.app).post(`/api/change-requests/${id}/start`).set(PERSON)).status).toBe(
      202,
    );
    h.store.implementationPhases.set(PHASE, {
      id: PHASE,
      changeRequestId: id,
      phaseNumber: 1,
      phaseName: 'P1',
      status: 'in_progress',
      description: null,
      commitSha: null,
    });
    const started = h.store.changeRequests.get(id);
    if (started === undefined) throw new Error('no CR');
    // In its build: the phase's steps are what it owes.
    const cr = { ...started, status: 'implementation' as const };
    h.store.changeRequests.set(id, cr);
    const docs = crDocsDirRel(cr.crNumber, cr.slug);
    await getPlanFileStore().write(
      cr.worktreePath ?? '',
      cr.worktreePath === null ? docs : `${cr.worktreePath}/${docs}`,
      plan(),
      id,
    );
    h.store.sentSignals.length = 0;

    if (!h.app.listening) await once(h.app, 'listening');
    const { port } = h.app.address() as AddressInfo;
    ops = new Client({ name: 'spec', version: '0' });
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(port)}${PATH}`),
      { requestInit: { headers: { 'x-test-user': 'ops-client@clients' } } },
    );
    await ops.connect(transport as unknown as Parameters<Client['connect']>[0]);
  });

  afterEach(async () => {
    await ops.close();
    resetStepInService();
    resetStepIns();
    resetRunInterventions();
    resetAllPorts();
  });

  async function skip(stepId = 'S5', planPhaseId = 'P1') {
    const result = (await ops.callTool({
      name: 'skip_step',
      arguments: { changeRequestId: id, planPhaseId, stepId, reason: REASON },
    })) as ToolResult;
    const body = JSON.parse(result.content[0]?.text ?? '{}') as Record<string, unknown>;
    expect(result.isError, JSON.stringify(body)).toBeFalsy();
    return body as { status: string; says: string; output: { did: string } | null };
  }

  async function owedNow(): Promise<string[]> {
    const { owed } = await owedSteps({
      changeRequestId: id,
      planPhaseId: 'P1',
      steps: plan().phases[0]?.steps ?? [],
    });
    return owed.map((entry) => entry.id);
  }

  async function nothingRedone(): Promise<void> {
    expect(h.store.terminatedWorkflows ?? []).toEqual([]);
    expect(await getRedoRequests().list(id)).toEqual([]);
  }

  function runningDeveloper(): string {
    const recordId = randomUUID();
    const at = new Date();
    h.store.activityRecords.set(recordId, {
      id: recordId,
      changeRequestId: id,
      phaseId: PHASE,
      activityType: 'developer',
      agentId: null,
      status: 'in_progress',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: {
        activityType: 'developer',
        stepKey: SLOT,
        execution: { mode: 'headless', harness: 'claude_code' },
      },
      outputData: null,
      errorMessage: null,
      correlationId: 'corr-dev',
      deliveredSha: null,
      startedAt: at,
      completedAt: at,
      createdAt: at,
      updatedAt: at,
    });
    return recordId;
  }

  function phaseGateIndex(kind: 'gate_cycle' | 'closer'): number {
    const steps = h.store.crDefinitions.get(id)?.phase.steps ?? [];
    const row =
      kind === 'gate_cycle'
        ? steps.find((entry) => entry.kind === 'gate_cycle')
        : steps.find((entry) => entry.kind === 'activity' && entry.activityType === 'phase_closer');
    if (row === undefined) throw new Error(`the phase definition has no ${kind}`);
    return row.stepIndex;
  }

  it('before the phase runs: recorded, not owed, nothing run or redone', async () => {
    const out = await skip();
    expect(out).toMatchObject({ status: 'done', output: { did: 'recorded' } });
    expect(await owedNow()).toEqual(['S1', 'S2']);
    expect(projectedInputsOf(h.store, 'resume')).toEqual([]);
    await nothingRedone();
  });

  it('while the developer runs: it is told, as Rogo, at its next tool call', async () => {
    runningDeveloper();
    const out = await skip();
    expect(out).toMatchObject({ status: 'done', output: { did: 'noted_run' } });
    expect(interventions.notes.get(`${id}:${SLOT}`)).toEqual([
      expect.objectContaining({ from: 'manager', byName: 'Rogo', by: 'rogo' }),
    ]);
    expect(interventions.notes.get(`${id}:${SLOT}`)?.[0]?.text).toContain('S5 is skipped');
    await nothingRedone();
  });

  it('parked at the phase’s closer: the closer runs again through the park’s resume', async () => {
    const stepIndex = phaseGateIndex('closer');
    setProjectedControlFixture(h.store, id, {
      status: 'blocked',
      stepIndex,
      phaseId: PHASE,
      park: {
        kind: 'closer',
        reason: 'steps blocked: S5',
        closer: {
          activityRecordId: 'closer-1',
          statusesReadable: true,
          steps: [{ step: 'S5', status: 'blocked', note: 'Not reachable.' }],
        },
        recordIds: ['closer-1'],
        allowedInputs: ['resume', 'override', 'redo'],
      },
    });
    const out = await skip();
    expect(out).toMatchObject({ status: 'done', output: { did: 'resumed_park' } });
    expect(projectedInputsOf(h.store, 'resume')).toHaveLength(1);
    expect(await owedNow()).toEqual(['S1', 'S2']);
    await nothingRedone();
  });

  it('parked at the phase’s review gate: the gate runs again through the park’s resume', async () => {
    setProjectedControlFixture(h.store, id, {
      status: 'blocked',
      stepIndex: phaseGateIndex('gate_cycle'),
      phaseId: PHASE,
      park: {
        kind: 'gate_blocked',
        reason: 'the review asks for S5',
        allowedInputs: ['resume', 'override', 'redo'],
      },
    });
    const out = await skip();
    expect(out).toMatchObject({ status: 'done', output: { did: 'resumed_park' } });
    expect(projectedInputsOf(h.store, 'resume')).toHaveLength(1);
    await nothingRedone();
  });

  it('refuses at once: a done step, a step the plan does not have; a repeat is ALREADY and re-runs nothing', async () => {
    expect(await skip('S1')).toMatchObject({ status: 'refused' });
    expect(await skip('S9')).toMatchObject({ status: 'refused' });
    expect(await skip('S5', 'P9')).toMatchObject({ status: 'refused' });
    await skip();
    runningDeveloper();
    const again = await skip();
    expect(again).toMatchObject({ status: 'refused' });
    expect(again.says).toContain('skipped already');
    expect(interventions.notes.size).toBe(0);
    await nothingRedone();
  });
});
