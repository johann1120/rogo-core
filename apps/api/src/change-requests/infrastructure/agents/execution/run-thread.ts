// A headless run's thread, as the executor opens it (_plans/mvp-rework/04-join-any-session.md,
// "Watching a headless run"): the run's events logged under its session key and relayed to the
// api, and the chain's `headless_run` conversation row, created at its first attempt. Only for a
// headless run with a seat — a run with none has no session key, and a session-mode step's session
// is a conversation of its own already. Best-effort throughout: a run nobody can watch still runs.

import type { AgentConfig } from '../../../../agent-execution/core/domain/agent.js';
import {
  type SessionSeat,
  seatSessionKey,
} from '../../../../agent-execution/core/domain/session-anchor.js';
import { findAgentSessionLog } from '../../../../agent-execution/core/ports/AgentSessionLog.port.js';
import { findConversationStore } from '../../../../agent-execution/core/ports/ConversationStore.port.js';
import { findSessionEventRelay } from '../../../../agent-execution/core/ports/SessionEventRelay.port.js';
import type { SessionEventBody } from '../../../../agent-execution/core/ports/session-tools.js';
import { HeadlessRunEventLog } from '../../../../agent-execution/infrastructure/agents/sessions/HeadlessRunEventLog.js';
import { getLogger } from '../../../../logger.js';
import {
  HEADLESS_RUN_PURPOSE,
  HEADLESS_RUN_SUBJECT_TYPE,
  headlessRunConversationId,
} from '../../../core/step-in/headless-run.js';

export interface RunThread {
  readonly key: string;
  readonly conversationId: string;
  readonly onEvent: (body: SessionEventBody) => void;
  // What is queued is written.
  flush(): Promise<void>;
}

export interface RunThreadInput {
  readonly seat: SessionSeat | undefined;
  readonly agentConfig: Pick<AgentConfig, 'mode' | 'id'>;
  readonly activityRecordId: string;
  readonly activityType: string;
  readonly changeRequestId: string;
  readonly customerId: string | null;
}

export async function openRunThread(input: RunThreadInput): Promise<RunThread | undefined> {
  const log = findAgentSessionLog();
  if (input.seat === undefined || input.agentConfig.mode !== 'headless' || log === undefined) {
    return undefined;
  }
  const key = seatSessionKey(input.seat);
  const conversationId = headlessRunConversationId(key);
  if (conversationId === null) return undefined;
  await ensureConversation(conversationId, key, input);
  const events = new HeadlessRunEventLog(key, `run-${input.activityRecordId}`, {
    log,
    ...withRelay(),
    logger: getLogger(),
  });
  return {
    key,
    conversationId,
    onEvent: events.onEvent,
    flush: () => events.flush(),
  };
}

function withRelay(): { relay?: NonNullable<ReturnType<typeof findSessionEventRelay>> } {
  const relay = findSessionEventRelay();
  return relay === undefined ? {} : { relay };
}

// The chain's conversation: written once, at its first headless attempt.
async function ensureConversation(
  conversationId: string,
  key: string,
  input: RunThreadInput,
): Promise<void> {
  const store = findConversationStore();
  if (store === undefined) return;
  try {
    if ((await store.get(conversationId)) !== null) return;
    await store.create({
      id: conversationId,
      purpose: HEADLESS_RUN_PURPOSE,
      type: HEADLESS_RUN_SUBJECT_TYPE,
      ref: { changeRequestId: input.changeRequestId, activityRecordId: input.activityRecordId },
      customerId: input.customerId,
      openedBy: null,
      activityType: input.activityType,
      agentId: input.agentConfig.id,
      sessionKey: key,
    });
  } catch (error) {
    // A second attempt racing the first: the row is there either way.
    getLogger().warn({ key, err: error }, 'headless_run.conversation.create_failed');
  }
}
