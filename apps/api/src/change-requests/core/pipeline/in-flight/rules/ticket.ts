// Rule 4: a person owes the step something — a pending ticket on a change
// request that is not closed. A closed CR's leftover ticket waits on nobody.
// The kind of ticket says what they owe: a review, a task, a hosted session,
// or a session in their own editor.

import type { Attention } from '@rogo/api-schemas';
import { isTerminalCrStatus } from '@rogo/api-schemas';

import { activityTypeDefinition } from '../../../activities/activity-types.js';
import { crHref } from '../../../domain/cr-href.js';
import type { TicketFacts } from '../facts.js';
import type { Rule } from './rule.js';

export const ticket: Rule = ({ cr }) => {
  if (isTerminalCrStatus(cr.status)) return null;
  // Oldest first: the one that has waited longest.
  const waiting = cr.tickets.at(0);
  if (waiting === undefined) return null;
  return { state: 'yours', attention: attentionOf(cr.id, waiting), since: waiting.createdAt };
};

function attentionOf(changeRequestId: string, t: TicketFacts): Attention {
  const base = {
    ticketId: t.id,
    activityType: t.activityType,
    href: crHref(changeRequestId, t.activityType),
    // The viewer's own link, filled in by the composition (`editorLinks`).
    editorHref: null,
  };
  switch (t.kind) {
    case 'auto_session': {
      return {
        ...base,
        kind: 'ticket_session',
      };
    }
    case 'user_session': {
      return {
        ...base,
        kind: 'ticket_editor',
      };
    }
    // A run asked the person (05-asking-the-person): answered on the step's ask panel.
    case 'ask': {
      return {
        ...base,
        kind: 'ticket_ask',
      };
    }
    case 'human': {
      return activityTypeDefinition(t.activityType)?.role === 'reviewer'
        ? {
            ...base,
            kind: 'ticket_review',
          }
        : {
            ...base,
            kind: 'ticket_task',
          };
    }
  }
}
