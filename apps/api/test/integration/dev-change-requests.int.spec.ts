// `POST /api/dev/change-requests` (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4c): a CR made the way change request intake makes one, for the test
// harnesses and dev — with the Null intake's result by default or the one
// given, the agents pinned at its scope, and started when asked.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { nullRequestIntakePayload } from '../../src/change-requests/core/activities/request-intake/null-payload.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };

describe('POST /api/dev/change-requests', () => {
  let harness: TestHarness;

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  function intakeRecordOf(crId: string) {
    return [...harness.store.activityRecords.values()].find(
      (r) => r.changeRequestId === crId && r.activityType === 'request_intake',
    );
  }

  it("makes a draft with the Null intake's minimal result when none is given", async () => {
    const res = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
      repositoryId: TEST_IDS.repositoryId,
      title: 'A small change',
      requirements: 'r',
    });

    expect(res.status).toBe(201);
    const id = res.body.data.id as string;
    expect(res.body.data.status).toBe('draft');
    expect(res.body.data.featureBranchName).toBeNull();
    expect(res.body.workflowId).toBeUndefined();
    expect(intakeRecordOf(id)?.outputData?.['submitted']).toEqual(
      nullRequestIntakePayload('minimal'),
    );
    expect(harness.store.changeRequests.get(id)?.originKey).toMatch(/^dev:[0-9a-f-]+:C1$/);
  });

  it('records the intake result it is given, and its classification on the CR', async () => {
    const result = {
      ...nullRequestIntakePayload('minimal'),
      request: { restated: ['A defect in login.'], kind: 'bug' as const },
      areas: [
        {
          area: 'auth',
          role: 'primary' as const,
          status: 'existing' as const,
          reason: 'login lives there',
        },
      ],
    };
    const res = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Login fails',
      requirements: 'r',
      intakeResult: result,
    });

    expect(res.status).toBe(201);
    const id = res.body.data.id as string;
    expect(intakeRecordOf(id)?.outputData?.['payload']).toEqual(result);
    const cr = harness.store.changeRequests.get(id);
    expect(cr?.kind).toBe('bug');
    expect(cr?.metadata?.['areas']).toEqual(result.areas);
  });

  it('pins the agents it is given at the CR scope, and starts it when asked', async () => {
    const res = await request(harness.app)
      .post('/api/dev/change-requests')
      .set(auth)
      .send({
        repositoryId: TEST_IDS.repositoryId,
        title: 'Start me',
        requirements: 'r',
        assignments: [{ activityType: 'design_triage', agentId: TEST_IDS.nullAgentId }],
        start: true,
      });

    expect(res.status).toBe(201);
    const id = res.body.data.id as string;
    expect(res.body.workflowId).toBe(`cr-${id}`);
    expect(harness.store.startedWorkflows.has(`cr-${id}`)).toBe(true);
    expect(harness.store.changeRequests.get(id)?.featureBranchName).not.toBeNull();
    expect(
      [...harness.store.activityAgents.values()].filter((a) => a.changeRequestId === id),
    ).toMatchObject([{ activityType: 'design_triage', scopeLevel: 'change_request' }]);
  });

  it('422 for an intake result nothing after intake could read, and makes nothing', async () => {
    const res = await request(harness.app)
      .post('/api/dev/change-requests')
      .set(auth)
      .send({
        repositoryId: TEST_IDS.repositoryId,
        title: 'Broken',
        requirements: 'r',
        intakeResult: { request: { restated: [] } },
      });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('INVALID_INTAKE_RESULT');
    expect(harness.store.changeRequests.size).toBe(0);
  });
});
