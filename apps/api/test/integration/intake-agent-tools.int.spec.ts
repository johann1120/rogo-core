// The intake tools Phase 5 adds (_plans/intake-reruns-and-ask-about-intake.md, 5.1–5.2), against
// the fakes on the Null agent, through `IntakeActions` and the tools' own functions:
//
//   5.1 explain_intake names the next tool (intake_approve on a proceed, intake_rerun on an intake
//       left drafting with nothing running); intake_proposal reads a version whole; intake_list a
//       work item's intakes; intake_logs pages its lines by its id; intake_transcript reads the
//       turns its runs recorded
//   5.2 intake_rerun runs it again; intake_decide_shape records the owner's shape; intake_restart
//       stops the run, cancels, starts a new one with the shape and the first message, fences a
//       submit that lands after it, recovers an interrupted one, and refuses a superseded one

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeCrLogSource } from '../../src/change-requests/core/agent-interface/__fakes__/FakeCrLogSource.js';
import { registerCrLogSource } from '../../src/change-requests/core/agent-interface/CrLogSource.port.js';
import {
  type IntakeRunLiveness,
  registerIntakeRunState,
  resetIntakeRunState,
} from '../../src/change-requests/core/cr-intake/ports/IntakeRunState.port.js';
import {
  getIntakeActions,
  IntakeActionError,
} from '../../src/change-requests/core/ports/IntakeActions.port.js';
import {
  explainIntake,
  intakeList,
  intakeLogs,
  intakeProposal,
  intakeTranscript,
} from '../../src/change-requests/features/agent-interface/intake-tools.js';
import type { SystemActor } from '../../src/shared/core/domain/actor.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const { clientId, customerId, projectId } = TEST_IDS;
const OPS = 'system:ops';
const CALLER: SystemActor = { kind: 'system', systemId: 'ops', name: 'Ops', customerId: null };

const fakeRunState = (state: IntakeRunLiveness) => {
  const stop = vi.fn((_id: string, _reason: string) => Promise.resolve());
  registerIntakeRunState({ liveness: () => Promise.resolve(state), stop });
  return stop;
};

async function refusal(act: Promise<unknown>): Promise<{ code: string; status: number }> {
  const error = await act.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(IntakeActionError);
  const { code, status } = error as IntakeActionError;
  return { code, status };
}

