// `ask_person` (_plans/mvp-rework/05-asking-the-person.md): the rules, the judge's hand-backs and a
// reply that overrules one within the run, a judge that did not answer, the one-ask latch, the cap,
// an ask after a submit — and a hosted session's ask, answered in the session.

import type { PersonAskItem } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import type {
  OwnerAnswer,
  SessionToolContext,
  SessionToolDefinition,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import {
  type AskJudgedFact,
  createPersonAskLatch,
  type PersonAskLatch,
  type PersonAskMode,
  personAskTool,
} from '../../../src/change-requests/core/human-loop/asks/tool.js';
import { FakeAskJudge } from '../../../src/change-requests/core/ports/__fakes__/FakeAskJudge.js';
import { TestPersonAsks } from '../../_helpers/store-asks.js';

const Q1: PersonAskItem = {
  kind: 'question',
  id: 'q1',
  question: 'Which retry policy?',
  why: 'None given.',
  affects: ['design.retries'],
  context: 'The brief names none.',
  options: [
    { id: 'a', label: 'Exponential', detail: '', recommended: true, reason: 'Safer' },
    { id: 'b', label: 'Fixed', detail: '' },
  ],
};
const Q2: PersonAskItem = { ...Q1, id: 'q2', question: 'May I rename the table?' };
const T1: PersonAskItem = {
  kind: 'task',
  id: 't1',
  task: 'Rotate the staging key',
  purpose: 'The test needs it.',
  steps: ['op item get staging-key'],
  expect: 'Say done.',
};

interface Harness {
  tool: SessionToolDefinition;
  store: TestPersonAsks;
  judge: FakeAskJudge;
  latch: PersonAskLatch;
  facts: AskJudgedFact[];
  submitted: { value: boolean };
}

function harness(
  over: {
    mode?: PersonAskMode;
    askedSoFar?: number;
    maxPerStep?: number;
    prior?: string[];
    judgeMaxAttempts?: number;
    judgeMaxFallbacks?: number;
    judgeSlotWaitMs?: number;
    held?: { value: boolean };
  } = {},
): Harness {
  const store = new TestPersonAsks();
  const judge = new FakeAskJudge();
  const latch = createPersonAskLatch(store);
  const facts: AskJudgedFact[] = [];
  const submitted = { value: false };
  const tool = personAskTool({
    mode: over.mode ?? 'end_attempt',
    run: {
      changeRequestId: 'cr-1',
      phaseId: null,
      activityType: 'solution_architect',
      stepKey: 'design--solution_architect/cycle-1',
      activityRecordId: 'rec-1',
      sessionKey: 'step:abc',
    },
    ask: {
      maxPerStep: over.maxPerStep ?? 3,
      askedSoFar: over.askedSoFar ?? 0,
      priorItems: over.prior ?? [],
      judgeDeadlineMs: 1000,
      ...(over.judgeMaxAttempts !== undefined && { judgeMaxAttempts: over.judgeMaxAttempts }),
      ...(over.judgeMaxFallbacks !== undefined && { judgeMaxFallbacks: over.judgeMaxFallbacks }),
      ...(over.judgeSlotWaitMs !== undefined && { judgeSlotWaitMs: over.judgeSlotWaitMs }),
    },
    store,
    judge,
    latch,
    submitted: () => submitted.value,
    ...(over.held !== undefined && { held: () => over.held?.value === true }),
    judged: (fact) => facts.push(fact),
  });
  return { tool, store, judge, latch, facts, submitted };
}

function ctx(answer?: OwnerAnswer): SessionToolContext & { emitted: unknown[] } {
  const emitted: unknown[] = [];
  return {
    callId: 'call-1',
    emitted,
    emitEvent: (event) => emitted.push(event),
    awaitOwnerAnswer: () =>
      answer === undefined ? Promise.reject(new Error('no owner')) : Promise.resolve(answer),
  };
}

const call = (h: Harness, input: Record<string, unknown>, c = ctx()) =>
  h.tool.handler(input, c) as Promise<Record<string, unknown>>;

describe('ask_person, headless (end_attempt)', () => {
  it('hands the frozen judge bounds through without replacing them with defaults', async () => {
    const h = harness({ judgeMaxAttempts: 7, judgeMaxFallbacks: 0, judgeSlotWaitMs: 29 });
    await call(h, { items: [Q1] });
    expect(h.judge.requests[0]).toMatchObject({
      deadlineMs: 1000,
      maxAttempts: 7,
      maxFallbacks: 0,
      slotWaitMs: 29,
    });
  });

  it('asks: stored drafted with its marks, the run told to end its turn, ask.judged emitted', async () => {
    const h = harness();
    const out = await call(h, { items: [Q1, T1] });
    expect(out).toMatchObject({ asked: true, note: expect.stringContaining('End your turn now') });
    const [row] = [...h.store.rows.values()];
    expect(row).toMatchObject({
      state: 'drafted',
      sessionKey: 'step:abc',
      stepKey: 'design--solution_architect/cycle-1',
    });
    expect(row?.items.map((i) => [i.item.id, i.mark])).toEqual([
      ['q1', 'ask'],
      ['t1', 'ask'],
    ]);
    expect(h.latch.asked()).toBe(row?.id);
    expect(h.facts).toEqual([expect.objectContaining({ askId: row?.id, asked: 2, handedBack: 0 })]);
  });

  it('decide / unclear are handed back with what to do; the rest is asked', async () => {
    const h = harness();
    h.judge.say('May I rename the table?', 'decide', 'It is yours to decide.');
    h.judge.say('Rotate the staging key', 'unclear', 'Name the vault.');
    const out = await call(h, { items: [Q1, Q2, T1] });
    expect(out['handedBack']).toEqual([
      {
        itemId: 'q2',
        judge: 'It is yours to decide.',
        do: 'decide yourself and record it as an assumption',
      },
      {
        itemId: 't1',
        judge: 'Name the vault.',
        do: 'say it so a person can answer without the code',
      },
    ]);
    const [row] = [...h.store.rows.values()];
    expect(row?.items.map((i) => i.item.id)).toEqual(['q1']);
    expect(h.facts[0]?.items.map((i) => i.verdict)).toEqual(['ask', 'decide', 'unclear']);
  });

  it('all handed back: nothing asked, no latch, no cap spent; a reply asks it over the judge in the same run', async () => {
    const h = harness({ maxPerStep: 1 });
    h.judge.say('May I rename the table?', 'decide', 'Yours to decide.');
    const none = await call(h, { items: [Q2] });
    expect(none).toMatchObject({ asked: false });
    expect(h.store.rows.size).toBe(0);
    expect(h.latch.asked()).toBeNull();
    expect(h.facts[0]).toMatchObject({ asked: 0, handedBack: 1 });
    expect(h.facts[0]?.askId).toBeUndefined();

    const out = await call(h, {
      items: [Q2],
      judgeReplies: [{ itemId: 'q2', reply: 'The table is shared with billing.' }],
    });
    expect(out).toMatchObject({ asked: true });
    const [row] = [...h.store.rows.values()];
    expect(row?.items).toEqual([
      {
        item: Q2,
        mark: 'overruled',
        judgeReason: 'Yours to decide.',
        reply: 'The table is shared with billing.',
      },
    ]);
    // Never judged twice: the judge was asked once, on the first call.
    expect(h.judge.requests).toHaveLength(1);
  });

  it('a reply for an item the judge did not hand back in this run is refused', async () => {
    const h = harness();
    await expect(
      call(h, { items: [Q1], judgeReplies: [{ itemId: 'q1', reply: 'Because.' }] }),
    ).rejects.toThrow(/q1 was not handed back by the judge in this run/);
    expect(h.store.rows.size).toBe(0);
  });

  it('a judge that did not answer lets every item through, not checked', async () => {
    for (const reason of ['failed', 'no_judge'] as const) {
      const h = harness();
      h.judge.fail(reason);
      await call(h, { items: [Q1, T1] });
      const [row] = [...h.store.rows.values()];
      expect(row?.items.map((i) => i.mark)).toEqual(['not_checked', 'not_checked']);
      expect(row?.judge).toMatchObject({ status: 'not_checked', reason });
    }
  });

  it('refuses a second accepted ask in the run, an ask past the cap, and an ask after a submit', async () => {
    const h = harness();
    await call(h, { items: [Q1] });
    await expect(call(h, { items: [Q2] })).rejects.toThrow(/asked the person already in this run/);

    const capped = harness({ askedSoFar: 3, maxPerStep: 3 });
    await expect(call(capped, { items: [Q1] })).rejects.toThrow(
      /asked the person 3 times, its limit.*decide yourself/,
    );
    expect(capped.judge.requests).toHaveLength(0);

    const off = harness({ maxPerStep: 0 });
    await expect(call(off, { items: [Q1] })).rejects.toThrow(/its limit/);

    const done = harness();
    done.submitted.value = true;
    await expect(call(done, { items: [Q1] })).rejects.toThrow(/submission was accepted/);
  });

  it('refuses whole a call that breaks the rules, or re-asks what the person answered', async () => {
    const h = harness({ prior: ['which retry policy'] });
    await expect(call(h, { items: [Q1] })).rejects.toThrow(
      /answered it already in this change request/,
    );
    expect(h.judge.requests).toHaveLength(0);
  });
});

describe('ask_person, hosted (in_session)', () => {
  it('asks in the session as a question set, a task with done / not done, and returns the answers', async () => {
    const h = harness({ mode: 'in_session' });
    const c = ctx({
      pending: false,
      answers: [
        { questionId: 'q1', optionId: 'b' },
        { questionId: 't1', optionId: 'not_done', text: 'No vault access.' },
      ],
    });
    const out = await call(h, { items: [Q1, T1] }, c);
    expect(c.emitted).toEqual([
      expect.objectContaining({
        kind: 'agent.questions',
        refId: 'call-1',
        questions: [
          expect.objectContaining({ id: 'q1', kind: 'question', suggested: 'a' }),
          expect.objectContaining({
            id: 't1',
            kind: 'task',
            steps: ['op item get staging-key'],
            options: [
              expect.objectContaining({ id: 'done' }),
              expect.objectContaining({ id: 'not_done' }),
            ],
          }),
        ],
      }),
    ]);
    expect(out).toMatchObject({ asked: true, answered: true });
    expect(out['answers']).toContain('chose "Fixed"');
    expect(out['answers']).toContain('could not do it: No vault access.');
    const [row] = [...h.store.rows.values()];
    expect(row).toMatchObject({ state: 'asked', ticketId: null, answeredBy: 'session' });
    expect(row?.answers).toEqual([
      { itemId: 'q1', answer: { optionId: 'b' } },
      { itemId: 't1', answer: { done: false, note: 'No vault access.' } },
    ]);
    // A hosted session holds no one-ask latch: it may ask again, within the cap.
    expect(h.latch.asked()).toBeNull();
  });

  it('a session closed before the answer: the ask stays asked with no answers, the unanswered ids returned', async () => {
    const h = harness({ mode: 'in_session' });
    const out = await call(h, { items: [Q1, T1] }, ctx({ pending: true, questionIds: ['t1'] }));
    expect(out).toMatchObject({ asked: true, answered: false, unanswered: ['t1'] });
    const [row] = [...h.store.rows.values()];
    expect(row).toMatchObject({ state: 'asked', answers: null });
  });
});

// verified-review-cycle 3.4: a submission held for a claim dispute — the verifier's refutation
// stood after counter-evidence and its finding offered the ask — may still ask; that ask is the
// attempt's end over the submission (`overSubmission`), not withdrawn by it.
describe('ask_person on a claim dispute', () => {
  it('asks after an accepted submit while the dispute holds it, and marks the ask over it', async () => {
    const held = { value: true };
    const h = harness({ held });
    h.submitted.value = true;
    const out = await call(h, { items: [Q1] });
    expect(out).toMatchObject({ asked: true });
    expect(h.latch.asked()).not.toBeNull();
    expect(h.latch.overSubmission?.()).toBe(true);
  });

  it('refuses once nothing holds the submission any more, as after any accepted submit', async () => {
    const held = { value: false };
    const h = harness({ held });
    h.submitted.value = true;
    await expect(call(h, { items: [Q1] })).rejects.toThrow('Your submission was accepted');
  });

  it('an ask with nothing submitted is not over a submission', async () => {
    const h = harness({ held: { value: true } });
    await call(h, { items: [Q1] });
    expect(h.latch.overSubmission?.()).toBe(false);
  });
});

describe('whether a question asked now would be taken', () => {
  it('is yes for a fresh run, and stays yes after an accepted submit', () => {
    const h = harness();
    expect(h.latch.available?.()).toBe(true);
    h.submitted.value = true;
    expect(h.latch.available?.()).toBe(true);
  });

  it('after a submit, an ask is taken while the step questions hold the submission', async () => {
    const h = harness({ held: { value: true } });
    h.submitted.value = true;
    expect(h.latch.available?.()).toBe(true);
    expect(await call(h, { items: [Q1] })).toMatchObject({ asked: true });
    expect(h.latch.available?.()).toBe(false);
  });

  it('is no once the step has spent its asks, and the tool refuses the same way', async () => {
    const h = harness({ askedSoFar: 3, maxPerStep: 3 });
    expect(h.latch.available?.()).toBe(false);
    await expect(call(h, { items: [Q1] })).rejects.toThrow('its limit');
  });

  it('is no after the one ask of a headless run, and yes again on the resumed turn', async () => {
    const first = harness({ maxPerStep: 2 });
    await call(first, { items: [Q1] });
    expect(first.latch.available?.()).toBe(false);

    const resumed = harness({ maxPerStep: 2, askedSoFar: 1 });
    expect(resumed.latch.available?.()).toBe(true);
    const spent = harness({ maxPerStep: 1, askedSoFar: 1 });
    expect(spent.latch.available?.()).toBe(false);
  });

  it('counts the asks of a hosted session as they are made', async () => {
    const h = harness({ mode: 'in_session', maxPerStep: 1 });
    expect(h.latch.available?.()).toBe(true);
    await call(h, { items: [Q1] }, ctx({ pending: true, questionIds: ['q1'] }));
    expect(h.latch.available?.()).toBe(false);
  });
});
