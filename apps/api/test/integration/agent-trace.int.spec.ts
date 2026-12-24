// G1 read surface + G7 access control: the trace endpoints sit behind the
// healthAuth machine secret, resolve the CR's tenant, and honour an explicit
// tenant filter. These assert the gate, the audit-backed scoping, and the read.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PersistableAgentTurn } from '../../src/agent-execution/core/domain/agent-trace.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getRedoRequests } from '../../src/change-requests/core/ports/RedoRequests.port.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };
const HEALTH = { 'x-health-token': 'test-health-token' };

function turn(index: number): PersistableAgentTurn {
  return {
    index,
    textBytes: 0,
    toolCalls: [{ toolUseId: `t${String(index)}`, name: 'Edit', input: { bytes: 10 } }],
    startedAt: '2026-06-29T00:00:00.000Z',
    endedAt: '2026-06-29T00:00:01.000Z',
    flags: [],
  };
}

// Made through the service: the create route is gone (stage 2, chunk 4f).
async function createCr(): Promise<string> {
  const cr = await getChangeRequestService().create(
    { repositoryId: TEST_IDS.repositoryId, title: 'Trace me', requirements: '# x\n' },
    auth['x-test-user'],
  );
  return cr.id;
}

describe('/api/debug/agent-trace (G1/G7)', () => {
  let harness: TestHarness;
  let crId: string;

  beforeEach(async () => {
    harness = buildTestApp();
    crId = await createCr();
    await harness.agentTraces.recordTurns({
      agentSessionId: 'sess-1',
      activityRecordId: 'act-1',
      changeRequestId: crId,
      correlationId: 'corr-1',
      turns: [turn(1), turn(2)],
    });
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('401s without the health token (machine-secret gate, before Auth0)', async () => {
    const res = await request(harness.app).get(`/api/debug/agent-trace/${crId}/turns`);
    expect(res.status).toBe(401);
  });

  it('returns the CR turns with the resolved tenant when authorized', async () => {
    const res = await request(harness.app).get(`/api/debug/agent-trace/${crId}/turns`).set(HEALTH);
    expect(res.status).toBe(200);
    expect(res.body.data.tenant.clientId).toBe(TEST_IDS.clientId);
    expect(res.body.data.turns).toHaveLength(2);
  });

  it('403s when the tenant filter excludes the CR client', async () => {
    const res = await request(harness.app)
      .get(`/api/debug/agent-trace/${crId}/turns`)
      .set({ ...HEALTH, 'x-tenant-scope': '00000000-0000-4000-8000-0000000000ff' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('TENANT_FORBIDDEN');
  });

  it('allows the read when the tenant filter includes the CR client', async () => {
    const res = await request(harness.app)
      .get(`/api/debug/agent-trace/${crId}/turns`)
      .set({ ...HEALTH, 'x-tenant-scope': TEST_IDS.clientId });
    expect(res.status).toBe(200);
  });

  it('404s for an unknown CR', async () => {
    const res = await request(harness.app)
      .get('/api/debug/agent-trace/00000000-0000-4000-8000-0000000000aa/turns')
      .set(HEALTH);
    expect(res.status).toBe(404);
  });

  it('exports the full trace bundle (audited action=export)', async () => {
    const res = await request(harness.app).get(`/api/debug/agent-trace/${crId}/export`).set(HEALTH);
    expect(res.status).toBe(200);
    expect(res.body.data.changeRequestId).toBe(crId);
    expect(res.body.data.turns).toHaveLength(2);
  });
});

// The CR page's Transcript tab reads tool calls behind the user's login, not
// the health token — and gets only what it needs.
describe('/api/change-requests/:id/activities/:activityRecordId/tool-calls', () => {
  let harness: TestHarness;
  let crId: string;

  beforeEach(async () => {
    harness = buildTestApp();
    crId = await createCr();
    await harness.agentTraces.recordTurns({
      agentSessionId: 'sess-1',
      activityRecordId: 'act-1',
      changeRequestId: crId,
      correlationId: 'corr-1',
      turns: [
        {
          ...turn(1),
          text: 'I read the README.',
          toolCalls: [
            {
              toolUseId: 't1',
              name: 'read',
              input: { file_path: { basename: 'README.md', bytes: 24 } },
              resultSummary: 'file contents',
              isError: true,
            },
          ],
        },
      ],
    });
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('answers the logged-in user with the calls, and nothing else of the turn', async () => {
    const res = await request(harness.app)
      .get(`/api/change-requests/${crId}/activities/act-1/tool-calls`)
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.turns).toEqual([
      {
        agentSessionId: 'sess-1',
        turnIndex: 1,
        startedAt: '2026-06-29T00:00:00.000Z',
        toolCalls: [
          {
            name: 'read',
            input: { file_path: { basename: 'README.md', bytes: 24 } },
            isError: true,
          },
        ],
      },
    ]);
  });

  it('reads an attempt a redo cleared as no turns, and an attempt it kept with its turns', async () => {
    for (const id of ['act-1', 'act-kept'])
      harness.store.activityRecords.set(id, {
        id,
        changeRequestId: crId,
        phaseId: null,
        activityType: 'solution_architect',
        status: 'success',
        inputData: null,
      } as never);
    await harness.agentTraces.recordTurns({
      agentSessionId: 'sess-kept',
      activityRecordId: 'act-kept',
      changeRequestId: crId,
      correlationId: 'corr-1',
      turns: [turn(1)],
    });
    const redo = await getRedoRequests().create({
      changeRequestId: crId,
      stepIndex: 2,
      phaseId: null,
      stepKey: 'default-cr-2--',
      label: 'Solution design',
      instructions: null,
      updateBase: false,
      replaces: { steps: [] },
      requestedBy: 'tester',
    });
    await getRedoRequests().stamp(redo.id, {
      appliedAt: new Date(),
      outcome: 'applied',
      clear: { prefixes: ['default-cr-2'], recordIds: ['act-1'] },
    });
    const read = (id: string) =>
      request(harness.app)
        .get(`/api/change-requests/${crId}/activities/${id}/tool-calls`)
        .set(auth);
    expect((await read('act-1')).body.data.turns).toEqual([]);
    expect((await read('act-kept')).body.data.turns).toHaveLength(1);
  });

  it('reads an activity of another CR as no turns', async () => {
    const other = await createCr();
    const res = await request(harness.app)
      .get(`/api/change-requests/${other}/activities/act-1/tool-calls`)
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.turns).toEqual([]);
  });
});
