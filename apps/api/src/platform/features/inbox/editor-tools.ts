import { actorId } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import type { EditorTools } from '../../core/agent-toolsets/EditorTools.port.js';
import { markInboxRead, readInbox } from '../../core/inbox.js';

export const INBOX_TOOLS = {
  notifications_list: {
    effect: 'read',
    description:
      'Your notifications, newest first (50, at most 200; `unreadOnly`), and how many are unread.',
    run: (by, args) => readInbox(actorId({ kind: 'person', sub: by.sub }), args),
  },
  notifications_mark_read: {
    effect: 'act',
    description: 'Mark one of your notifications as read, or every one of them.',
    run: async (by, { notificationId }) => {
      const done = await markInboxRead(actorId({ kind: 'person', sub: by.sub }), notificationId);
      if (done === null) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
      return done;
    },
  },
} as const satisfies Partial<EditorTools>;
