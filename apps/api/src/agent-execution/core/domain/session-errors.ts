// What a session host refuses because of who else holds the session, or because the process is
// full — in core, so an owner in any domain (target chat, intake, the base conversation) can tell
// "someone else is driving it" or "try again shortly" from a failure without importing the host. The host's own errors (`infrastructure/agents/sessions/session-errors.ts`)
// re-export these. A CR ticket's key is its ticket id, so the messages name a ticket for a ticket
// and a session for anything else.

import { ticketIdOfSessionKey } from './session-key.js';

export function sessionSubjectOf(key: string): string {
  return ticketIdOfSessionKey(key) === null ? `session ${key}` : `ticket ${key}`;
}

export class SessionAlreadyOpenError extends Error {
  constructor(key: string) {
    super(`an interactive session is already open for ${sessionSubjectOf(key)}`);
    this.name = 'SessionAlreadyOpenError';
  }
}

// Another driver holds the session's lease (_plans/mvp-rework/01-session-resume.md, Decision 1):
// the api and a worker, or two workers, cannot drive one session at once. Raised once the acquire
// has waited its bound. A `SessionAlreadyOpenError`, so every route's existing 409 covers it.
export class SessionBusyError extends SessionAlreadyOpenError {
  constructor(key: string) {
    super(key);
    this.message = `another process is driving ${sessionSubjectOf(key)}`;
    this.name = 'SessionBusyError';
  }
}

// Phase 5b — the global, per-api-process concurrency cap is reached: this
// process already holds `cap` live sessions. The caller should back off and
// retry (the route maps this to a 429). Distinct from SessionAlreadyOpenError,
// which is a per-key conflict.
export class SessionCapReachedError extends Error {
  constructor(cap: number) {
    super(`the interactive session concurrency cap (${String(cap)}) has been reached`);
    this.name = 'SessionCapReachedError';
  }
}
