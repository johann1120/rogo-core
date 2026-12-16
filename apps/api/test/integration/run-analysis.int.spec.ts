// A question about a CR's run over HTTP (_plans/cr-retro/run-analysis-service.md, 8.1), against
// the fakes: the CR customer's System asks and polls the answer; another customer's System is
// refused on both routes; the answer stays readable after its CR is gone, because the System
// check reads the analysis's customer, not the CR's.

import pino from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CheckRegistry } from '../../src/run-insights/core/run-analysis/checks/rule-check.js';
import { defaultAnalysisKinds } from '../../src/run-insights/core/run-analysis/kinds/index.js';
import { InMemoryAnalysisStore } from '../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import {
  RunAnalysisService,
  registerRunAnalysisService,
  resetRunAnalysisService,
} from '../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import { InMemoryRunRecordStore } from '../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { writeFixtureRecord } from '../_helpers/run-records.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const OTHER_CUSTOMER = '00000000-0000-4000-8000-00000000bb01';
const SYSTEM = { 'x-test-user': 'pm-client@clients' };
const OTHER_SYSTEM = { 'x-test-user': 'pm-other@clients' };

function idOf(res: request.Response): string {
  return (res.body as { data: { id: string } }).data.id;
}

function first<T>(values: Iterable<T>): T {
  const [value] = values;
  if (value === undefined) throw new Error('the harness seeds one of each');
  return value;
}

describe('a question about a run, asked by a System', () => {
  let h: TestHarness;
  let crId: string;
  let customerId: string;
  let launched: string[];

  // A System names its own customer, as on every route it may call.
  const ask = (who = SYSTEM) =>
    request(h.app)
      .post(`/api/runs/${crId}/questions`)
      .set(who)
      .send({
        customerId: who === SYSTEM ? customerId : OTHER_CUSTOMER,
        question: 'Why was the developer sent back?',
        as: 'final',
      });
  const answer = (id: string, who = SYSTEM) =>
    request(h.app).get(`/api/runs/questions/${id}`).set(who);

  beforeEach(async () => {
    h = buildTestApp();
    customerId = first(h.store.customers.values()).id;
    await h.systems.add({
      name: 'Postmortems',
      auth0ClientId: 'pm-client',
      customerId,
      createdBy: 'ops@example.com',
    });
    await h.systems.add({
      name: 'Postmortems',
      auth0ClientId: 'pm-other',
      customerId: OTHER_CUSTOMER,
      createdBy: 'ops@example.com',
    });
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
      'tester',
    );
    crId = cr.id;

    const records = new InMemoryRunRecordStore();
    const analyses = new InMemoryAnalysisStore();
    await writeFixtureRecord(records, {
      crId,
      customerId,
      attempts: [{ id: 'a1', activityType: 'developer' }],
    });
    launched = [];
    registerRunAnalysisService(
      new RunAnalysisService({
        reader: records,
        catalog: records,
        snapshots: { snapshot: () => Promise.resolve(null) },
        analyses,
        findings: analyses,
        checks: new CheckRegistry(),
        launcher: {
          launch: (id) => {
            launched.push(id);
            return Promise.resolve();
          },
        },
        kinds: defaultAnalysisKinds(),
        logger: pino({ level: 'silent' }),
      }),
    );
  });

  afterEach(() => {
    resetRunAnalysisService();
    resetAllPorts();
  });

  it("is taken from the CR customer's System and its answer polled", async () => {
    const asked = await ask();
    expect(asked.status).toBe(202);
    expect(asked.body.data).toMatchObject({ state: 'queued', changeRequestId: crId });
    expect(launched).toEqual([idOf(asked)]);

    const polled = await answer(idOf(asked));
    expect(polled.status).toBe(200);
    expect(polled.body.data).toMatchObject({ id: idOf(asked), state: 'queued' });
  });

  it("is refused to another customer's System, asking or reading", async () => {
    const refused = await ask(OTHER_SYSTEM);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('OUTSIDE_CUSTOMER');
    expect(launched).toEqual([]);

    const asked = await ask();
    const read = await answer(idOf(asked), OTHER_SYSTEM);
    expect(read.status).toBe(403);
    expect(read.body.error.code).toBe('OUTSIDE_CUSTOMER');
  });

  it('stays readable after its CR is deleted', async () => {
    const asked = await ask();
    h.store.changeRequests.delete(crId);
    const read = await answer(idOf(asked));
    expect(read.status).toBe(200);
    expect(read.body.data).toMatchObject({ id: idOf(asked), changeRequestId: crId });
    expect((await answer(idOf(asked), OTHER_SYSTEM)).status).toBe(403);
  });
});
