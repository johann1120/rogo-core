// What the host refuses, whoever owns the session. Thrown by `HostedSessions`
// and re-exported from `AgentSessionService.ts`, where the routes and specs
// have always imported them. A CR ticket's key is its ticket id, so the
// messages name a ticket for a ticket and a session for anything else.

import { sessionSubjectOf as subjectOf } from '../../../core/domain/session-errors.js';

export {
  SessionAlreadyOpenError,
  SessionBusyError,
  SessionCapReachedError,
} from '../../../core/domain/session-errors.js';

export class NoSessionForTicketError extends Error {
  constructor(key: string) {
    super(`no interactive session is open for ${subjectOf(key)}`);
    this.name = 'NoSessionForTicketError';
  }
}
