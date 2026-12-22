import { getCrControlInputs } from '../../src/change-requests/core/ports/CrControlInputs.port.js';
import { getCrStateReader } from '../../src/change-requests/core/ports/CrStateReader.port.js';
import { requireCrInput } from '../../src/change-requests/core/state/control-inputs.js';
import {
  controlPark,
  installProjectedInputUpdates,
  projectControlState,
} from '../_helpers/cr-state-controls.js';
// A run's ask of the person, from its ticket to its answer (_plans/mvp-rework/05-asking-the-person.md,
// "API"), on the integration harness with the ask fakes: `open` (the ticket, the ask `asked`,
// `cr.human.requested`), the routes (422 incomplete, 409 not pending, 202), the one acceptance
// operation (the claim closes the `ask` hold, the chat's hold on the session ended before the
// answer is stored, signal first, then the ticket resolved `answered`), a failed signal that the
// sweep repairs, a chat mid-turn (409, the claim released, nothing stored, a corrected retry
// accepted), a resolve that failed after the signal (the next ask's `open` resolves it first), and
// the routes that must refuse an ask: resolve (409, no commit) and the hosted session start.

import { randomUUID } from 'node:crypto';

import type { PersonAskAnswerItem, PersonAskItem, PersonAskShownItem } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import { getInteractiveTicketService } from '../../src/agent-execution/core/ports/InteractiveTicketService.port.js';
import {
  AgentSessionService,
  TicketNotInteractiveError,
} from '../../src/agent-execution/infrastructure/agents/sessions/AgentSessionService.js';
import { createInteractiveHost } from '../../src/agent-execution/infrastructure/agents/sessions/interactive-host.js';
import {
  type PersonAskChat,
  PersonAskService,
  registerPersonAskService,
} from '../../src/change-requests/core/human-loop/asks/PersonAskService.js';
import { getCrChangeNotifier } from '../../src/change-requests/core/ports/CrChangeNotifier.port.js';
import {
  getPersonAskStore,
  registerPersonAskStore,
} from '../../src/change-requests/core/ports/PersonAsks.port.js';
import { reconcileTicket } from '../../src/change-requests/core/reconcile/reconcile-ticket.js';
import { TICKET_TOOLS } from '../../src/change-requests/features/agent-interface/ticket-tools.js';
import { getLogger } from '../../src/logger.js';
import { getApprovalService } from '../../src/platform/core/agent-approvals/ApprovalService.js';
import type { PersonViaConversation } from '../../src/shared/core/domain/actor.js';
import { getEventPublisher } from '../../src/shared/core/ports/EventPublisher.port.js';
import { getWorkflowEngine } from '../../src/shared/core/ports/WorkflowEngine.port.js';
import { TestPersonAsks } from '../_helpers/store-asks.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const ANN = { 'x-test-user': 'ann' };
const STEP_KEY = 'design--solution_architect/cycle-1';
const SESSION_KEY = 'step:conv-1';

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
const T1: PersonAskItem = {
  kind: 'task',
  id: 't1',
  task: 'Rotate the staging key',
  purpose: 'The test needs it.',
  steps: ['op item get staging-key'],
  expect: 'Say done.',
};
const SHOWN: PersonAskShownItem[] = [
  { item: Q1, mark: 'ask' },
  { item: T1, mark: 'not_checked' },
];
const ANSWERS: PersonAskAnswerItem[] = [
  { itemId: 'q1', answer: { useRecommendation: true } },
  { itemId: 't1', answer: { done: true } },
];

let harness: TestHarness;
let store: TestPersonAsks;
let chat: PersonAskChat & { closed: string[]; midTurn: boolean; onClose?: () => Promise<void> };
let service: PersonAskService;
let crId: string;

beforeEach(async () => {
  harness = buildTestApp();
  installProjectedInputUpdates(harness.store);
  store = new TestPersonAsks(harness.store);
  registerPersonAskStore(store);
  chat = {
    closed: [],
    midTurn: false,
    closeDriverOf: async (sessionKey) => {
      await chat.onClose?.();
      if (chat.midTurn) {
        throw Object.assign(new Error('The run is still answering you'), {
          code: 'CHAT_MID_TURN',
          status: 409,
        });
      }
      chat.closed.push(sessionKey);
    },
    chatOf: () => Promise.resolve({ available: true, conversationId: 'conv-1' }),
  };
  service = new PersonAskService({
    store: getPersonAskStore,
    tickets: getInteractiveTicketService,
    states: getCrStateReader,
    input: requireCrInput,
    events: getEventPublisher,
    notifier: getCrChangeNotifier,
    chat: () => chat,
    logger: getLogger(),
  });
  registerPersonAskService(service);
  const created = await request(harness.app).post('/api/dev/change-requests').set(ANN).send({
    repositoryId: TEST_IDS.repositoryId,
    title: 'Ask me',
    requirements: 'r',
  });
  expect(created.status).toBe(201);
  crId = created.body.data.id as string;
});

