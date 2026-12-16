// A headless intake runs again on every write, and says whether anything runs
// (_plans/intake-reruns-and-ask-about-intake.md, Phases 1–2), against the fakes on the Null agent:
//
//   1.3 a message on a headless intake launches a run after its echo — never on a failed echo,
//       once for a retried localId; a hosted intake's message is told to its session, as before
//   1.1/1.2/1.4 the run is told what the owner wrote (`followUp`) and its last submitted proposal
//   1.5 a write that lands during a run is taken in by one more pass; out of time, it fails saying so
//   1.7 an approve after an owner write the submitted version never saw is refused (OWNER_WROTE)
//   2.1/2.2 the intake's read carries its run; 2.4 "Run the analyst again"

import { type Connection, WorkflowNotFoundError } from '@temporalio/client';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSessionHost } from '../../src/agent-execution/core/ports/SessionHost.port.js';
import {
  MIN_PASS_BUDGET_MS,
  runHeadlessIntake,
  WROTE_DURING_RUN,
} from '../../src/change-requests/core/cr-intake/headless-run.js';
import {
  type IntakeRunLiveness,
  registerIntakeRunState,
  resetIntakeRunState,
} from '../../src/change-requests/core/cr-intake/ports/IntakeRunState.port.js';
import { getFeatureHeadlessRuns } from '../../src/change-requests/core/ports/FeatureHeadlessRuns.port.js';
import { headlessIntakeWorkflowId } from '../../src/change-requests/infrastructure/temporal/cr-intake/TemporalHeadlessIntakeLauncher.js';
import {
  type IntakeRunClient,
  TemporalIntakeRunState,
} from '../../src/change-requests/infrastructure/temporal/cr-intake/TemporalIntakeRunState.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const { clientId, customerId, projectId } = TEST_IDS;
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const ADA = { 'x-test-user': 'ada@example.com' };

const fakeRunState = (state: IntakeRunLiveness) => {
  const stop = vi.fn(() => Promise.resolve());
  registerIntakeRunState({ liveness: () => Promise.resolve(state), stop });
  return stop;
};

// The prompts each headless pass is opened with, from here on.
const watchPrompts = (): (() => string[]) => {
  const spy = vi.spyOn(getFeatureHeadlessRuns(), 'open');
  return () => spy.mock.calls.map(([input]) => input.prompt);
};

