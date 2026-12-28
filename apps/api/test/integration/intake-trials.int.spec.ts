import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const { clientId, customerId, projectId } = TEST_IDS;
const ADA = { 'x-test-user': 'ada@example.com' };

const TRIED = [
  {
    path: 'repository/src/export.test.ts',
    content: 'it("exports every event", () => {});\n',
    at: '2026-12-26T10:00:00.000Z',
    results: [
      {
        check: 'unit-tests',
        state: 'failed',
        output: 'expected 3 events, got 2',
        at: '2026-12-26T10:01:00.000Z',
      },
    ],
  },
  {
    path: 'repository/src/export.ts',
    content: 'export const ALL = true;\n',
    at: '2026-12-26T10:02:00.000Z',
    results: [],
  },
];

describe('what an intake tried, on its page', () => {
  let h: TestHarness;

  beforeEach(() => {
    h = buildTestApp();
  });

  afterEach(async () => {
    await h.intake.launcher.settled();
    resetAllPorts();
  });

  const submitted = async () => {
    const item = await request(h.app)
      .post('/api/work-items')
      .set(ADA)
      .send({
        clientId,
        customerId,
        kind: 'request',
        title: 'Audit export',
        description: 'Export the audit trail for an auditor.',
        acceptanceCriteria: 'The export has every event',
        projectIds: [projectId],
      });
    expect(item.status, JSON.stringify(item.body)).toBe(201);
    const res = await request(h.app)
      .post('/api/dev/cr-intake/intakes')
      .set(ADA)
      .send({
        customerId,
        workItemId: (item.body.data as { id: string }).id,
        stepParameters: { nullScenario: 'one_cr' },
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await h.intake.launcher.settled();
    return (res.body.data as { id: string }).id;
  };

  const read = async (id: string) => {
    const res = await request(h.app)
      .get(`/api/cr-intake/intakes/${id}`)
      .query({ customerId })
      .set(ADA);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as Record<string, unknown>;
  };

  it('counts only refusals since the last accepted proposal', async () => {
    const id = await submitted();
    const draft = {
      shape: 'structured_draft',
      contractId: 'cr_intake@1',
      toolCalls: [],
      rejections: [{ kind: 'gate' }, { kind: 'schema' }],
    };
    await h.intake.store.mergeEngineDraft(id, draft);
    expect((await read(id))['refusedSubmits']).toBe(2);
    await h.intake.store.mergeEngineDraft(id, {
      toolCalls: [{ tool: 'submit_proposal', input: {} }],
    });
    expect((await read(id))['refusedSubmits']).toBe(0);
    await h.intake.store.mergeEngineDraft(id, {
      rejections: [...draft.rejections, { kind: 'gate', acceptedSubmitsBefore: 1 }],
    });
    expect((await read(id))['refusedSubmits']).toBe(1);
  });

  it('carries the trials kept on the intake’s draft, every result included', async () => {
    const id = await submitted();
    await h.intake.store.mergeEngineDraft(id, { experiments: TRIED });

    expect((await read(id))['tried']).toEqual(TRIED);
  });

  it('leaves the field out for an intake that tried nothing, or whose draft holds no list', async () => {
    const id = await submitted();
    expect(await read(id)).not.toHaveProperty('tried');

    await h.intake.store.mergeEngineDraft(id, { experiments: 'none' });
    expect(await read(id)).not.toHaveProperty('tried');
  });
});