afterEach(() => {
  resetAllPorts();
});

// The asking run's context, as the executor hands it to the model agent.
function context(recordId: string): AgentContext {
  return {
    correlationId: 'corr-ask',
    activityType: 'solution_architect',
    activityRecordId: recordId,
    changeRequestId: crId,
    changeRequestNumber: 1,
    changeRequestSlug: 'ask-me',
    changeRequestBranch: 'rogo/cr-1-ask-me',
    repositoryId: TEST_IDS.repositoryId,
    worktreePath: '/wt',
    stepKey: STEP_KEY,
    phase: null,
  } as unknown as AgentContext;
}

// A run that asked: its drafted ask, then `open` as the model agent calls it.
async function asked(): Promise<{ askId: string; ticketId: string; recordId: string }> {
  const recordId = randomUUID();
  const row = await store.create({
    changeRequestId: crId,
    phaseId: null,
    activityType: 'solution_architect',
    stepKey: STEP_KEY,
    activityRecordId: recordId,
    state: 'drafted',
    sessionKey: SESSION_KEY,
    items: SHOWN,
    judge: { status: 'judged', tries: 1, verdicts: [] },
  });
  const opened = await service.open({
    context: context(recordId),
    askId: row.id,
    sessionId: 'ses-1',
  });
  await projectControlState(harness.store, crId, controlPark('ask_wait', row.id));
  return { askId: row.id, ticketId: opened.ticketId, recordId };
}

const answer = (askId: string, answers: unknown = ANSWERS) =>
  request(harness.app)
    .post(`/api/change-requests/${crId}/asks/${askId}/answers`)
    .set(ANN)
    .send({ answers });

function ticketOf(id: string) {
  return harness.store.interactiveTickets.get(id);
}

describe('open', () => {
  it('a ticket of kind ask on the step’s slot, the ask asked with its session, cr.human.requested', async () => {
    const { askId, ticketId } = await asked();
    expect(ticketOf(ticketId)).toMatchObject({ kind: 'ask', status: 'pending', stepKey: STEP_KEY });
    expect(await store.get(askId)).toMatchObject({ state: 'asked', ticketId, sessionId: 'ses-1' });
    const requested = harness.store.publishedEvents.find((e) => e.type === 'cr.human.requested');
    expect(requested?.data).toMatchObject({ ticketId, kind: 'ask' });

    const view = await request(harness.app)
      .get(`/api/change-requests/${crId}/asks/${askId}`)
      .set(ANN);
    expect(view.status).toBe(200);
    expect(view.body.data).toMatchObject({
      id: askId,
      ticketStatus: 'pending',
      chat: { available: true, conversationId: 'conv-1' },
      answers: null,
    });
    const list = await request(harness.app).get(`/api/change-requests/${crId}/asks`).set(ANN);
    expect(list.body.data.map((a: { id: string }) => a.id)).toEqual([askId]);
  });
});

