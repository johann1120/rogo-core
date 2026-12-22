// The person decides the shape; the analyst only suggests it
// (_plans/intake-reruns-and-ask-about-intake.md, Phase 3), against the fakes on the Null agent:
//
//   3.4 "Keep as one change request" (`POST /intakes/:id/shape`) records `D-shape` as the owner's,
//       sends the submitted proposal back, and runs the analyst again told so; the rerun submits
//       one change request, which approves. A rerun still answering needs_epic is refused by the
//       gate; so is one when the button is pressed during the run (resolved again at submit).
//   3.2 an approve of a proceed the owner's Epic overrules is refused; an Epic's intake has no shape
//   3.5 the analyst's `record_owner_shape`, then submit, in one run: the gate reads it at submit
//   3.7 the shape carries into later intakes on the work item, restarts included; newer wins

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  SessionToolContext,
  SessionToolDefinition,
} from '../../src/agent-execution/core/ports/session-tools.js';
import {
  type CrIntakeGateContext,
  crIntakeContract,
} from '../../src/change-requests/core/cr-intake/contract.js';
import type { HeadlessIntakeInput } from '../../src/change-requests/core/cr-intake/headless-run.js';
import { nullProposal } from '../../src/change-requests/core/cr-intake/null-proposals.js';
import {
  ownerShapeOf,
  SHAPE_DECISION_ID,
  shapeDecision,
} from '../../src/change-requests/core/cr-intake/shape.js';
import {
  buildIntakeTools,
  RECORD_OWNER_SHAPE,
} from '../../src/change-requests/core/cr-intake/tools.js';
import { featureOwner } from '../../src/change-requests/core/domain/run-owner.js';
import { getFeatureHeadlessRuns } from '../../src/change-requests/core/ports/FeatureHeadlessRuns.port.js';
import { getWorkItemReader } from '../../src/work-tracking/core/ports/WorkItemReader.port.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const { clientId, customerId, projectId } = TEST_IDS;
const ADA = { 'x-test-user': 'ada@example.com' };

