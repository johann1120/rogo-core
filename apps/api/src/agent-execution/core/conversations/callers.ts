// `ConversationCallers` in memory (_plans/mvp-rework/12-authorize-by-permissions.md, A3): one entry
// per session key, set when the harness consumes a message and read by the tool guard on every
// call (`current`). A key's entry is rebuilt at each open from the transcript (`restore`), so a
// restart or a park loses nothing the transcript holds.

import type { IAgentSessionLog } from '../ports/AgentSessionLog.port.js';
import type { ConversationCallers } from '../ports/ConversationCallers.port.js';
import type { SessionEvent } from '../ports/session-tools.js';

import { personOfBy } from './access.js';

// How far back `restore` looks for a sender.
const RESTORE_TAIL = 500;

// The latest person whose message (or answer) reached the model: an `owner.text` that was not
// held, or an `owner.answer`. A System's, a step's or a service's `by` names no person; a row from
// before `by` existed has none.
export function latestDeliveredSender(events: readonly SessionEvent[]): string | null {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events.at(i);
    if (event === undefined) continue;
    if (event.kind === 'owner.text' && event.held !== undefined) continue;
    if (event.kind !== 'owner.text' && event.kind !== 'owner.answer') continue;
    const by = event.by;
    if (by === undefined) continue;
    if (personOfBy(by) !== null) return by;
  }
  return null;
}

export class InMemoryConversationCallers implements ConversationCallers {
  private readonly callers = new Map<string, string>();

  constructor(private readonly log: () => IAgentSessionLog) {}

  consumed(sessionKey: string, sub: string): void {
    if (personOfBy(sub) === null) return;
    this.callers.set(sessionKey, sub);
  }

  current(sessionKey: string): string | null {
    return this.callers.get(sessionKey) ?? null;
  }

  async restore(sessionKey: string, opener: string | null): Promise<string | null> {
    const events = await this.log().readLatest(sessionKey, RESTORE_TAIL);
    const openerPerson = opener !== null && personOfBy(opener) !== null ? opener : null;
    const caller = latestDeliveredSender(events) ?? openerPerson;
    if (caller === null) this.callers.delete(sessionKey);
    else this.callers.set(sessionKey, caller);
    return caller;
  }

  forget(sessionKey: string): void {
    this.callers.delete(sessionKey);
  }
}