describe('the answer', () => {
  it('reads the projected ask without querying a live worker', async () => {
    const { askId } = await asked();
    const query = vi
      .spyOn(getWorkflowEngine(), 'query')
      .mockRejectedValue(new Error('worker unavailable'));
    expect((await answer(askId)).status).toBe(202);
    expect(query).not.toHaveBeenCalled();
  });

  it('refuses an answer for another projected park before closing the chat or storing answers', async () => {
    const { askId } = await asked();
    await projectControlState(harness.store, crId, controlPark('ask_wait', 'different-ask'));
    const res = await answer(askId);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NOT_PARKED_YET');
    expect(chat.closed).toEqual([]);
    expect((await store.get(askId))?.answers).toBeNull();
    expect(harness.store.sentUpdates).toEqual([]);
  });

  it('a source accepted before ticket resolution retries after the park retires without creating a new input', async () => {
    const { askId, ticketId } = await asked();
    const resolve = vi
      .spyOn(getInteractiveTicketService(), 'resolve')
      .mockRejectedValueOnce(new Error('ticket store down'));
    const first = await answer(askId);
    expect(first.status).toBe(500);
    const source = await getCrControlInputs().findBySource(crId, { kind: 'ask', id: askId });
    if (source?.receipt == null) throw new Error('answer did not reach typed input');
    await getCrControlInputs().record(crId, source.input.id, { ...source.receipt, applied: true });
    await projectControlState(harness.store, crId, controlPark('ask_wait', 'later-ask'));
    resolve.mockRestore();
    expect(await reconcileTicket(ticketId)).toMatchObject({ done: true, outcome: 'answered' });
    expect(harness.store.sentUpdates).toHaveLength(1);
    expect(ticketOf(ticketId)?.status).toBe('resolved');
  });

  it('422 for an incomplete or wrong answer; nothing stored, nothing signalled', async () => {
    const { askId } = await asked();
    const incomplete = await answer(askId, [ANSWERS[0]]);
    expect(incomplete.status).toBe(422);
    expect(incomplete.body.error.code).toBe('INVALID_ANSWERS');
    expect(incomplete.body.error.message).toContain('t1: not answered');
    const wrong = await answer(askId, [
      { itemId: 'q1', answer: { optionId: 'zz' } },
      { itemId: 't1', answer: { optionId: 'a' } },
    ]);
    expect(wrong.status).toBe(422);
    expect((await store.get(askId))?.answers).toBeNull();
    expect(harness.store.sentSignals).toEqual([]);
  });

  it('202: the chat’s hold ended, the answers stored, the signal sent before the ticket resolves `answered`', async () => {
    const { askId, ticketId } = await asked();
    const order: string[] = [];
    chat.onClose = async () => {
      // The claim already closed the `ask` hold: a chat reopen now is refused.
      expect(await service.holdOpen(crId, SESSION_KEY)).toBe(false);
      order.push(`close:${ticketOf(ticketId)?.status ?? '?'}`);
    };
    expect(await service.holdOpen(crId, SESSION_KEY)).toBe(true);
    const res = await answer(askId);
    expect(res.status).toBe(202);
    expect(res.body.data).toEqual({ delivered: true });
    expect(order).toEqual(['close:pending']);
    expect(chat.closed).toEqual([SESSION_KEY]);
    expect(harness.store.sentUpdates).toHaveLength(1);
    expect(harness.store.sentUpdates[0]).toMatchObject({
      workflowId: `cr-${crId}`,
      update: 'crInput',
      deadlineMs: 3000,
      args: [
        { kind: 'ask_answer', askId, source: { kind: 'ask', id: askId }, parkId: `park-${askId}` },
      ],
    });
    expect(harness.store.sentSignals).toEqual([]);
    expect(ticketOf(ticketId)).toMatchObject({
      status: 'resolved',
      outcome: 'answered',
      resolvedByUserId: 'ann',
    });
    expect(await store.get(askId)).toMatchObject({ answers: ANSWERS, answeredBy: 'ann' });

    const again = await answer(askId);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('TICKET_NOT_PENDING');
  });

  it('a failed signal keeps the ticket pending and the answers; the sweep delivers them', async () => {
    const { askId, ticketId } = await asked();
    harness.store.updateShouldFail = new Error('temporal down');
    const res = await answer(askId);
    expect(res.status).toBe(202);
    expect(res.body.data).toEqual({ delivered: false });
    expect(ticketOf(ticketId)?.status).toBe('pending');
    expect((await store.get(askId))?.answers).toEqual(ANSWERS);

    delete harness.store.updateShouldFail;
    const swept = await reconcileTicket(ticketId);
    expect(swept).toMatchObject({ done: true, outcome: 'answered' });
    expect(harness.store.sentUpdates.map((s) => s.update)).toEqual(['crInput']);
    expect(ticketOf(ticketId)).toMatchObject({ status: 'resolved', outcome: 'answered' });
  });

  it('a chat mid-turn: 409, the claim released, nothing stored; the sweep does nothing; a retry is accepted', async () => {
    const { askId, ticketId } = await asked();
    chat.midTurn = true;
    const refused = await answer(askId);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('CHAT_MID_TURN');
    expect(await store.get(askId)).toMatchObject({ claimedAt: null, answers: null });
    expect(await service.holdOpen(crId, SESSION_KEY)).toBe(true);
    expect(await reconcileTicket(ticketId)).toMatchObject({ done: false, state: 'unchanged' });
    expect(harness.store.sentSignals).toEqual([]);

    chat.midTurn = false;
    const retried = await answer(askId);
    expect(retried.status).toBe(202);
    expect(ticketOf(ticketId)?.status).toBe('resolved');
  });

  it('signal sent, resolve failed: the next ask’s open resolves the old ticket first', async () => {
    const first = await asked();
    // The answer stored and signalled, the resolve never landed.
    await store.storeAnswers(first.askId, ANSWERS, 'ann', new Date());
    expect(ticketOf(first.ticketId)?.status).toBe('pending');

    const second = await asked();
    expect(ticketOf(first.ticketId)).toMatchObject({ status: 'resolved', outcome: 'answered' });
    expect(ticketOf(second.ticketId)).toMatchObject({ status: 'pending', kind: 'ask' });
  });
});

