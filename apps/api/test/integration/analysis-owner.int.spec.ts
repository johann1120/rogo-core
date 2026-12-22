// An analysis no customer owns is read by no customer (_plans/tech-debt-from-retros/
// top-improvements-tool.md, 2.5): a System of the first record's customer is refused on
// `run_answer` and on `GET /api/runs/questions/:id`, and so is a person whose conversation is
// pinned to that customer; a person with no customer pinned (the operator) reads it. The route
// holds Systems to their customer; a person on the web is not held to one there, for any analysis.

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { botTools } from '../../src/run-insights/features/bot-tools/tools.js';
import type { PersonViaConversation, SystemActor } from '../../src/shared/core/domain/actor.js';
import { writeFixtureRecord } from '../_helpers/run-records.js';
import {
  type RetrospectivesRig,
  resetRetrospectivesRig,
  retrospectivesRig,
} from '../_helpers/run-retrospectives.js';
import { SEES_ALL } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const OTHER_CUSTOMER = '00000000-0000-4000-8000-00000000bb01';

describe('an analysis no customer owns, read', () => {
  let h: TestHarness;
  let rig: RetrospectivesRig;
  let customerId: string;
  let analysisId: string;

  const runAnswer = (caller: SystemActor | PersonViaConversation) => {
    const tool = botTools().find((t) => t.name === 'run_answer');
    if (tool === undefined) throw new Error('run_answer');
    return tool.run(caller, { analysisId }, SEES_ALL);
  };

  beforeEach(async () => {
    h = buildTestApp();
    const [customer] = h.store.customers.values();
    if (customer === undefined) throw new Error('the harness seeds a customer');
    customerId = customer.id;
    await h.systems.add({
      name: 'Analyst',
      auth0ClientId: 'analyst-client',
      customerId,
      createdBy: 'ops',
    });
    rig = retrospectivesRig();
    const { recordId: first } = await writeFixtureRecord(rig.records, {
      customerId,
      repositoryId: TEST_IDS.repositoryId,
      attempts: [{ id: 'a1', activityType: 'developer' }],
    });
    const { recordId: second } = await writeFixtureRecord(rig.records, {
      customerId: OTHER_CUSTOMER,
      repositoryId: 'repo-other',
      attempts: [{ id: 'b1', activityType: 'developer' }],
    });
    const asked = await rig.analysis.ask(
      { recordIds: [first, second] },
      'Top improvements?',
      { kind: 'service', name: 'improvement-suggestions' },
      { owner: 'none' },
    );
    analysisId = asked.id;
  });

  afterEach(() => {
    resetRetrospectivesRig();
    resetAllPorts();
  });

  it('refuses a System of the first record’s customer on run_answer and the route', async () => {
    const system: SystemActor = {
      kind: 'system',
      systemId: randomUUID(),
      name: 'Analyst',
      customerId,
    };
    await expect(runAnswer(system)).rejects.toMatchObject({ code: 'OUTSIDE_CUSTOMER' });
    const res = await request(h.app)
      .get(`/api/runs/questions/${analysisId}`)
      .set('x-test-user', 'analyst-client@clients');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('OUTSIDE_CUSTOMER');
  });

  it('refuses a person pinned to that customer, and answers the operator', async () => {
    const pinned: PersonViaConversation = {
      kind: 'person_via_model',
      way: 'conversation',
      sub: 'ada@example.com',
      conversationId: randomUUID(),
      model: null,
      customerId,
    };
    await expect(runAnswer(pinned)).rejects.toMatchObject({ code: 'OUTSIDE_CUSTOMER' });
    const operator = await runAnswer({ ...pinned, customerId: null });
    expect(operator).toMatchObject({ id: analysisId, state: 'queued' });
  });
});
