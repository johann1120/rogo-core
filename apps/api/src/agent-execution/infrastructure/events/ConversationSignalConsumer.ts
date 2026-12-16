// A conversation's record changed outside a session (_plans/mvp-rework/02-base-conversation.md, A5):
// the api already hears every intake change a headless run makes in the worker, over
// `rogo:work-signals`. This consumer (its own group, `rogo-conversations`) maps an `intake` subject
// to its conversation's room, `agent-session:cr-intake:<id>`, and tells it with a transient
// `conversation.changed { conversationId }` — so a page on a headless intake hears it, and reads
// the record again. No durable publication (decided): a dropped signal is caught up by the page's
// next subscription ready or reconnect.
//
// Other subjects (a change request, a work item, the Dispatcher) have no conversation room and are
// skipped. The room's relay is handed in (`emit`), so this layer never reaches the realtime one.

import { featureSessionKey } from '../../core/domain/session-key.js';
import type { SessionEventBody } from '../../core/ports/AgentSessionRunner.port.js';

// The intake feature's key prefix (`cr-intake:<id>`); its purpose is 03's, the room is its key's.
const INTAKE_KEY_PREFIX = 'cr-intake';

export interface ConversationSignal {
  subject: { type: string; id: string };
}

export interface ConversationSignalDeps {
  // A transient event to a key's room; resolves once it is on the wire.
  emit: (key: string, body: SessionEventBody) => Promise<void>;
  logger: { warn: (fields: object, message: string) => void };
}

export class ConversationSignalConsumer {
  constructor(private readonly deps: ConversationSignalDeps) {}

  async signal(message: ConversationSignal): Promise<void> {
    const { subject } = message;
    if (subject.type !== 'intake') return;
    const key = featureSessionKey(INTAKE_KEY_PREFIX, subject.id);
    try {
      await this.deps.emit(key, {
        kind: 'conversation.changed',
        actor: 'system',
        conversationId: subject.id,
      });
    } catch (error) {
      // Never stops the loop: the page catches up on its next ready or reconnect.
      this.deps.logger.warn({ key, error }, 'conversation.changed.emit_failed');
    }
  }
}
