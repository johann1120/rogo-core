// A person's ticket and a run's ask as next-actions subjects (_plans/next-actions.md 5.1): their
// state as the readers read them, and the pure parts. A ticket is decided, opened or worked in a
// session by its kind; an ask is answered. Both are keyed by the ticket's id: an ask waits on a
// ticket of kind `ask`. The readers and executors are `features/next-actions/ticket-subject.ts`.

import type { ActionConsequence } from '@rogo/api-schemas';
import { z } from 'zod';

import type { ActionCatalog, CatalogEntry } from '../../../shared/core/next-actions/ports.js';

export const TICKET_SUBJECT = 'ticket';
export const ASK_SUBJECT = 'ask';

// What the ticket asks of a person (`ticket-tools.ts` `roleOf`, `rules/ticket.ts`).
export type TicketRole = 'review' | 'task' | 'session' | 'editor' | 'design_review';

export interface TicketState {
  ticketId: string;
  changeRequestId: string;
  activityType: string;
  role: TicketRole;
  // The change request's page on the ticket's step.
  pageHref: string;
}

export const TICKET_KINDS = ['approve', 'reject', 'mark_done', 'open', 'open_session'] as const;

export function ticketPolicy(state: TicketState): string[] {
  switch (state.role) {
    case 'review': {
      return ['approve', 'reject', 'open'];
    }
    case 'task': {
      return ['mark_done', 'open'];
    }
    case 'session': {
      return ['open_session'];
    }
    // A person's own editor: the page names the editor link the viewer has. A design review takes
    // a structured verdict on its revision, on its page.
    case 'editor':
    case 'design_review': {
      return ['open'];
    }
  }
}

const integrates = (state: TicketState): boolean => state.activityType === 'integration_review';

const command = <S>(entry: Omit<CatalogEntry<S> & { mode: 'command' }, 'mode'>) =>
  ({ mode: 'command', ...entry }) as CatalogEntry<S>;
const navigate = <S>(entry: Omit<CatalogEntry<S> & { mode: 'navigate' }, 'mode'>) =>
  ({ mode: 'navigate', ...entry }) as CatalogEntry<S>;

export const TICKET_CATALOG: ActionCatalog<TicketState> = {
  // The running-thing gate reads Integrate / Decline; the outcomes are approved / rejected.
  approve: command<TicketState>({
    label: (s) => (integrates(s) ? 'Integrate' : 'Approve'),
    meaning: () => 'Approves the review; the step goes on.',
    personOnly: true,
  }),
  reject: command<TicketState>({
    label: (s) => (integrates(s) ? 'Decline' : 'Reject'),
    meaning: () => 'Sends the work back to its producer with your notes.',
    personOnly: true,
    args: {
      form: 'reject_comments',
      schema: z.strictObject({ comments: z.string().trim().min(1).max(8000) }),
      initial: () => ({ comments: '' }),
    },
  }),
  mark_done: command<TicketState>({
    label: () => 'Mark done',
    meaning: () => 'Says your part is done; the step goes on.',
    personOnly: true,
  }),
  open: navigate<TicketState>({
    label: () => 'Open',
    meaning: () => 'Opens the step on the change request’s page.',
    href: (s) => s.pageHref,
  }),
  open_session: navigate<TicketState>({
    label: () => 'Open session',
    meaning: () => 'Opens the hosted session the step waits in.',
    href: (s) => s.pageHref,
  }),
};

const KEEPS: ActionConsequence = { keeps: 'Keeps the work so far.', drops: null };

export function ticketConsequence(_state: TicketState, kind: string): ActionConsequence {
  return kind === 'reject'
    ? { keeps: 'Keeps the work; the producer revises it.', drops: null }
    : KEEPS;
}

export interface AskState {
  ticketId: string;
  changeRequestId: string;
  askId: string;
  activityType: string;
  pageHref: string;
}

export const ASK_KINDS = ['answer', 'open'] as const;

export const askPolicy = (_state: AskState): string[] => ['answer', 'open'];

export const ASK_CATALOG: ActionCatalog<AskState> = {
  answer: command<AskState>({
    label: () => 'Answer',
    meaning: () => "Answers the agent's question; the step resumes with it.",
    personOnly: true,
    args: {
      form: 'ask_answers',
      schema: z.strictObject({
        answers: z.array(z.record(z.string(), z.unknown())).min(1).max(50),
      }),
      initial: () => ({ answers: [] }),
    },
  }),
  open: navigate<AskState>({
    label: () => 'Open',
    meaning: () => "Opens the ask on the change request's page.",
    href: (s) => s.pageHref,
  }),
};

export const askConsequence = (): ActionConsequence => KEEPS;

// Whether the park a ticket's verdict is delivered to takes one now (_plans/next-actions.md 8.1):
// what a park allows is read here, beside the ticket's policy, never by its delivery.
export function parkTakesVerdict(park: { allowedInputs: readonly string[] }): boolean {
  return park.allowedInputs.includes('verdict');
}
