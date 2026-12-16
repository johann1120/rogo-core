// A purpose's own events and the record-changed signal (_plans/mvp-rework/02-base-conversation.md,
// A5). Asserts:
//   - `purpose.event` is checked against the purpose's registered schema BEFORE the append: an
//     unknown name and a payload that fails are refused (422) and nothing is written; a good one is
//     appended once, as the agent's, with the parsed payload;
//   - `conversation.changed` is a transient kind: it parses as a session event, and the bridge puts
//     it on the wire with seq 0 and never in the log; a kept kind is refused there.

import { isTransientSessionEvent, type SessionEvent, sessionEventSchema } from '@rogo/api-schemas';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ConversationService } from '../../../src/agent-execution/core/conversations/ConversationService.js';
import { FakeConversationStore } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationStore.js';
import {
  registerConversationPurpose,
  resetConversationPurposes,
} from '../../../src/agent-execution/core/ports/ConversationPurposes.port.js';
import { ConversationRefusedError } from '../../../src/agent-execution/core/ports/Conversations.port.js';
import type {
  AgentSessionBacklogProvider,
  AgentSessionInboundHandler,
  AgentSessionTransport,
} from '../../../src/agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import { AgentSessionBridge } from '../../../src/agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import { HostedSessions } from '../../../src/agent-execution/infrastructure/agents/sessions/HostedSessions.js';
import { getLogger } from '../../../src/logger.js';
import { FakeAgentSessionLog } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionLog.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const KEY = 'notes-chat:n-1';
const ADA = 'auth0|ada';

class Transport implements AgentSessionTransport {
  readonly emitted: { room: string; event: SessionEvent }[] = [];
  emit(room: string, event: SessionEvent): void {
    this.emitted.push({ room, event });
  }
  setInboundHandler(_handler: AgentSessionInboundHandler): void {
    // nothing comes in here
  }
  endRoom(): void {
    // not under test
  }
  setBacklogProvider(_provider: AgentSessionBacklogProvider): void {
    // no socket joins here
  }
}

describe('purpose events and conversation.changed', () => {
  let log: FakeAgentSessionLog;
  let transport: Transport;
  let bridge: AgentSessionBridge;
  let service: ConversationService;

  beforeEach(() => {
    log = new FakeAgentSessionLog(createInMemoryStore());
    transport = new Transport();
    const host = new HostedSessions(getLogger(), 10, 0);
    bridge = new AgentSessionBridge(host, transport, getLogger, log);
    host.attachRelay(bridge);
    registerConversationPurpose({
      id: 'notes_chat',
      keyPrefix: 'notes-chat',
      find: (id) =>
        Promise.resolve({
          id,
          purpose: 'notes_chat',
          type: 'note',
          ref: null,
          customerId: null,
          openedBy: ADA,
          state: 'open',
          sessionKey: `notes-chat:${id}`,
          live: false,
        }),
      access: { open: 'any', read: 'any', write: 'any', join: 'any', others: null },
      turnText: (_conv, input) => Promise.resolve(input.text),
      events: { drafted: z.object({ version: z.number().int().positive() }) },
    });
    service = new ConversationService({
      host: () => host,
      log: () => log,
      store: () => new FakeConversationStore(),
      logger: pino({ level: 'silent' }),
    });
  });

  afterEach(() => {
    resetConversationPurposes();
  });

  it('refuses an unknown name and a payload that fails, before anything is written', async () => {
    await expect(service.emitPurposeEvent(KEY, 'nope', { version: 1 })).rejects.toMatchObject({
      code: 'UNKNOWN_EVENT',
      status: 422,
    });
    const invalid = service.emitPurposeEvent(KEY, 'drafted', { version: 'two' });
    await expect(invalid).rejects.toBeInstanceOf(ConversationRefusedError);
    await expect(invalid).rejects.toMatchObject({ code: 'INVALID_EVENT', status: 422 });
    expect(await log.readSince(KEY, 0)).toEqual([]);
    expect(transport.emitted).toEqual([]);
  });

  it('appends a valid one once, as the agent, with the parsed payload', async () => {
    await service.emitPurposeEvent(KEY, 'drafted', { version: 2, extra: 'dropped' }, 'd-2');
    const [stored, ...rest] = await log.readSince(KEY, 0);
    expect(rest).toEqual([]);
    expect(stored).toMatchObject({
      kind: 'purpose.event',
      actor: 'agent',
      purpose: 'notes_chat',
      name: 'drafted',
      refId: 'd-2',
      payload: { version: 2 },
      seq: 1,
    });
    expect(transport.emitted.map((e) => e.event.id)).toEqual([stored?.id]);
  });

  it('conversation.changed is transient: on the wire with seq 0, never in the log', async () => {
    const body = {
      kind: 'conversation.changed' as const,
      actor: 'system' as const,
      conversationId: 'i-1',
    };
    expect(isTransientSessionEvent(body)).toBe(true);
    await bridge.emitTransient('cr-intake:i-1', body);
    expect(transport.emitted).toEqual([
      {
        room: 'agent-session:cr-intake:i-1',
        event: expect.objectContaining({ ...body, seq: 0, ticketId: 'cr-intake:i-1' }) as unknown,
      },
    ]);
    expect(sessionEventSchema.safeParse(transport.emitted[0]?.event).success).toBe(true);
    expect(await log.readSince('cr-intake:i-1', 0)).toEqual([]);
    await expect(
      bridge.emitTransient('cr-intake:i-1', {
        kind: 'system.note',
        actor: 'system',
        level: 'info',
        text: 'kept kinds go through recordOwnerEvent',
      }),
    ).rejects.toThrow('not a transient event');
  });
});
