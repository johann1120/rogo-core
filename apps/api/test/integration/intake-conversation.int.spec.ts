// Change request intake on the base conversation (_plans/mvp-rework/03-move-chats-onto-base.md,
// steps 1.0–1.2), over the integration harness: the intake's analyst played through its session's
// own tools on the recording host, the base wired over the same host, transcript and rows.
// Pinned:
//
//   - 1.0: a row at start, both modes, with its columns; a pre-switch intake (its row as the
//     backfill writes it, hosted and headless) and a pre-switch run conversation are read through
//     `GET /api/conversations/:id`, and the intake's is joined and resumed
//   - a message through `/api/conversations/:id/messages` is echoed once, its `localId` kept as
//     the event's `clientId`; a retry with that `localId` is a duplicate, never sent twice
//   - while a batch waits a message is echoed held; a System's through `IntakeActions` too
//   - an incomplete answer through the base is 422 `ANSWERS_INCOMPLETE`: nothing echoed, the batch
//     still open, nothing sent
//   - a skip closes the batch, so a message after it goes at once
//   - a parked batch: the answers re-open the session in the background — answered 202 before the
//     open ends — with the answers and the held message in its first prompt, delivered once
//   - a headless intake: a message or a comment is stored and echoed, and opens no session
//   - approve writes `owner.confirm`, starts no turn, and closes the conversation

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import type { OpenHostedSessionInput } from '../../src/agent-execution/core/ports/SessionHost.port.js';
import { findSessionJoinRule } from '../../src/agent-execution/core/ports/SessionJoinRule.port.js';
import { nullProposal } from '../../src/change-requests/core/cr-intake/null-proposals.js';
import { getIntakeActions } from '../../src/change-requests/core/ports/IntakeActions.port.js';
import { getWorkItemReader } from '../../src/work-tracking/core/ports/WorkItemReader.port.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const { clientId, customerId, projectId } = TEST_IDS;
// The seeded interactive agent: `auto_session` on Claude Code.
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const ADA = { 'x-test-user': 'ada@example.com' };

function question(text: string) {
  return {
    question: text,
    why: 'It decides what the invoice shows.',
    affects: ['C1.R1'],
    options: [
      {
        id: 'a',
        label: 'Under the address',
        detail: 'Beside the name',
        recommended: true,
        reason: 'Where the tax office looks',
      },
      { id: 'b', label: 'In the footer', detail: 'Small print' },
    ],
  };
}

async function ownerTexts(key: string) {
  return (await getAgentSessionLog().readLatest(key, 200)).flatMap((e) =>
    e.kind === 'owner.text' ? [e] : [],
  );
}

// A row as the backfill migration writes it for an intake started before the switch.
function asBackfilled(
  h: TestHarness,
  id: string,
  mode: 'auto_session' | 'headless',
  workItemId: string,
): void {
  h.targetChats.conversations.delete(id);
  h.targetChats.otherPurposes.delete(id);
  const at = new Date();
  h.targetChats.addOtherPurpose(
    {
      id,
      type: 'work_item',
      ref: { workItemId },
      customerId,
      openedBy: 'ada@example.com',
      activityType: 'cr_intake',
      agentId: null as unknown as string,
      descriptor: null,
      descriptorVersion: null,
      sessionKey: (mode === 'auto_session' ? `cr-intake:${id}` : null) as unknown as string,
      state: 'open',
      sessionOpen: false,
      createdAt: at,
      lastActivityAt: at,
      closedAt: null,
    },
    'cr_intake',
  );
}

