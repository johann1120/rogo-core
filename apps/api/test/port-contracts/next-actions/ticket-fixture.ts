// The ticket and ask subjects' fixture (_plans/next-actions.md 5.1): pending tickets of every role
// — a review, a task, a hosted session, an editor's, a design review and an ask — over faked ticket
// operations that decide or answer once per execution and refuse a ticket no longer pending.

import type { InteractiveTicketRow } from '../../../src/agent-execution/core/domain/interactive-ticket.js';
import type {
  AskState,
  TicketState,
} from '../../../src/change-requests/core/next-actions/ticket.js';
import {
  askSubject,
  type TicketOperations,
  ticketSubject,
} from '../../../src/change-requests/features/next-actions/ticket-subject.js';
import type { SubjectFixture } from './subject.contract.js';

const CR = 'cr-ticket-1';

function row(
  id: string,
  kind: InteractiveTicketRow['kind'],
  activityType: string,
): InteractiveTicketRow {
  return {
    id,
    changeRequestId: CR,
    phaseId: null,
    activityType,
    activityRecordId: `rec-${id}`,
    kind,
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: 1,
    crSlug: 'one',
    repositoryId: 'repo-1',
    worktreePath: '/w',
    branch: 'b',
    stepKey: null,
    promptSeed: null,
    priorComments: [],
    assigneeUserId: null,
    correlationId: 'corr',
  } as unknown as InteractiveTicketRow;
}

function fakeOperations() {
  const tickets = new Map<string, InteractiveTicketRow>();
  const effects = new Map<string, number>();
  const seen = new Set<string>();
  const effect = (id: string, kind: string) =>
    effects.set(`${id}:${kind}`, (effects.get(`${id}:${kind}`) ?? 0) + 1);
  const ops: TicketOperations = {
    findTicket: (id) => Promise.resolve(tickets.get(id) ?? null),
    decide: (input) => {
      const ticket = tickets.get(input.ticketId);
      if (ticket === undefined) return Promise.reject(new Error('no ticket'));
      if (input.executionId !== undefined && seen.has(input.executionId))
        return Promise.resolve({ ticket, reused: true, sha: null });
      if (input.executionId !== undefined) seen.add(input.executionId);
      effect(ticket.id, input.outcome === 'rejected' ? 'reject' : 'decide');
      return Promise.resolve({ ticket, reused: false, sha: null });
    },
    asksOf: () => Promise.resolve([{ id: 'ask-1', ticketId: 't-ask', answers: null }]),
    answer: (input) => {
      effect('t-ask', `answer:${input.askId}`);
      return Promise.resolve({ delivered: true });
    },
  };
  return { ops, tickets, effects };
}

const ROWS: [string, string, InteractiveTicketRow['kind'], string][] = [
  ['review', 't-review', 'human', 'cr_review_human'],
  ['task', 't-task', 'human', 'developer'],
  ['hosted session', 't-session', 'auto_session', 'cr_intake'],
  ['editor', 't-editor', 'user_session', 'solution_architect'],
];

export function ticketFixture(): SubjectFixture<TicketState> {
  const { ops, tickets, effects } = fakeOperations();
  for (const [, id, kind, activityType] of ROWS) tickets.set(id, row(id, kind, activityType));
  return {
    registration: ticketSubject(ops),
    rows: ROWS.map(([name, id]) => ({ name, id })),
    advance: (id) => {
      const ticket = tickets.get(id);
      if (ticket !== undefined) tickets.set(id, { ...ticket, status: 'resolved' });
    },
    effects: (id, kind) => effects.get(`${id}:${kind === 'reject' ? 'reject' : 'decide'}`) ?? 0,
    argsOf: (kind) => (kind === 'reject' ? { comments: 'Fix the names.' } : undefined),
  };
}

export function askFixture(): SubjectFixture<AskState> {
  const { ops, tickets, effects } = fakeOperations();
  tickets.set('t-ask', row('t-ask', 'ask', 'solution_architect'));
  return {
    registration: askSubject(ops),
    rows: [{ name: 'an ask', id: 't-ask' }],
    advance: (id) => {
      const ticket = tickets.get(id);
      if (ticket !== undefined) tickets.set(id, { ...ticket, status: 'resolved' });
    },
    effects: (id) => effects.get(`${id}:answer:ask-1`) ?? 0,
    argsOf: (kind) =>
      kind === 'answer' ? { answers: [{ itemId: 'q1', answer: { optionId: 'a' } }] } : undefined,
  };
}
