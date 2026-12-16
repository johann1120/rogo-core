// The persisted agent-session transcript (`_plans/agent-session`, Phase A).
//
// Before this port the only "history" a session had was the bridge's
// in-memory replay backlog — capped at 250 events and cleared on detach — so
// a reload lost the conversation and an approved CR kept nothing of how it
// was reached. The log is the durable, append-only truth: the bridge writes
// every non-transient event here BEFORE emitting it, and every viewer
// (docked panel, second tab, pop-out, the read-only CR page) renders a
// projection of the same rows.
//
// `seq` is assigned HERE, not by the caller: 1, 2, 3… strictly increasing per
// ticket. That is what makes `join(ticketId, lastSeq)` a correct catch-up and
// what lets `…/session/events?since=` page.

import type { SessionEvent, SessionEventDraft } from '@rogo/api-schemas';

export interface IAgentSessionLog {
  // Stamp `ticketId` + the next `seq` onto the draft, persist it, and return
  // the complete event — which is what the bridge then puts on the wire, so
  // live viewers and replaying viewers see byte-identical rows.
  //
  // Transient drafts (`agent.text.delta`, `tool.progress`) must NEVER reach
  // this method; the bridge emits them straight through.
  append(ticketId: string, draft: SessionEventDraft): Promise<SessionEvent>;

  // Events with `seq > since`, oldest first. `limit` caps the page (the
  // caller pages by passing the last returned seq back as `since`).
  readSince(ticketId: string, since: number, limit?: number): Promise<SessionEvent[]>;

  // The newest `limit` events, returned OLDEST FIRST so a fresh mount can
  // render them in order and then ask for earlier pages. Empty when the
  // ticket has no log yet.
  readLatest(ticketId: string, limit: number): Promise<SessionEvent[]>;
}

let _impl: IAgentSessionLog | undefined;

export function registerAgentSessionLog(impl: IAgentSessionLog): void {
  _impl = impl;
}

export function getAgentSessionLog(): IAgentSessionLog {
  if (!_impl) {
    throw new Error('IAgentSessionLog not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

// Undefined where none is wired (a spec): a headless run's thread is then not logged.
export function findAgentSessionLog(): IAgentSessionLog | undefined {
  return _impl;
}

export function resetAgentSessionLog(): void {
  _impl = undefined;
}