describe('change request intake on the base conversation', () => {
  let h: TestHarness;

  beforeEach(() => {
    h = buildTestApp();
  });

  afterEach(async () => {
    await h.intake.launcher.settled();
    resetAllPorts();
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

  const hosted = async () => {
    const item = await createWorkItem();
    const res = await request(h.app)
      .post('/api/dev/cr-intake/intakes')
      .set(ADA)
      .send({
        customerId,
        workItemId: item.id,
        assignments: [{ activityType: 'cr_intake', agentId: HOSTED_AGENT }],
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const id = (res.body.data as { id: string }).id;
    return { id, key: `cr-intake:${id}`, workItemId: item.id };
  };

  const headless = async () => {
    const item = await createWorkItem();
    const res = await request(h.app)
      .post('/api/cr-intake/intakes')
      .set(ADA)
      .send({ customerId, workItemId: item.id });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await h.intake.launcher.settled();
    const id = (res.body.data as { id: string }).id;
    return { id, key: `cr-intake:${id}`, workItemId: item.id };
  };

  const status = async (id: string) => (await h.intake.store.get(id))?.status;

  const asking = async (key: string, id: string) => {
    const asked = h.intake.sessions.call(key, 'ask_owner', {
      questions: [question('Where does the VAT number go?')],
    });
    await vi.waitFor(async () => {
      expect(await status(id)).toBe('asking');
    });
    const batch = (await h.intake.store.waitingBatch(id)) ?? [];
    const batchRefId = batch[0]?.callId ?? '';
    // The batch is in the transcript, where the base folds it.
    await vi.waitFor(async () => {
      const events = await getAgentSessionLog().readLatest(key, 200);
      expect(events.some((e) => e.kind === 'agent.questions')).toBe(true);
    });
    return { asked, batchRefId };
  };

  const message = (id: string, body: Record<string, unknown>) =>
    request(h.app).post(`/api/conversations/${id}/messages`).set(ADA).send(body);

  const answers = (id: string, body: Record<string, unknown>) =>
    request(h.app).post(`/api/conversations/${id}/answers`).set(ADA).send(body);

  describe('1.0 rows', () => {
    it('a hosted intake gets its row at start, with its session key', async () => {
      const { id, key, workItemId } = await hosted();
      const row = await h.targetChats.asConversationStore().get(id);
      expect(row).toMatchObject({
        id,
        purpose: 'cr_intake',
        type: 'work_item',
        ref: { workItemId },
        customerId,
        openedBy: 'ada@example.com',
        activityType: 'cr_intake',
        agentId: HOSTED_AGENT,
        sessionKey: key,
        state: 'open',
      });
      const view = await request(h.app).get(`/api/conversations/${id}`).set(ADA);
      expect(view.status, JSON.stringify(view.body)).toBe(200);
      expect(view.body.data).toMatchObject({
        id,
        purpose: 'cr_intake',
        state: 'open',
        sessionKey: key,
        live: true,
      });
    });

    it('a headless intake gets its row at start, with no session key; the view derives it', async () => {
      const { id, key } = await headless();
      expect(await h.targetChats.asConversationStore().get(id)).toMatchObject({
        purpose: 'cr_intake',
        sessionKey: null,
        state: 'open',
      });
      const view = await request(h.app).get(`/api/conversations/${id}`).set(ADA);
      expect(view.body.data).toMatchObject({ sessionKey: key, live: false });
    });

    it('a pre-switch hosted intake is read, joined and resumed through its backfilled row', async () => {
      const { id, key, workItemId } = await hosted();
      asBackfilled(h, id, 'auto_session', workItemId);
      const view = await request(h.app).get(`/api/conversations/${id}`).set(ADA);
      expect(view.body.data).toMatchObject({ id, purpose: 'cr_intake', state: 'open' });
      const join = findSessionJoinRule('cr-intake');
      expect(
        await join?.({ id, principal: { kind: 'person', sub: 'ada@example.com' } } as never),
      ).toEqual({
        ok: true,
      });

      await h.intake.sessions.park(key, 'idle');
      const resumed = await request(h.app)
        .post(`/api/cr-intake/intakes/${id}/resume`)
        .set(ADA)
        .send({ customerId });
      expect(resumed.status, JSON.stringify(resumed.body)).toBe(204);
      expect(h.intake.sessions.lastOpen(key).params.initialPrompt).toContain('The person is back');
      // And a message through the base reaches the live session.
      const sent = await message(id, { text: 'Carry on', localId: 'l-1' });
      expect(sent.body.data).toEqual({ outcome: 'sent' });
      expect(h.intake.sessions.sent.at(-1)).toMatchObject({
        key,
        text: 'The owner wrote: "Carry on"',
      });
    });

    it('a pre-switch headless intake is read through its backfilled row, its key derived', async () => {
      const { id, key, workItemId } = await headless();
      asBackfilled(h, id, 'headless', workItemId);
      const view = await request(h.app).get(`/api/conversations/${id}`).set(ADA);
      expect(view.body.data).toMatchObject({ purpose: 'cr_intake', sessionKey: key, live: false });
      const stored = await message(id, { text: 'Only the PDF invoice.' });
      expect(stored.body.data).toEqual({ outcome: 'stored' });
    });

    it('a pre-switch run conversation is read through its backfilled row', async () => {
      const id = '00000000-0000-4000-8000-0000000000c1';
      const at = new Date();
      h.targetChats.addOtherPurpose(
        {
          id,
          type: 'run_record',
          ref: { recordIds: ['r1'], changeRequestId: null },
          customerId,
          openedBy: 'ada@example.com',
          activityType: 'run_conversation',
          agentId: null as unknown as string,
          descriptor: null,
          descriptorVersion: null,
          sessionKey: `run-analysis:${id}`,
          state: 'closed',
          sessionOpen: false,
          createdAt: at,
          lastActivityAt: at,
          closedAt: at,
        },
        'run_conversation',
      );
      const view = await request(h.app).get(`/api/conversations/${id}`).set(ADA);
      expect(view.status, JSON.stringify(view.body)).toBe(200);
      expect(view.body.data).toMatchObject({
        id,
        purpose: 'run_conversation',
        type: 'run_record',
        state: 'closed',
        sessionKey: `run-analysis:${id}`,
      });
    });
  });

  describe('1.1–1.2 the person’s writes', () => {
    it('a message is echoed once with its localId, and a retry is a duplicate', async () => {
      const { id, key } = await hosted();
      const first = await message(id, { text: 'Only the PDF invoice.', localId: 'l-1' });
      expect(first.status, JSON.stringify(first.body)).toBe(202);
      expect(first.body.data).toEqual({ outcome: 'sent' });
      const retry = await message(id, { text: 'Only the PDF invoice.', localId: 'l-1' });
      expect(retry.body.data).toEqual({ outcome: 'duplicate' });

      expect(await ownerTexts(key)).toMatchObject([
        { text: 'Only the PDF invoice.', clientId: 'l-1', by: 'ada@example.com' },
      ]);
      expect(h.intake.sessions.sent.filter((m) => m.key === key)).toEqual([
        { key, text: 'The owner wrote: "Only the PDF invoice."', queue: false },
      ]);
      // Kept on the intake, as before.
      expect((await h.intake.store.comments(id)).map((c) => [c.anchor, c.text])).toEqual([
        ['message', 'Only the PDF invoice.'],
      ]);
    });

    it('a comment rides in context: kept with its anchor, echoed, told as a comment', async () => {
      const { id, key } = await hosted();
      const res = await message(id, {
        text: 'On C1.scope: Credit notes too',
        context: { comment: { anchor: 'C1.scope', text: 'Credit notes too' } },
      });
      expect(res.body.data).toEqual({ outcome: 'sent' });
      expect((await h.intake.store.comments(id)).map((c) => [c.anchor, c.text])).toEqual([
        ['C1.scope', 'Credit notes too'],
      ]);
      expect(h.intake.sessions.sent.at(-1)?.text).toBe(
        'The owner commented on C1.scope: "Credit notes too"',
      );
      const bad = await message(id, { text: 'x', context: { anchor: 42 } });
      expect(bad.status).toBe(422);
      expect(bad.body.error.code).toBe('INVALID_CONTEXT');
      expect(await ownerTexts(key)).toHaveLength(1);
    });

    it('while a batch waits a message is echoed held; a System’s too; one send after the answers', async () => {
      const { id, key } = await hosted();
      const { asked, batchRefId } = await asking(key, id);
      const held = await message(id, { text: 'Also on the credit notes', localId: 'l-2' });
      expect(held.body.data).toEqual({ outcome: 'held' });
      await getIntakeActions().message(id, customerId, 'From the ops bot', 'system:ops');
      expect(await ownerTexts(key)).toMatchObject([
        { text: 'Also on the credit notes', held: { reason: 'questions', batchRefId } },
        { text: 'From the ops bot', by: 'system:ops', held: { reason: 'questions', batchRefId } },
      ]);
      expect(h.intake.sessions.sent).toEqual([]);

      const res = await answers(id, { batchRefId, answers: [{ questionId: 'Q1', optionId: 'a' }] });
      expect(res.body.data).toEqual({ outcome: 'delivered' });
      expect(await asked).toMatchObject({ answers: [{ questionId: 'Q1' }] });
      expect(h.intake.sessions.sent).toEqual([
        {
          key,
          text: 'While you waited, the owner wrote:\n- Also on the credit notes\n- From the ops bot',
          queue: true,
          priority: 'next',
        },
      ]);
      expect(await status(id)).toBe('drafting');
    });

    it('an incomplete answer is refused before the echo: nothing echoed, the batch open, nothing sent', async () => {
      const { id, key } = await hosted();
      void h.intake.sessions.call(key, 'ask_owner', {
        questions: [question('Where does the VAT number go?'), question('Which label?')],
      });
      await vi.waitFor(async () => {
        expect(await status(id)).toBe('asking');
      });
      const batchRefId = (await h.intake.store.waitingBatch(id))?.[0]?.callId ?? '';
      await vi.waitFor(async () => {
        const events = await getAgentSessionLog().readLatest(key, 200);
        expect(events.some((e) => e.kind === 'agent.questions')).toBe(true);
      });
      const res = await answers(id, { batchRefId, answers: [{ questionId: 'Q1', optionId: 'a' }] });
      expect(res.status).toBe(422);
      expect(res.body.error).toMatchObject({
        code: 'ANSWERS_INCOMPLETE',
        details: { missing: ['Q2'] },
      });
      const events = await getAgentSessionLog().readLatest(key, 200);
      expect(events.filter((e) => e.kind === 'owner.answer')).toEqual([]);
      expect(await status(id)).toBe('asking');
      expect(h.intake.sessions.answered).toEqual([]);
      expect(h.intake.sessions.sent).toEqual([]);
    });

    it('a skip closes the batch, so a message after it goes at once', async () => {
      const { id, key } = await hosted();
      const { asked, batchRefId } = await asking(key, id);
      const skipped = await answers(id, {
        batchRefId,
        answers: [],
        skipReason: 'Use your judgement',
      });
      expect(skipped.body.data).toEqual({ outcome: 'delivered' });
      expect(await asked).toMatchObject({ skipped: true, message: 'Use your judgement' });
      expect((await h.intake.store.comments(id)).map((c) => [c.anchor, c.text])).toEqual([
        ['skip', 'Use your judgement'],
      ]);
      const after = await message(id, { text: 'Footer is fine too' });
      expect(after.body.data).toEqual({ outcome: 'sent' });
      expect(h.intake.sessions.sent.at(-1)).toMatchObject({
        text: 'The owner wrote: "Footer is fine too"',
      });
    });

    it('a parked batch re-opens in the background with the answers and the held message, once', async () => {
      const { id, key } = await hosted();
      const { asked, batchRefId } = await asking(key, id);
      expect((await message(id, { text: 'Also on the credit notes' })).body.data).toEqual({
        outcome: 'held',
      });
      await h.intake.sessions.park(key, 'idle');
      await asked;

      // The open waits until the spec lets it go: the answer is taken before it ends.
      let release: (() => void) | undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const open = h.intake.sessions.open.bind(h.intake.sessions);
      vi.spyOn(h.intake.sessions, 'open').mockImplementation(
        async (input: OpenHostedSessionInput) => {
          await gate;
          return open(input);
        },
      );
      const res = await answers(id, { batchRefId, answers: [{ questionId: 'Q1', optionId: 'b' }] });
      expect(res.status).toBe(202);
      expect(res.body.data).toEqual({ outcome: 'reopening' });
      expect(h.intake.sessions.opened).toHaveLength(1);
      release?.();
      await vi.waitFor(() => {
        expect(h.intake.sessions.opened).toHaveLength(2);
      });
      const first = h.intake.sessions.lastOpen(key).params.initialPrompt;
      expect(first).toContain(
        'The owner answered Q1–Q1:\n- Q1 (Where does the VAT number go?): In the footer',
      );
      expect(first).toContain('While you waited, the owner wrote:\n- Also on the credit notes');
      expect(h.intake.sessions.sent).toEqual([]);
      const statuses = (await getAgentSessionLog().readLatest(key, 200)).flatMap((e) =>
        e.kind === 'session.status' ? [e.status] : [],
      );
      expect(statuses).toContain('reopening');
    });

    it('a headless intake: a message and a comment are stored and echoed, and open no session', async () => {
      const { id, key } = await headless();
      expect((await message(id, { text: 'Only the PDF invoice.' })).body.data).toEqual({
        outcome: 'stored',
      });
      await getIntakeActions().comment(
        id,
        customerId,
        'C1.scope',
        'Credit notes too',
        'system:ops',
      );
      expect(await ownerTexts(key)).toMatchObject([
        { text: 'Only the PDF invoice.' },
        { text: 'On C1.scope: Credit notes too', by: 'system:ops' },
      ]);
      expect(h.intake.sessions.opened.filter((o) => o.key === key)).toEqual([]);
      expect(h.intake.sessions.sent.filter((m) => m.key === key)).toEqual([]);
      const statuses = (await getAgentSessionLog().readLatest(key, 200)).filter(
        (e) => e.kind === 'session.status',
      );
      expect(statuses).toEqual([]);
    });

    it('approve writes owner.confirm, starts no turn, and closes the conversation', async () => {
      const { id, key, workItemId } = await hosted();
      const workItem = await getWorkItemReader().get(customerId, workItemId, EVERYONE);
      if (workItem === null) throw new Error('no work item');
      await h.intake.sessions.call(key, 'submit_proposal', nullProposal('one_cr', workItem));
      const submitted = await h.intake.store.get(id);
      expect(submitted?.status).toBe('submitted');
      const sentBefore = h.intake.sessions.sent.length;

      const res = await request(h.app)
        .post(`/api/cr-intake/intakes/${id}/approve`)
        .set(ADA)
        .send({ customerId, version: submitted?.submittedVersion });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const events = await getAgentSessionLog().readLatest(key, 200);
      expect(events.filter((e) => e.kind === 'owner.confirm')).toMatchObject([
        { kind: 'owner.confirm', action: 'approve' },
      ]);
      expect(h.intake.sessions.sent).toHaveLength(sentBefore);
      expect(h.intake.sessions.closed).toContain(key);
      expect(await h.targetChats.asConversationStore().get(id)).toMatchObject({ state: 'closed' });
      const closed = await message(id, { text: 'One more thing' });
      expect(closed.status).toBe(409);
      expect(closed.body.error.code).toBe('CLOSED');
    });
  });
});
