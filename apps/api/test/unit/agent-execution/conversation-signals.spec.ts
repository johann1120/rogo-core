// A record changed outside a session reaches its conversation's room
// (_plans/mvp-rework/02-base-conversation.md, A5): the `rogo-conversations` group's consumer maps an
// `intake` work signal to `agent-session:cr-intake:<id>` as a transient `conversation.changed`, over
// the real bridge; other subjects are skipped, and a failed emit never stops the loop.

import type { SessionEvent } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';

import type {
  AgentSessionBacklogProvider,
  AgentSessionInboundHandler,
  AgentSessionTransport,
} from '../../../src/agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import { AgentSessionBridge } from '../../../src/agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import { HostedSessions } from '../../../src/agent-execution/infrastructure/agents/sessions/HostedSessions.js';
import { ConversationSignalConsumer } from '../../../src/agent-execution/infrastructure/events/ConversationSignalConsumer.js';
import { getLogger } from '../../../src/logger.js';
import { FakeAgentSessionLog } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionLog.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import {
  CONVERSATIONS_GROUP,
  setupConsumerGroups,
} from '../../../src/shared/infrastructure/events/setupConsumerGroups.js';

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

function wired() {
  const transport = new Transport();
  const log = new FakeAgentSessionLog(createInMemoryStore());
  const bridge = new AgentSessionBridge(
    new HostedSessions(getLogger(), 10, 0),
    transport,
    getLogger,
    log,
  );
  const warn = vi.fn();
  const consumer = new ConversationSignalConsumer({
    emit: (key, body) => bridge.emitTransient(key, body),
    logger: { warn },
  });
  return { transport, log, consumer, warn };
}

describe('conversation signals', () => {
  it("tells an intake's room that its record changed, transiently", async () => {
    const { transport, log, consumer } = wired();
    await consumer.signal({ subject: { type: 'intake', id: 'i-1' } });
    expect(transport.emitted).toEqual([
      {
        room: 'agent-session:cr-intake:i-1',
        event: expect.objectContaining({
          kind: 'conversation.changed',
          actor: 'system',
          conversationId: 'i-1',
          seq: 0,
        }) as unknown,
      },
    ]);
    expect(await log.readSince('cr-intake:i-1', 0)).toEqual([]);
  });

  it('skips subjects with no conversation room', async () => {
    const { transport, consumer } = wired();
    for (const type of ['change_request', 'work_item', 'dispatch']) {
      await consumer.signal({ subject: { type, id: 'x' } });
    }
    expect(transport.emitted).toEqual([]);
  });

  it('logs a failed emit and goes on', async () => {
    const warn = vi.fn();
    const consumer = new ConversationSignalConsumer({
      emit: () => Promise.reject(new Error('no room')),
      logger: { warn },
    });
    await expect(consumer.signal({ subject: { type: 'intake', id: 'i-2' } })).resolves.toBe(
      undefined,
    );
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'cr-intake:i-2' }),
      'conversation.changed.emit_failed',
    );
  });

  it('has its own group on the work signals stream', async () => {
    const created: string[][] = [];
    const redis = {
      xgroup: (...args: string[]) => {
        created.push(args);
        return Promise.resolve('OK');
      },
    };
    await setupConsumerGroups(redis as never);
    expect(created).toContainEqual(
      expect.arrayContaining(['CREATE', 'rogo:work-signals', CONVERSATIONS_GROUP]),
    );
  });
});
