// A person's ticket and a run's ask as registered next-actions subjects (_plans/next-actions.md
// 5.1): their readers and executors, through the operations the ticket tools and the CR page call —
// `decideTicket` for a review's approve and reject and a task's mark done, the person-ask service's
// `answer` for an ask. Each executor is fenced on the ticket's version (`fencedExecutor`). The pure
// parts are `core/next-actions/ticket.ts`.

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { InteractiveTicketRow } from '../../../agent-execution/core/domain/interactive-ticket.js';
import { getInteractiveTicketService } from '../../../agent-execution/core/ports/InteractiveTicketService.port.js';
import { actorFromId } from '../../../shared/core/domain/actor.js';
import { DomainError } from '../../../shared/core/domain/errors.js';
import {
  type ExecuteInput,
  type ExecuteOutcome,
  fencedExecutor,
  type Sent,
  type SubjectReader,
  type SubjectRegistration,
} from '../../../shared/core/next-actions/index.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { activityTypeDefinition } from '../../core/activities/activity-types.js';
import { isDesignReviewContract } from '../../core/design-review/index.js';
import { crHref } from '../../core/domain/cr-href.js';
import { getPersonAskService } from '../../core/human-loop/asks/PersonAskService.js';
import { decideTicket } from '../../core/human-loop/ticket-decision.js';
import {
  ASK_CATALOG,
  ASK_KINDS,
  ASK_SUBJECT,
  type AskState,
  askConsequence,
  askPolicy,
  TICKET_CATALOG,
  TICKET_KINDS,
  TICKET_SUBJECT,
  type TicketRole,
  type TicketState,
  ticketConsequence,
  ticketPolicy,
} from '../../core/next-actions/ticket.js';

function roleOf(ticket: InteractiveTicketRow): TicketRole | 'ask' {
  if (ticket.kind === 'ask') return 'ask';
  if (ticket.kind === 'auto_session') return 'session';
  if (ticket.kind === 'user_session') return 'editor';
  const definition = activityTypeDefinition(ticket.activityType);
  if (isDesignReviewContract(definition?.structuredContract)) return 'design_review';
  return definition?.role === 'reviewer' ? 'review' : 'task';
}

// The change request a ticket (or its ask) belongs to.
const ownerOf =
  (ops: TicketOperations) =>
  async (id: string): Promise<{ changeRequestId?: string }> => {
    const ticket = await ops.findTicket(id);
    return ticket === null ? {} : { changeRequestId: ticket.changeRequestId };
  };

// A pending ticket's version: it is decided once, so its id and status fence it.
const versionOf = (ticket: InteractiveTicketRow): string => `${ticket.id}:${ticket.status}`;

// What the subjects send through: the operations the ticket tools and the page call, injected so
// the contract spec fakes them (`portTicketOperations` is the api's).
export interface TicketOperations {
  findTicket(id: string): Promise<InteractiveTicketRow | null>;
  decide: typeof decideTicket;
  asksOf(
    changeRequestId: string,
  ): Promise<readonly { id: string; ticketId: string | null; answers: unknown }[]>;
  answer(input: {
    changeRequestId: string;
    askId: string;
    answers: never;
    by: string;
  }): Promise<{ delivered: boolean }>;
}

export const portTicketOperations: TicketOperations = {
  findTicket: (id) => getInteractiveTicketService().findById(id),
  decide: decideTicket,
  asksOf: (changeRequestId) => getPersonAskService().list(changeRequestId),
  answer: (input) => getPersonAskService().answer(input),
};

async function pendingTicket(
  ops: TicketOperations,
  id: string,
): Promise<InteractiveTicketRow | null> {
  const ticket = await ops.findTicket(id);
  return ticket?.status === 'pending' ? ticket : null;
}

async function refusedOn(send: () => Promise<string>): Promise<Sent> {
  try {
    return { status: 'done', says: await send() };
  } catch (error) {
    if (error instanceof DomainError || error instanceof HttpError)
      return { status: 'refused', reason: errorMessage(error, 'Refused.') };
    throw error;
  }
}

// The person a model's call is made for: `via:…:<sub>` names them; a person's route is the sub.
function personOf(by: string): string {
  const actor = actorFromId(by);
  return 'sub' in actor ? actor.sub : by;
}

