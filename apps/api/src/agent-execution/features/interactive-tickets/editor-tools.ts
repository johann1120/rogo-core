import type { EditorTools } from '../../../platform/core/agent-toolsets/EditorTools.port.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import { startTicketSession, submitTicketSession } from './interactive-sessions.routes.js';
import { openTicketWorkspace } from './interactive-tickets.routes.js';
import { sessionEventsOf, sessionSnapshotOf } from './session-snapshot.js';

export const TICKET_SESSION_TOOLS = {
  ticket_session_start: {
    effect: 'act',
    description:
      'Start the hosted session of a waiting ticket (`auto_session`), as the page’s Start button. ticket_session_read follows it.',
    run: (by, { changeRequestId, ticketId }) =>
      startTicketSession(changeRequestId, ticketId, {}, by.sub),
  },
  ticket_session_read: {
    effect: 'read',
    description:
      'A ticket’s session: whether it runs, what it last did, the permissions it waits on, and its events. Pass the last `cursor` as `since` for only what came after.',
    run: async (_by, { changeRequestId, ticketId, ...page }) => ({
      session: await sessionSnapshotOf(changeRequestId, ticketId),
      ...(await sessionEventsOf(changeRequestId, ticketId, page)),
    }),
  },
  ticket_session_submit: {
    effect: 'act',
    description:
      'Submit a ticket’s session with your verdict (`outcome`, and `comments`), as the page’s Submit button: the step takes what the session wrote and the change request goes on.',
    run: (by, { changeRequestId, ticketId, ...verdict }) =>
      submitTicketSession(changeRequestId, ticketId, verdict, actorId(by)),
  },
  ticket_workspace_open: {
    effect: 'act',
    description:
      'Prepare your own worktree for a ticket and answer the link that opens it in VS Code.',
    run: (by, { changeRequestId, ticketId }) =>
      openTicketWorkspace(changeRequestId, ticketId, { userId: by.sub }),
  },
} as const satisfies Partial<EditorTools>;