describe('what refuses an ask', () => {
  it('the resolve route: 409 ASK_TICKET, the ticket untouched (refused before any verdict is written)', async () => {
    const { ticketId } = await asked();
    const res = await request(harness.app)
      .post(`/api/change-requests/${crId}/tickets/${ticketId}/resolve`)
      .set(ANN)
      .send({ outcome: 'completed' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ASK_TICKET');
    expect(ticketOf(ticketId)?.status).toBe('pending');
  });

  it('the hosted session start: an ask holds no session', async () => {
    const { ticketId } = await asked();
    const sessions = new AgentSessionService(getLogger(), 1, 0, createInteractiveHost());
    await expect(sessions.startForTicket(ticketId)).rejects.toBeInstanceOf(
      TicketNotInteractiveError,
    );
  });
});

// `answer_ask`'s arguments for the change request under test.
function args(answers: unknown = ANSWERS) {
  return { changeRequestId: crId, answers, reason: 'Ann answered it in her Ask.' };
}

// The person's Ask answers the run's question on their card (rogo-cr's `answer_ask`): the same
// acceptance operation as the page's form, the approver the one who answered.
describe('answer_ask', () => {
  const ANN_VIA: PersonViaConversation = {
    kind: 'person_via_model',
    way: 'conversation',
    sub: 'ann',
    conversationId: '00000000-0000-4000-8000-0000000000a1',
    model: 'claude-opus-5-5',
    customerId: TEST_IDS.customerId,
  };
  // A started change request: the card's policy reads its facts.
  beforeEach(async () => {
    const res = await request(harness.app).post(`/api/change-requests/${crId}/start`).set(ANN);
    expect(res.status).toBe(202);
  });

  it('files a card; approved, the answers are the approver’s and the ticket resolves `answered`', async () => {
    const { askId, ticketId } = await asked();
    const filed = await TICKET_TOOLS.answer_ask.catalog.request(ANN_VIA, args(), EVERYONE);
    expect(filed.status).toBe('needs_approval');
    expect(ticketOf(ticketId)?.status).toBe('pending');
    const { request: approved } = await getApprovalService().approve(
      filed.requestId,
      'ann',
      EVERYONE,
    );
    expect(approved.status, JSON.stringify(approved.result)).toBe('approved');
    expect(await store.get(askId)).toMatchObject({ answers: ANSWERS, answeredBy: 'ann' });
    expect(ticketOf(ticketId)).toMatchObject({ status: 'resolved', outcome: 'answered' });
    expect(harness.store.sentUpdates).toHaveLength(1);
  });

  it('a wrong answer is refused at once, listing the ask’s items; nothing filed or stored', async () => {
    const { askId } = await asked();
    await expect(
      TICKET_TOOLS.answer_ask.catalog.request(ANN_VIA, args([ANSWERS[0]]), EVERYONE),
    ).rejects.toMatchObject({
      code: 'INVALID_ANSWERS',
      message: expect.stringContaining('t1 (task): Rotate the staging key'),
    });
    expect((await store.get(askId))?.answers).toBeNull();
  });

  it('a System’s call is refused: only a person answers', async () => {
    await asked();
    await expect(
      TICKET_TOOLS.answer_ask.catalog.request(
        { kind: 'system', systemId: 'ops', name: 'Ops', customerId: null },
        args(),
        EVERYONE,
      ),
    ).rejects.toMatchObject({ code: 'PERSON_ONLY' });
  });
});