const ticketReader = (ops: TicketOperations): SubjectReader<TicketState> => ({
  async read(id) {
    const ticket = await pendingTicket(ops, id);
    if (ticket === null) return null;
    const role = roleOf(ticket);
    if (role === 'ask') return null;
    return {
      version: versionOf(ticket),
      state: {
        ticketId: ticket.id,
        changeRequestId: ticket.changeRequestId,
        activityType: ticket.activityType,
        role,
        pageHref: crHref(ticket.changeRequestId, ticket.activityType),
      },
    };
  },
});

export function ticketSubject(
  ops: TicketOperations = portTicketOperations,
): SubjectRegistration<TicketState> {
  const done = new Map<string, ExecuteOutcome>();
  const currentVersion = async (id: string) => {
    const ticket = await pendingTicket(ops, id);
    return ticket === null ? null : versionOf(ticket);
  };
  const decision = (outcome: 'approved' | 'rejected' | 'completed', says: string) =>
    fencedExecutor<TicketState>({
      done,
      currentVersion,
      send: ({ snapshot, args, caller, audit, executionId }: ExecuteInput<TicketState>) =>
        refusedOn(async () => {
          await ops.decide({
            changeRequestId: snapshot.state.changeRequestId,
            ticketId: snapshot.state.ticketId,
            outcome,
            ...(typeof args['comments'] === 'string' ? { comments: args['comments'] } : {}),
            by: actorFromId(caller.by),
            ...(audit === undefined ? {} : { audit }),
            executionId,
          });
          return says;
        }),
    });
  const opens = { execute: () => Promise.resolve({ status: 'done' as const, says: 'Open it.' }) };
  return {
    type: TICKET_SUBJECT,
    kinds: TICKET_KINDS,
    reader: ticketReader(ops),
    policy: ticketPolicy,
    catalog: TICKET_CATALOG,
    consequence: ticketConsequence,
    executors: {
      approve: decision('approved', 'Approved; the step goes on.'),
      reject: decision('rejected', 'Rejected; the producer revises it.'),
      mark_done: decision('completed', 'Marked done; the step goes on.'),
      open: opens,
      open_session: opens,
    },
    auditSubject: ownerOf(ops),
  };
}

const askReader = (ops: TicketOperations): SubjectReader<AskState> => ({
  async read(id) {
    const ticket = await pendingTicket(ops, id);
    if (ticket?.kind !== 'ask') return null;
    const asks = await ops.asksOf(ticket.changeRequestId);
    const ask = asks.find((candidate) => candidate.ticketId === ticket.id);
    if (ask?.answers !== null) return null;
    return {
      version: versionOf(ticket),
      state: {
        ticketId: ticket.id,
        changeRequestId: ticket.changeRequestId,
        askId: ask.id,
        activityType: ticket.activityType,
        pageHref: crHref(ticket.changeRequestId, ticket.activityType),
      },
    };
  },
});

export function askSubject(
  ops: TicketOperations = portTicketOperations,
): SubjectRegistration<AskState> {
  const done = new Map<string, ExecuteOutcome>();
  return {
    type: ASK_SUBJECT,
    kinds: ASK_KINDS,
    reader: askReader(ops),
    policy: askPolicy,
    catalog: ASK_CATALOG,
    consequence: askConsequence,
    executors: {
      answer: fencedExecutor<AskState>({
        done,
        currentVersion: async (id) => {
          const ticket = await pendingTicket(ops, id);
          return ticket === null ? null : versionOf(ticket);
        },
        send: ({ snapshot, args, caller }) =>
          refusedOn(async () => {
            const result = await ops.answer({
              changeRequestId: snapshot.state.changeRequestId,
              askId: snapshot.state.askId,
              answers: args['answers'] as never,
              by: personOf(caller.by),
            });
            return result.delivered
              ? 'Answered; the step resumes.'
              : 'Answered; the answer is saved and delivered shortly.';
          }),
      }),
      open: { execute: () => Promise.resolve({ status: 'done' as const, says: 'Open it.' }) },
    },
    auditSubject: ownerOf(ops),
  };
}
