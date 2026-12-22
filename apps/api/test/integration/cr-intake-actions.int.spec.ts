// Change request intake through `IntakeActions` (_plans/change-request-agent-interface.md, 4.8),
// the port the agent interface's intake tools call, against the fakes: the same operations the
// routes call, each checking first that the intake is the customer's.
// - a headless intake started, read (its facts: status, versions, the waiting batch) and approved;
// - another customer's intake is not found, for a read and for an act;
// - intake's refusals leave as `IntakeActionError` with the route's code and status: a second
//   open intake (INTAKE_OPEN), no batch waiting, a proceed one closed, a headless one resumed;
// - a hosted one: a batch answered, a message, a parked turn resumed by someone, cancel.

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  getIntakeActions,
  IntakeActionError,
} from '../../src/change-requests/core/ports/IntakeActions.port.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const { clientId, customerId, projectId, repositoryId } = TEST_IDS;
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const OPS = 'system:ops';

// The refusal an act ends in, as its code and status.
async function refusal(act: Promise<unknown>): Promise<{ code: string; status: number }> {
  const error = await act.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(IntakeActionError);
  const { code, status } = error as IntakeActionError;
  return { code, status };
}

describe('IntakeActions — the agent interface’s intake operations (4.8)', () => {
  let h: TestHarness;

  const createWorkItem = async () => {
    const res = await request(h.app)
      .post('/api/work-items')
      .send({
        clientId,
        customerId,
        kind: 'request',
        title: 'Show the VAT number on invoices',
        description: "Every invoice shows the customer's VAT number.",
        acceptanceCriteria: 'The invoice shows the VAT number\nNo VAT number, none shown',
        projectIds: [projectId],
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data as { id: string };
  };

  beforeEach(() => {
    h = buildTestApp();
  });

  afterEach(async () => {
    await h.intake.launcher.settled();
    resetAllPorts();
  });

  it('starts a headless intake, reads its facts, and approves the version submitted', async () => {
    const item = await createWorkItem();
    const actions = getIntakeActions();
    const started = await actions.start(customerId, item.id, OPS);
    expect(started).toMatchObject({
      customerId,
      workItemId: item.id,
      number: 1,
      mode: 'headless',
      purpose: 'shape',
      waiting: [],
    });
    await h.intake.launcher.settled();

    const facts = await actions.read(started.id, customerId);
    expect(facts).toMatchObject({
      status: 'submitted',
      verdict: 'proceed',
      submittedVersion: 1,
      latestVersion: 1,
      waiting: [],
    });
    expect(await actions.behind(started.id, customerId)).toEqual([{ repositoryId, commits: 0 }]);

    const created = await actions.approve(started.id, customerId, { version: 1 }, OPS);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ key: 'C1' });
    expect((await actions.read(started.id, customerId)).status).toBe('approved');
  });

  it('reads what a review shows: each question with what it affects, comments by anchor and time, the stored decisions', async () => {
    const item = await createWorkItem();
    const actions = getIntakeActions();
    const { id } = await actions.start(customerId, item.id, OPS);
    await h.intake.launcher.settled();
    await h.intake.store.upsertQuestions(id, [
      {
        id: 'Q1',
        batch: 1,
        question: 'Which invoices?',
        why: 'It sets the scope.',
        affects: ['C1.scope'],
        options: [
          { id: 'a', label: 'All', detail: 'Every invoice' },
          { id: 'b', label: 'PDF', detail: 'Only PDF' },
        ],
        level: 'product',
      },
    ]);
    await h.intake.store.addComment(id, { anchor: 'C1.scope', text: 'Only PDF.', by: OPS });
    await h.intake.store.upsertDecisions(id, [
      { id: 'D9', decision: 'Which format', chosen: 'PDF', reason: 'Asked for', source: 'owner' },
    ]);

    const [question] = await actions.questions(id, customerId);
    expect(question).toMatchObject({ id: 'Q1', batch: 1, affects: ['C1.scope'] });
    expect(await actions.comments(id, customerId)).toEqual([
      { anchor: 'C1.scope', createdAt: expect.any(String) },
    ]);
    expect(await actions.decisions(id, customerId)).toContainEqual({
      id: 'D9',
      decision: 'Which format',
      chosen: 'PDF',
      reason: 'Asked for',
      source: 'owner',
    });
    const other = randomUUID();
    expect(await refusal(actions.comments(id, other))).toEqual({
      code: 'INTAKE_NOT_FOUND',
      status: 404,
    });
    expect(await refusal(actions.decisions(id, other))).toEqual({
      code: 'INTAKE_NOT_FOUND',
      status: 404,
    });
  });

  it("finds nothing of another customer's, for a read or an act", async () => {
    const item = await createWorkItem();
    const actions = getIntakeActions();
    const { id } = await actions.start(customerId, item.id, OPS);
    const other = randomUUID();
    expect(await refusal(actions.read(id, other))).toEqual({
      code: 'INTAKE_NOT_FOUND',
      status: 404,
    });
    expect(await refusal(actions.cancel(id, other, OPS))).toEqual({
      code: 'INTAKE_NOT_FOUND',
      status: 404,
    });
    await h.intake.launcher.settled();
    expect((await actions.read(id, customerId)).status).toBe('submitted');
  });

  it('publishes intake’s refusals with the route’s code and status', async () => {
    const item = await createWorkItem();
    const actions = getIntakeActions();
    const { id } = await actions.start(customerId, item.id, OPS);
    expect(await refusal(actions.start(customerId, item.id, OPS))).toEqual({
      code: 'INTAKE_OPEN',
      status: 409,
    });
    await h.intake.launcher.settled();
    expect(
      await refusal(actions.answer(id, customerId, [{ questionId: 'Q1', text: 'yes' }], OPS)),
    ).toEqual({ code: 'NO_BATCH_WAITING', status: 409 });
    expect(await refusal(actions.skip(id, customerId, 'later', OPS))).toEqual({
      code: 'NO_BATCH_WAITING',
      status: 409,
    });
    expect(await refusal(actions.close(id, customerId, OPS))).toEqual({
      code: 'IS_PROCEED',
      status: 409,
    });
    expect(await refusal(actions.resume(id, customerId, OPS))).toEqual({
      code: 'NOT_HOSTED',
      status: 409,
    });
    expect(await refusal(actions.approve(id, customerId, { version: 2 }, OPS))).toEqual({
      code: 'STALE',
      status: 409,
    });
    await actions.cancel(id, customerId, OPS);
    expect((await actions.read(id, customerId)).status).toBe('cancelled');
  });

  it('a hosted intake: a message, a parked turn resumed by someone, then cancelled', async () => {
    const item = await createWorkItem();
    const res = await request(h.app)
      .post('/api/dev/cr-intake/intakes')
      .send({
        customerId,
        workItemId: item.id,
        assignments: [
          { activityType: 'cr_intake', agentId: HOSTED_AGENT },
          { activityType: 'design_triage', agentId: TEST_IDS.nullAgentId },
        ],
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const id = res.body.data.id as string;
    const key = `cr-intake:${id}`;
    const actions = getIntakeActions();
    expect(await actions.read(id, customerId)).toMatchObject({
      mode: 'auto_session',
      latestVersion: null,
    });

    await actions.message(id, customerId, 'Only the PDF invoice.', OPS);
    expect(
      (await h.intake.store.comments(id)).map((c) => ({ anchor: c.anchor, by: c.by })),
    ).toEqual([{ anchor: 'message', by: OPS }]);

    await h.intake.sessions.park(key, 'idle');
    await actions.resume(id, customerId, OPS);
    expect(h.intake.sessions.lastOpen(key).params.initialPrompt).toContain('The person is back');

    await actions.cancel(id, customerId, OPS);
    expect(h.intake.sessions.closed).toContain(key);
    expect((await actions.read(id, customerId)).status).toBe('cancelled');
  });
});