describe('headless intake reruns', () => {
  let h: TestHarness;

  beforeEach(() => {
    h = buildTestApp();
  });

  afterEach(async () => {
    await h.intake.launcher.settled();
    resetIntakeRunState();
    resetAllPorts();
    vi.restoreAllMocks();
  });

  const createWorkItem = async () => {
    const res = await request(h.app)
      .post('/api/work-items')
      .set(ADA)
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

  // A headless intake on the Null agent, run to `submitted`.
  const submitted = async () => {
    const item = await createWorkItem();
    const res = await request(h.app)
      .post('/api/cr-intake/intakes')
      .set(ADA)
      .send({ customerId, workItemId: item.id });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await h.intake.launcher.settled();
    const id = (res.body.data as { id: string }).id;
    expect((await h.intake.store.get(id))?.status).toBe('submitted');
    return id;
  };

  const message = (id: string, body: Record<string, unknown>) =>
    request(h.app).post(`/api/conversations/${id}/messages`).set(ADA).send(body);

  describe('1.3 a write runs the analyst again', () => {
    it('a message on a submitted headless intake launches one run told what the owner wrote', async () => {
      const id = await submitted();
      const prompts = watchPrompts();
      const sent = await message(id, { text: 'Keep it to the PDF invoice.', localId: 'l-1' });
      expect(sent.status, JSON.stringify(sent.body)).toBe(202);
      expect(sent.body.data).toEqual({ outcome: 'stored' });
      expect(h.intake.launcher.launched.slice(1)).toEqual([
        {
          intakeId: id,
          agentId: TEST_IDS.nullAgentId,
          followUp: 'The owner wrote: "Keep it to the PDF invoice."',
        },
      ]);
      await h.intake.launcher.settled();
      const after = await h.intake.store.get(id);
      expect(after).toMatchObject({ status: 'submitted', submittedVersion: 2 });
      // 1.2: the last submitted proposal and the follow-up are in the rerun's first prompt.
      const [first] = prompts();
      expect(first).toContain('## Your last submitted proposal (version 1)');
      expect(first).toContain('## Since your last submission');
      expect(first).toContain('Keep it to the PDF invoice.');
    });

    it('a retried localId is a duplicate and launches once', async () => {
      const id = await submitted();
      await message(id, { text: 'Only the PDF.', localId: 'l-1' });
      const retry = await message(id, { text: 'Only the PDF.', localId: 'l-1' });
      expect(retry.body.data).toEqual({ outcome: 'duplicate' });
      expect(h.intake.launcher.launched).toHaveLength(2);
    });

    it('a message whose echo failed launches nothing', async () => {
      const id = await submitted();
      vi.spyOn(getSessionHost(), 'emit').mockRejectedValueOnce(new Error('log down'));
      const sent = await message(id, { text: 'Only the PDF.' });
      expect(sent.status).toBe(503);
      expect(sent.body.error?.code ?? sent.body.code).toBe('ECHO_FAILED');
      expect(h.intake.launcher.launched).toHaveLength(1);
    });

    it('a launch the system refuses is logged, and the message is kept', async () => {
      const id = await submitted();
      vi.spyOn(h.intake.launcher, 'launch').mockRejectedValueOnce(new Error('system down'));
      const sent = await message(id, { text: 'Only the PDF.' });
      expect(sent.status, JSON.stringify(sent.body)).toBe(202);
      const comments = await h.intake.store.comments(id);
      expect(comments.map((c) => c.text)).toContain('Only the PDF.');
    });

    it('a hosted intake is told the message in its session and launches nothing', async () => {
      const item = await createWorkItem();
      const res = await request(h.app)
        .post('/api/dev/cr-intake/intakes')
        .set(ADA)
        .send({
          customerId,
          workItemId: item.id,
          assignments: [{ activityType: 'cr_intake', agentId: HOSTED_AGENT }],
        });
      const id = (res.body.data as { id: string }).id;
      await message(id, { text: 'Only the PDF.' });
      expect(h.intake.launcher.launched).toEqual([]);
      expect(h.intake.sessions.sent.map((m) => m.text)).toContain(
        'The owner wrote: "Only the PDF."',
      );
    });
  });

  describe('1.5 a write during a run', () => {
    it('is taken in by one more pass, told what landed meanwhile', async () => {
      const id = await submitted();
      const runs = getFeatureHeadlessRuns();
      const open = runs.open.bind(runs);
      const spy = vi.spyOn(runs, 'open');
      spy.mockImplementationOnce(async (input) => {
        // The owner writes while the first pass works.
        await h.intake.store.addComment(id, {
          anchor: 'message',
          text: 'Credit notes too.',
          by: 'ada',
        });
        return open(input);
      });
      await message(id, { text: 'Only the PDF.' });
      await h.intake.launcher.settled();
      expect(h.intake.launcher.results.at(-1)).toEqual({ status: 'submitted' });
      expect(spy).toHaveBeenCalledTimes(2);
      const [, second] = spy.mock.calls.map(([input]) => input.prompt);
      expect(second).toContain('Credit notes too.');
      const after = await h.intake.store.get(id);
      // v2 was submitted against a revision the owner had moved past: kept, never `submitted`;
      // v3, the second pass's, is.
      expect(after).toMatchObject({ status: 'submitted', submittedVersion: 3 });
      expect((await h.intake.store.proposalAt(id, 2))?.consumedRevision).toBe(1);
      expect((await h.intake.store.proposalAt(id, 3))?.consumedRevision).toBe(2);
    });

    it('out of time for another pass, the run fails saying run it again', async () => {
      const id = await submitted();
      await h.intake.store.setStatus(id, 'drafting');
      const runs = getFeatureHeadlessRuns();
      const open = runs.open.bind(runs);
      let clock = 0;
      vi.spyOn(runs, 'open').mockImplementationOnce(async (input) => {
        await h.intake.store.addComment(id, { anchor: 'message', text: 'Late.', by: 'ada' });
        clock = 45 * 60_000 - MIN_PASS_BUDGET_MS + 1;
        return open(input);
      });
      const result = await runHeadlessIntake(
        { intakeId: id, agentId: TEST_IDS.nullAgentId, startToCloseTimeoutMs: 45 * 60_000 },
        () => clock,
      );
      expect(result).toEqual({ status: 'failed', message: WROTE_DURING_RUN });
      expect(await h.intake.store.get(id)).toMatchObject({
        status: 'failed',
        failureReason: WROTE_DURING_RUN,
      });
    });
  });

  describe('1.7 the approval guard', () => {
    it('an approve after an owner write the submitted version never saw is refused', async () => {
      const id = await submitted();
      // The write lands between the submit and the next pass: the store has it, status unmoved.
      await h.intake.store.addComment(id, { anchor: 'message', text: 'Wait.', by: 'ada' });
      const res = await request(h.app)
        .post(`/api/cr-intake/intakes/${id}/approve`)
        .set(ADA)
        .send({ customerId, version: 1 });
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(JSON.stringify(res.body)).toContain('OWNER_WROTE');
      expect((await h.intake.store.get(id))?.status).toBe('submitted');
    });

    it('with no owner write since, the approve goes through', async () => {
      const id = await submitted();
      const res = await request(h.app)
        .post(`/api/cr-intake/intakes/${id}/approve`)
        .set(ADA)
        .send({ customerId, version: 1 });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    });
  });

  describe('2.1–2.4 the run, and running it again', () => {
    it("the intake's read carries its run", async () => {
      const id = await submitted();
      fakeRunState('closed');
      const res = await request(h.app).get(`/api/cr-intake/intakes/${id}?customerId=${customerId}`);
      expect(res.body.data.intake.run).toEqual({
        live: false,
        state: 'closed',
        lastOutcome: 'submitted',
        lastFailure: null,
      });
    });

    it('a failed intake runs again: claimed back to drafting, its failure cleared', async () => {
      const id = await submitted();
      await h.intake.store.setStatus(id, 'failed', { failureReason: 'worker lost' });
      fakeRunState('closed');
      const res = await request(h.app)
        .post(`/api/cr-intake/intakes/${id}/rerun`)
        .set(ADA)
        .send({ customerId });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data).toMatchObject({ status: 'drafting', failureReason: null });
      expect(h.intake.launcher.launched.at(-1)).toEqual({
        intakeId: id,
        agentId: TEST_IDS.nullAgentId,
      });
      await h.intake.launcher.settled();
      expect(await h.intake.store.get(id)).toMatchObject({
        status: 'submitted',
        submittedVersion: 2,
      });
    });

    it('a rerun carries what the owner wrote since the last submission', async () => {
      const id = await submitted();
      await h.intake.store.addComment(id, { anchor: 'message', text: 'PDF only.', by: 'ada' });
      await h.intake.store.setStatus(id, 'drafting');
      fakeRunState('closed');
      await request(h.app).post(`/api/cr-intake/intakes/${id}/rerun`).set(ADA).send({ customerId });
      expect(h.intake.launcher.launched.at(-1)).toEqual({
        intakeId: id,
        agentId: TEST_IDS.nullAgentId,
        followUp: '- "PDF only."',
      });
    });

    it('refuses while a run is live, and for an intake that is not drafting, reading or failed', async () => {
      const id = await submitted();
      fakeRunState('closed');
      const notNow = await request(h.app)
        .post(`/api/cr-intake/intakes/${id}/rerun`)
        .set(ADA)
        .send({ customerId });
      expect(notNow.status).toBe(409);
      expect(JSON.stringify(notNow.body)).toContain('NOT_RERUNNABLE');
      await h.intake.store.setStatus(id, 'drafting');
      fakeRunState('running');
      const live = await request(h.app)
        .post(`/api/cr-intake/intakes/${id}/rerun`)
        .set(ADA)
        .send({ customerId });
      expect(live.status).toBe(409);
      expect(JSON.stringify(live.body)).toContain('RUN_LIVE');
      expect(h.intake.launcher.launched).toHaveLength(1);
    });

    it('an unresponsive run is stopped first, then a new one starts', async () => {
      const id = await submitted();
      await h.intake.store.setStatus(id, 'drafting');
      const stop = fakeRunState('unresponsive');
      const res = await request(h.app)
        .post(`/api/cr-intake/intakes/${id}/rerun`)
        .set(ADA)
        .send({ customerId });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(stop).toHaveBeenCalledTimes(1);
      expect(h.intake.launcher.launched).toHaveLength(2);
    });
  });
  // A stalled run (formerly the web e2e intake-run-recovery.spec.ts, which stopped the worker): a
  // write on a submitted headless intake launches a run no worker picks up. The intake's read says
  // it is queued, then — once it has waited too long, on the run state's own clock — unresponsive
  // and not live; "Run the analyst again" ends that run and starts one that submits. The run state
  // is the real `TemporalIntakeRunState`, asking a stand-in for Temporal: the launched workflow is
  // open and has never scheduled an activity, as when no worker took its first task.
  describe('2.1–2.4 a launched run nobody picks up', () => {
    it('reads queued, then stalled; the rerun ends it and starts one that submits', async () => {
      const id = await submitted();
      let now = Date.parse('2026-11-01T09:00:00.000Z');
      const workflows = new Map<string, { status: string; startTime: Date; reason?: string }>();
      const client = {
        withDeadline: (_deadline: number, fn: () => Promise<unknown>) => fn(),
        workflow: {
          getHandle: (workflowId: string) => ({
            describe: () => {
              const run = workflows.get(workflowId);
              if (run === undefined) {
                return Promise.reject(
                  new WorkflowNotFoundError('not found', workflowId, undefined),
                );
              }
              return Promise.resolve({
                status: { name: run.status },
                startTime: run.startTime,
                raw: { pendingActivities: [] },
              });
            },
            terminate: (reason: string) => {
              const run = workflows.get(workflowId);
              if (run === undefined) {
                return Promise.reject(
                  new WorkflowNotFoundError('not found', workflowId, undefined),
                );
              }
              run.status = 'TERMINATED';
              run.reason = reason;
              return Promise.resolve();
            },
          }),
        },
      } as unknown as IntakeRunClient;
      registerIntakeRunState(
        new TemporalIntakeRunState({} as Connection, {
          namespace: 'default',
          heartbeatTimeoutMs: () => Promise.resolve(60_000),
          now: () => now,
          client,
        }),
      );
      // The launch starts the workflow and nothing ever runs it.
      const launch = vi.spyOn(h.intake.launcher, 'launch').mockImplementation((input) => {
        workflows.set(headlessIntakeWorkflowId(input.intakeId), {
          status: 'RUNNING',
          startTime: new Date(now),
        });
        return Promise.resolve();
      });
      const read = async () => {
        const res = await request(h.app)
          .get(`/api/cr-intake/intakes/${id}?customerId=${customerId}`)
          .set(ADA);
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        return res.body.data.intake as { status: string; run: Record<string, unknown> };
      };

      const sent = await message(id, { text: 'Only the PDF invoice.' });
      expect(sent.status, JSON.stringify(sent.body)).toBe(202);
      expect(launch).toHaveBeenCalledTimes(1);
      expect(await read()).toMatchObject({
        status: 'drafting',
        run: { live: true, state: 'queued' },
      });

      // Still queued at the limit; past it, stopped responding — no longer live.
      now += 2 * 60_000;
      expect((await read()).run).toMatchObject({ live: true, state: 'queued' });
      now += 1;
      expect((await read()).run).toMatchObject({
        live: false,
        state: 'unresponsive',
        lastOutcome: 'submitted',
      });

      // Run the analyst again: the stalled run is ended, a new one starts and submits.
      launch.mockRestore();
      const rerun = await request(h.app)
        .post(`/api/cr-intake/intakes/${id}/rerun`)
        .set(ADA)
        .send({ customerId });
      expect(rerun.status, JSON.stringify(rerun.body)).toBe(200);
      expect(workflows.get(headlessIntakeWorkflowId(id))).toMatchObject({
        status: 'TERMINATED',
        reason: 'run again by ada@example.com',
      });
      expect(h.intake.launcher.launched.at(-1)).toMatchObject({ intakeId: id });
      await h.intake.launcher.settled();
      expect(await h.intake.store.get(id)).toMatchObject({
        status: 'submitted',
        submittedVersion: 2,
      });
      expect((await read()).run).toMatchObject({ live: false, state: 'closed' });
    });
  });
});