describe('the person decides the shape', () => {
  let h: TestHarness;

  beforeEach(() => {
    h = buildTestApp();
  });

  afterEach(async () => {
    await h.intake.launcher.settled();
    resetAllPorts();
    vi.restoreAllMocks();
  });

  const createWorkItem = async (kind: 'request' | 'epic' = 'request') => {
    const res = await request(h.app)
      .post('/api/work-items')
      .set(ADA)
      .send({
        clientId,
        customerId,
        kind,
        title: 'Audit export',
        description: 'Export the audit trail for an auditor.',
        acceptanceCriteria: 'The export has every event\nThe admin can download it',
        projectIds: [projectId],
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data as { id: string };
  };

  // A headless intake on the Null agent, submitted with the scenario's verdict.
  const submitted = async (
    nullScenario: 'one_cr' | 'needs_epic' | 'epic_two_crs',
    kind: 'request' | 'epic' = 'request',
  ) => {
    const item = await createWorkItem(kind);
    const res = await request(h.app)
      .post('/api/dev/cr-intake/intakes')
      .set(ADA)
      .send({ customerId, workItemId: item.id, stepParameters: { nullScenario } });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await h.intake.launcher.settled();
    const id = (res.body.data as { id: string }).id;
    expect((await h.intake.store.get(id))?.status).toBe('submitted');
    return { id, workItemId: item.id };
  };

  const decide = (id: string, shape: 'one' | 'epic') =>
    request(h.app).post(`/api/cr-intake/intakes/${id}/shape`).set(ADA).send({ customerId, shape });

  const startAgain = async (workItemId: string) => {
    const res = await request(h.app)
      .post('/api/cr-intake/intakes')
      .set(ADA)
      .send({ customerId, workItemId });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await h.intake.launcher.settled();
    return (res.body.data as { id: string }).id;
  };
  const cancel = (id: string) =>
    request(h.app).post(`/api/cr-intake/intakes/${id}/cancel`).set(ADA).send({ customerId });

  // Every launch from here on runs the Null agent's needs_epic proposal (a rerun's input
  // otherwise carries no scenario and defaults to one_cr).
  const rerunsAnswerNeedsEpic = () => {
    const launcher = h.intake.launcher;
    const launch = launcher.launch.bind(launcher);
    vi.spyOn(launcher, 'launch').mockImplementation((input: HeadlessIntakeInput) =>
      launch({ ...input, stepParameters: { nullScenario: 'needs_epic' } }),
    );
  };

  describe('3.4 Keep as one change request', () => {
    it('records D-shape as the owner’s, runs again told so, and the one change request approves', async () => {
      const { id } = await submitted('needs_epic');
      expect((await h.intake.store.get(id))?.verdict).toBe('needs_epic');

      const res = await decide(id, 'one');
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data).toMatchObject({ id, status: 'drafting' });

      const shape = (await h.intake.store.decisions(id)).find((d) => d.id === SHAPE_DECISION_ID);
      expect(shape).toMatchObject({ chosen: 'one', source: 'owner', basedOnRevision: null });
      const comments = await h.intake.store.comments(id);
      expect(comments.at(-1)).toMatchObject({ anchor: 'shape', text: 'one change request' });
      expect(h.intake.launcher.launched.at(-1)?.followUp).toContain(
        'The owner decided: one change request (D-shape',
      );

      await h.intake.launcher.settled();
      const after = await h.intake.store.get(id);
      expect(after).toMatchObject({ status: 'submitted', verdict: 'proceed', submittedVersion: 2 });

      // The page's read hides the gate's revision.
      const read = await request(h.app).get(
        `/api/cr-intake/intakes/${id}?customerId=${customerId}`,
      );
      const wire = (read.body.data.decisions as { id: string }[]).find(
        (d) => d.id === SHAPE_DECISION_ID,
      );
      expect(wire).not.toHaveProperty('basedOnRevision');

      const approved = await request(h.app)
        .post(`/api/cr-intake/intakes/${id}/approve`)
        .set(ADA)
        .send({ customerId, version: 2 });
      expect(approved.status, JSON.stringify(approved.body)).toBe(200);
      expect(approved.body.data).toHaveLength(1);
    });

    it('a rerun still answering needs_epic is refused by the gate', async () => {
      const { id } = await submitted('needs_epic');
      rerunsAnswerNeedsEpic();
      await decide(id, 'one');
      await h.intake.launcher.settled();
      const result = h.intake.launcher.results.at(-1);
      expect(result?.status).toBe('failed');
      expect(result?.message).toContain('The owner decided one change request (D-shape)');
      expect((await h.intake.store.get(id))?.submittedVersion).toBe(1);
    });

    it('pressed during a run, the run’s needs_epic submit is refused (resolved again at submit)', async () => {
      const { id } = await submitted('needs_epic');
      rerunsAnswerNeedsEpic();
      const runs = getFeatureHeadlessRuns();
      const open = runs.open.bind(runs);
      vi.spyOn(runs, 'open').mockImplementationOnce(async (input) => {
        // The person presses the button while the pass works, straight on the store as the
        // purpose's accept writes it (the base would launch a second run, a no-op in Temporal).
        await h.intake.store.upsertDecisions(id, [shapeDecision('one', 'owner', 'pressed')]);
        return open(input);
      });
      await request(h.app)
        .post(`/api/conversations/${id}/messages`)
        .set(ADA)
        .send({ text: 'Have another look.' });
      await h.intake.launcher.settled();
      expect(h.intake.launcher.results.at(-1)?.message).toContain(
        'owner decided one change request',
      );
    });

    it("an Epic's intake has no shape to decide", async () => {
      const { id } = await submitted('epic_two_crs', 'epic');
      const res = await decide(id, 'one');
      expect(res.status).toBe(422);
      expect(JSON.stringify(res.body)).toContain('SHAPE_SETTLED');
    });

    it('a closed intake no longer takes it', async () => {
      const { id } = await submitted('needs_epic');
      await h.intake.store.setStatus(id, 'closed');
      const res = await decide(id, 'one');
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect((await h.intake.store.decisions(id)).map((d) => d.id)).not.toContain(
        SHAPE_DECISION_ID,
      );
    });
  });

  describe('3.2 resolved again at approval', () => {
    it('a proceed the owner’s Epic overrules is not approved', async () => {
      const { id } = await submitted('one_cr');
      // Recorded without an owner write, so only the shape check stands in the way.
      await h.intake.store.upsertDecisions(id, [shapeDecision('epic', 'owner', 'decided')]);
      const res = await request(h.app)
        .post(`/api/cr-intake/intakes/${id}/approve`)
        .set(ADA)
        .send({ customerId, version: 1 });
      expect(res.status).toBe(409);
      expect(JSON.stringify(res.body)).toContain('OWNER_SHAPE_EPIC');
      expect((await h.intake.store.get(id))?.status).toBe('submitted');
    });
  });

  describe('3.5 the analyst records it from a message, and submits, in one run', () => {
    it('record_owner_shape, then the gate at submit holds needs_epic to it', async () => {
      const { id } = await submitted('needs_epic');
      await request(h.app)
        .post(`/api/conversations/${id}/messages`)
        .set(ADA)
        .send({ text: 'Keep it as one change request please.' });
      await h.intake.launcher.settled();
      const intake = await h.intake.store.get(id);
      if (intake === null) throw new Error('no intake');
      const built = buildIntakeTools({
        owner: featureOwner('cr-intake', id, customerId),
        workspace: { cwd: '/tmp', readOnlyDirs: [] },
        mergeDraft: () => Promise.resolve(),
        priorOutputs: {},
        stepParameters: {},
      });
      const tool = built.sessionTools.tools.find(
        (t): t is SessionToolDefinition => t.name === RECORD_OWNER_SHAPE,
      );
      const ctx = { callId: 'c', emitEvent: vi.fn() } as unknown as SessionToolContext;
      await tool?.handler({ shape: 'one', quote: 'Keep it as one change request' }, ctx);
      expect(ownerShapeOf(await h.intake.store.decisions(id))).toBe('one');

      // The gate as the submit judges it: the context read before the run, then `prepareGate`.
      const workItem = await getWorkItemReader().get(customerId, intake.workItemId, EVERYONE);
      if (workItem === null) throw new Error('no work item');
      const before = {
        intakeId: id,
        base: {
          kind: 'request',
          doneWhen: intake.doneWhen,
          workItemRepositoryIds: workItem.repositories.map((r) => r.id),
          customerRepositoryIds: workItem.repositories.map((r) => r.id),
          knownAreaIds: new Map(),
          listings: new Map(),
        },
        earlierQuestionIds: [],
        earlierDecisionIds: [],
        earlierDecisions: [],
        purpose: 'shape',
        reworked: [],
        nullScenario: 'needs_epic',
        nullPrimaryAreas: new Map(),
      } as unknown as CrIntakeGateContext;
      const proposal = nullProposal('needs_epic', workItem);
      const judged = await crIntakeContract.prepareGate?.(proposal, before);
      expect(judged?.base.ownerShape).toBe('one');
      expect(judged?.earlierDecisionIds).toContain(SHAPE_DECISION_ID);
      if (judged === undefined) throw new Error('no gate context');
      expect(crIntakeContract.gate(proposal, judged)).toContain(
        'The owner decided one change request (D-shape)',
      );
    });
  });

  describe('3.7 the shape carries into later intakes on the work item', () => {
    it('through consecutive restarts, as carried, still binding; a newer choice wins', async () => {
      const { id: first, workItemId } = await submitted('needs_epic');
      await decide(first, 'one');
      await h.intake.launcher.settled();
      await cancel(first);

      const second = await startAgain(workItemId);
      const carried = (await h.intake.store.decisions(second)).find(
        (d) => d.id === SHAPE_DECISION_ID,
      );
      expect(carried).toMatchObject({ chosen: 'one', source: 'carried' });
      expect(carried?.reason).toContain('intake 1');
      await cancel(second);

      // A restart of the restart keeps it.
      const third = await startAgain(workItemId);
      expect(ownerShapeOf(await h.intake.store.decisions(third))).toBe('one');
      // The newer choice wins.
      await h.intake.store.upsertDecisions(third, [shapeDecision('epic', 'owner', 'changed')]);
      await cancel(third);
      const fourth = await startAgain(workItemId);
      expect(ownerShapeOf(await h.intake.store.decisions(fourth))).toBe('epic');
    });

    it("an approved earlier intake's shape is carried once, under its own id", async () => {
      const { id: first, workItemId } = await submitted('needs_epic');
      await h.intake.store.upsertDecisions(first, [shapeDecision('one', 'owner', 'decided')]);
      // Approved with nothing created, so a second intake may start on the work item.
      await h.intake.store.setStatus(first, 'approved');
      const second = await startAgain(workItemId);
      const shapes = (await h.intake.store.decisions(second)).filter(
        (d) => d.decision === 'One change request or an Epic',
      );
      expect(shapes).toEqual([
        expect.objectContaining({ id: SHAPE_DECISION_ID, chosen: 'one', source: 'carried' }),
      ]);
    });
  });
});