describe('the intake tools of Phase 5', () => {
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
    const started = await getIntakeActions().start(customerId, item.id, OPS);
    await h.intake.launcher.settled();
    expect((await h.intake.store.get(started.id))?.status).toBe('submitted');
    return { id: started.id, workItemId: item.id };
  };

  describe('the reads (5.1)', () => {
    it('explain_intake: a proceed names intake_approve; left drafting with nothing running, intake_rerun', async () => {
      fakeRunState('closed');
      const { id } = await submitted();
      const proceed = await explainIntake(CALLER, { intakeId: id, customerId });
      expect(proceed).toMatchObject({
        intake: { status: 'submitted', verdict: 'proceed', submittedVersion: 1 },
        run: { live: false, state: 'closed', lastOutcome: 'submitted' },
        proposedChangeRequests: 1,
        ownerShape: null,
        writesSinceSubmission: [],
        next: { tool: 'intake_approve' },
      });
      expect(proceed.verdictReason?.length).toBeGreaterThan(0);

      await h.intake.store.setStatus(id, 'drafting');
      const stuck = await explainIntake(CALLER, { intakeId: id, customerId });
      expect(stuck.next).toMatchObject({ tool: 'intake_rerun' });
      expect(stuck.says).toContain('nothing is running');
    });

    it('explain_intake: a live run names no next tool', async () => {
      const stop = fakeRunState('closed');
      const { id } = await submitted();
      await h.intake.store.setStatus(id, 'drafting');
      registerIntakeRunState({ liveness: () => Promise.resolve('running'), stop });
      expect((await explainIntake(CALLER, { intakeId: id, customerId })).next).toBeNull();
    });

    it('intake_proposal reads the newest, a version by number, and says when there is none', async () => {
      const { id } = await submitted();
      const newest = await intakeProposal(CALLER, { intakeId: id, customerId });
      expect(newest.version).toMatchObject({ version: 1, submitted: true });
      expect(newest.version?.proposal).toMatchObject({ verdict: { outcome: 'proceed' } });
      const missing = await intakeProposal(CALLER, { intakeId: id, customerId, version: 9 });
      expect(missing).toMatchObject({ version: null, says: 'The intake has no version 9.' });
    });

    it('intake_list lists a work item’s intakes, newest first; another customer’s is not found', async () => {
      const { id, workItemId } = await submitted();
      const listed = await intakeList(CALLER, { customerId, workItemId });
      expect(listed.intakes.map((i) => i.id)).toEqual([id]);
      await expect(
        intakeList(CALLER, { customerId: '00000000-0000-4000-8000-0000000000ee', workItemId }),
      ).rejects.toMatchObject({ statusCode: 404 });
    });

    it('intake_logs reads the lines naming the intake, pages on, and says when the store is down', async () => {
      const { id } = await submitted();
      const source = new FakeCrLogSource();
      source.add(
        id,
        ...Array.from({ length: 3 }, (_, n) => `{"level":40,"msg":"line ${String(n)}"}`),
      );
      registerCrLogSource(source);
      const first = await intakeLogs(CALLER, { intakeId: id, customerId, limit: 2 });
      expect(first.lines).toHaveLength(2);
      expect(first.status).toBe('truncated');
      expect(source.pageQueries[0]).toMatchObject({
        changeRequestId: id,
        workflowId: `cr-intake-${id}`,
        correlationIds: [`cr-intake:${id}`],
        attempt: null,
      });
      const rest = await intakeLogs(CALLER, {
        intakeId: id,
        customerId,
        limit: 2,
        after: first.next ?? '',
      });
      expect(rest).toMatchObject({ status: 'ok', next: null });
      expect(rest.lines).toEqual(['{"level":40,"msg":"line 2"}']);

      registerCrLogSource(new FakeCrLogSource().unavailable('Loki is down'));
      expect(await intakeLogs(CALLER, { intakeId: id, customerId, limit: 2 })).toMatchObject({
        status: 'unavailable',
        reason: 'Loki is down',
      });
    });

    it('intake_transcript reads what its runs recorded (none on the Null agent)', async () => {
      const { id } = await submitted();
      expect(await intakeTranscript(CALLER, { intakeId: id, customerId, limit: 10 })).toMatchObject(
        {
          intakeId: id,
          mode: 'headless',
          source: 'none',
          total: 0,
          entries: [],
        },
      );
    });
  });

  describe('the acts (5.2)', () => {
    it('intake_rerun runs an intake left drafting again; a submitted one is NOT_RERUNNABLE', async () => {
      fakeRunState('closed');
      const { id } = await submitted();
      const actions = getIntakeActions();
      expect(await refusal(actions.rerun(id, customerId, OPS))).toEqual({
        code: 'NOT_RERUNNABLE',
        status: 409,
      });
      await h.intake.store.setStatus(id, 'drafting');
      await actions.rerun(id, customerId, OPS);
      await h.intake.launcher.settled();
      expect(await actions.read(id, customerId)).toMatchObject({
        status: 'submitted',
        submittedVersion: 2,
      });
    });

    it('intake_decide_shape records the owner’s shape and runs the analyst again', async () => {
      fakeRunState('closed');
      const { id } = await submitted();
      await getIntakeActions().decideShape(id, customerId, 'one', OPS);
      await h.intake.launcher.settled();
      const explained = await explainIntake(CALLER, { intakeId: id, customerId });
      expect(explained.ownerShape).toBe('one');
      expect(explained.intake.submittedVersion).toBe(2);
    });

    it('intake_restart stops the run, cancels, and starts a new one with the shape and the message; a late submit to the old one moves nothing', async () => {
      const stop = fakeRunState('closed');
      const { id, workItemId } = await submitted();
      const actions = getIntakeActions();
      await actions.decideShape(id, customerId, 'one', OPS);
      await h.intake.launcher.settled();
      const store = h.intake.store;
      const latest = await store.latestProposal(id);
      const { cancelled, started } = await actions.restart(id, customerId, OPS, {
        message: 'Start again from the invoice PDF.',
      });
      expect(stop).toHaveBeenCalledWith(id, expect.stringContaining('restarted'));
      expect(cancelled).toMatchObject({ id, status: 'cancelled' });
      expect(started).toMatchObject({ workItemId, number: 2 });
      expect(started.id).not.toBe(id);
      const decisions = await store.decisions(started.id);
      expect(decisions.find((d) => d.id === 'D-shape')).toMatchObject({ chosen: 'one' });
      expect((await store.comments(started.id)).map((c) => c.text)).toContain(
        'Start again from the invoice PDF.',
      );

      // A submit the stopped run lands during the restart, after the cancel: kept as a version, the
      // intake stays cancelled.
      await store.addProposal(id, {
        proposal: latest?.proposal ?? {},
        changed: [],
        submitted: true,
        verdict: 'proceed',
      });
      expect(await store.get(id)).toMatchObject({ status: 'cancelled', submittedVersion: 2 });
      expect((await store.latestProposal(id))?.version).toBe(3);

      // The old one again: a newer intake replaced it.
      expect(await refusal(actions.restart(id, customerId, OPS))).toEqual({
        code: 'SUPERSEDED',
        status: 409,
      });
      await h.intake.launcher.settled();
    });

    it('an interrupted restart (cancelled, nothing started) recovers by asking again', async () => {
      const stop = fakeRunState('closed');
      const { id, workItemId } = await submitted();
      const actions = getIntakeActions();
      await actions.cancel(id, customerId, OPS);
      const { started } = await actions.restart(id, customerId, OPS);
      expect(stop).not.toHaveBeenCalled();
      expect(started).toMatchObject({ workItemId, number: 2 });
      await h.intake.launcher.settled();
    });

    it('an approved intake is not restarted', async () => {
      const { id } = await submitted();
      const actions = getIntakeActions();
      await actions.approve(id, customerId, { version: 1 }, OPS);
      expect(await refusal(actions.restart(id, customerId, OPS))).toEqual({
        code: 'ALREADY_APPROVED',
        status: 409,
      });
    });
  });
});
