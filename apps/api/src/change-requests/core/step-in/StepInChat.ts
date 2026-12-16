// The chat on a stopped run (_plans/mvp-rework/04-join-any-session.md, "The chat (steer)"): the
// run's `headless_run` conversation, on 02's purpose interface. Core: ports only.
//
//   - open, on the person's first message — never at the stop, so no slot or lease is held while
//     nobody talks: a hosted session on the conversation's key (`stepSessionKey(seat)`, 01),
//     resuming that key's own anchor — its harness, model, agent and cwd, so 01's tuple matches and
//     the session is the run's, with its full context. Read-only built-ins only (Read, Grep,
//     Glob): no contract tools, no submit — the person says what to do, the carried-on run does it
//   - a write needs an open hold (`ChatHolds`): here a stopped steer on the conversation, in 05 a
//     run's ask of the person (`registerChatHold('ask', …)`), open until the ask is claimed
//   - on a subscription harness the chat holds a slot of the subscription while its session is
//     live (holder `step-in:<conversation>`): released on park, close and carry on. None free →
//     the open fails and says so; the message waits for the next open
//   - `closeDriver`: the live session closed before a carry-on (lease and slot released);
//     idempotent with none live, refused `CHAT_MID_TURN` while a turn is in flight
//   - `closeChat`: the step-in ended (superseded): its session goes, whatever it was doing
//
// A harness whose look-only runs are `checked` (Codex) would chat in a throwaway copy of the
// worktree. Step 8's spike could not prove a resume in another cwd that leaves the anchor's tuple
// alone (codex-acp was not installed where it ran: UNVERIFIED), so such a run offers no steer chat:
// the person still steps in and carries on with a message.

import type { Logger } from 'pino';
import type { HarnessId } from '../../../agent-execution/core/domain/execution-profile.js';
import { harnessCapabilities } from '../../../agent-execution/core/domain/execution-profile.js';
import type { IAgentSessionLog } from '../../../agent-execution/core/ports/AgentSessionLog.port.js';
import type { ConversationPurpose } from '../../../agent-execution/core/ports/ConversationPurposes.port.js';
import type { ConversationStore } from '../../../agent-execution/core/ports/ConversationStore.port.js';
import {
  ConversationRefusedError,
  type ConversationView,
} from '../../../agent-execution/core/ports/Conversations.port.js';
import {
  mountFor,
  NOTHING_MOUNTED,
  toolsetsWired,
  withToolsets,
} from '../../../agent-execution/core/ports/ConversationToolsets.port.js';
import type { IHostedSessionStore } from '../../../agent-execution/core/ports/HostedSessionStore.port.js';
import type { SessionHost } from '../../../agent-execution/core/ports/SessionHost.port.js';
import { withRunContext } from '../../../run-context.js';
import type { Agent } from '../../../shared/core/domain/types.js';
import { featureOwner } from '../domain/run-owner.js';
import { type ChatHoldTarget, openChatHolds } from '../ports/ChatHolds.port.js';
import type { IStepIns, StepInRow } from '../ports/StepIns.port.js';
import {
  ChatSlotHolder,
  type ChatSlots,
  chatAgentConfig,
  chatTurnCap,
  RUN_CHAT_ACCESS,
  readOnlyChatParams,
  resumableTuple,
  STEP_IN_TOOLSETS,
} from './chat-common.js';
import {
  HEADLESS_RUN_PURPOSE,
  headlessRunConversationId,
  headlessRunRefOf,
  headlessRunSessionKey,
} from './headless-run.js';

// The feature a stopped run's chat session is owned by: the key's own prefix.
export const STEP_IN_CHAT_FEATURE = 'step';

// What a live turn says on the transcript.
const IN_A_TURN: ReadonlySet<string> = new Set(['thinking', 'streaming', 'waiting_owner']);

export interface StepInChatDeps {
  readonly host: () => SessionHost;
  readonly conversations: () => Pick<ConversationStore, 'get'>;
  readonly anchors: () => Pick<IHostedSessionStore, 'get'> | undefined;
  readonly log: () => Pick<IAgentSessionLog, 'readLatest'>;
  readonly stepIns: () => Pick<IStepIns, 'listForChangeRequest'>;
  readonly agentOf: (id: string) => Promise<Agent | null>;
  readonly slots?: () => ChatSlots | undefined;
  readonly logger: Pick<Logger, 'info' | 'warn'>;
}

export class StepInChat {
  // The subscription slot each conversation's live session holds.
  private readonly slots: ChatSlotHolder;

  constructor(private readonly deps: StepInChatDeps) {
    this.slots = new ChatSlotHolder(() => deps.slots?.(), deps.logger, 'step-in');
  }

  // The conversation by its id, as 02's base sees it.
  async find(id: string): Promise<ConversationView | null> {
    const row = await this.deps.conversations().get(id);
    if (row?.purpose !== HEADLESS_RUN_PURPOSE) return null;
    const sessionKey = row.sessionKey ?? headlessRunSessionKey(row.id);
    return {
      id: row.id,
      purpose: row.purpose,
      type: row.type,
      ref: row.ref,
      customerId: row.customerId,
      openedBy: row.openedBy,
      state: row.state,
      sessionKey,
      live: this.deps.host().isOpen(sessionKey),
    };
  }

  // A write is taken only while a hold is open on the conversation.
  async accept(conv: ConversationView): Promise<void> {
    const target = holdTargetOf(conv);
    const holds = target === null ? [] : await openChatHolds(target);
    if (holds.length === 0) {
      throw new ConversationRefusedError(
        'NO_HOLD',
        'You can talk to the run once it has stopped for you',
        409,
      );
    }
  }

  // The session, opened on the person's first message, resuming the run's own anchor. In the
  // change request's frame (run-logging 8.8).
  open(conv: ConversationView, firstMessage: string): Promise<void> {
    const target = holdTargetOf(conv);
    if (target === null) return this.openIn(conv, firstMessage);
    return withRunContext(
      { changeRequestId: target.changeRequestId, activityRecordId: target.activityRecordId },
      () => this.openIn(conv, firstMessage),
    );
  }

  private async openIn(conv: ConversationView, firstMessage: string): Promise<void> {
    const key = conv.sessionKey;
    const tuple = resumableTuple(await this.deps.anchors()?.get(key));
    if (tuple === null) {
      throw new ConversationRefusedError(
        'NOT_RESUMABLE',
        'The run left no session to talk to',
        409,
      );
    }
    const harness = tuple.harness as HarnessId;
    if (harnessCapabilities(harness).readOnly === 'checked') {
      throw new ConversationRefusedError(
        'NOT_AVAILABLE',
        'Talking to a run on this harness is not available yet',
        409,
      );
    }
    const config = await chatAgentConfig(this.deps.agentOf, tuple.agentId);
    const maxTurns = await chatTurnCap(tuple, config, conv.customerId);
    if (!(await this.slots.take(conv.id, harness, config.authMode))) {
      throw new Error('No slot of the subscription is free: the chat waits for one; try again');
    }
    // 11 R5: the Rogo toolsets the purpose offers the person, through 12's guard.
    const mounted = toolsetsWired()
      ? await mountFor({ conversation: conv, model: tuple.model }, (error) => {
          this.deps.logger.warn({ key, err: error }, 'step_in.chat.toolsets_failed');
        })
      : NOTHING_MOUNTED;
    try {
      await this.deps.host().open({
        key,
        owner: featureOwner(STEP_IN_CHAT_FEATURE, conv.id, conv.customerId ?? ''),
        harness,
        maxBudgetUsd: config.maxBudgetUsd,
        agentId: tuple.agentId,
        params: withToolsets(
          readOnlyChatParams(tuple, config, key, firstMessage, maxTurns),
          mounted,
        ),
      });
    } catch (error) {
      await this.slots.release(conv.id);
      throw error;
    }
    this.deps.logger.info({ key, conversationId: conv.id }, 'step_in.chat.opened');
  }

  // Before a carry-on: the chat's live session closed, its lease and slot released.
  async closeDriver(stepIn: StepInRow): Promise<void> {
    if (stepIn.conversationId === null) return;
    await this.closeDriverOf(stepIn.conversationId);
  }

  // Before an answer to a run's ask is accepted (05-asking-the-person), or a carry-on: the
  // conversation's live session closed; idempotent with none live, refused mid-turn.
  async closeDriverOf(conversationId: string): Promise<void> {
    const key = headlessRunSessionKey(conversationId);
    if (!this.deps.host().isOpen(key)) {
      await this.slots.release(conversationId);
      return;
    }
    if (await this.midTurn(key)) {
      throw new ConversationRefusedError(
        'CHAT_MID_TURN',
        'The run is still answering you: carry on once it has',
        409,
      );
    }
    await this.deps.host().close(key);
    await this.slots.release(conversationId);
  }

  // Whether the step's session can be talked to (05's "Talk about it"): an anchor with a provider
  // session on a harness whose runs are not look-only copies — what `open` would resume.
  async talkable(
    sessionKey: string,
  ): Promise<
    { ok: true; conversationId: string } | { ok: false; why: 'look_only' | 'no_session' }
  > {
    const conversationId = headlessRunConversationId(sessionKey);
    const tuple = resumableTuple(await this.deps.anchors()?.get(sessionKey));
    if (conversationId === null || tuple === null) return { ok: false, why: 'no_session' };
    if (harnessCapabilities(tuple.harness as HarnessId).readOnly === 'checked') {
      return { ok: false, why: 'look_only' };
    }
    return { ok: true, conversationId };
  }

  // The step-in ended (a redo, a cancel, a failure): its session goes, whatever it was doing. The
  // conversation stays: it is the run's thread, readable, and a later step-in of the same chain
  // talks in it again.
  async closeChat(stepIn: StepInRow): Promise<void> {
    if (stepIn.conversationId === null) return;
    const key = headlessRunSessionKey(stepIn.conversationId);
    if (this.deps.host().isOpen(key)) await this.deps.host().close(key);
    await this.slots.release(stepIn.conversationId);
  }

  // The session was parked (02's idle park) or closed: its slot goes. The step-in stays.
  async released(conversationId: string): Promise<void> {
    await this.slots.release(conversationId);
  }

  // The purpose `headless_run` on 02's interface.
  purpose(): ConversationPurpose {
    return {
      id: HEADLESS_RUN_PURPOSE,
      keyPrefix: STEP_IN_CHAT_FEATURE,
      find: (id) => this.find(id),
      access: RUN_CHAT_ACCESS,
      // Each message steers at once: the person is talking with a stopped run.
      defaultPriority: 'now',
      accept: (conv) => this.accept(conv),
      turnText: (_conv, input) => Promise.resolve(input.text),
      reopen: (conv, firstMessage) => this.open(conv, firstMessage),
      toolsets: () => STEP_IN_TOOLSETS,
      onParked: async (key) => {
        await this.released(key.slice(STEP_IN_CHAT_FEATURE.length + 1));
      },
      onClosed: async (conv) => {
        await this.released(conv.id);
      },
    };
  }

  // The `step_in` hold: a stopped steer on the conversation.
  async holdOpen(target: ChatHoldTarget): Promise<boolean> {
    const rows = await this.deps.stepIns().listForChangeRequest(target.changeRequestId);
    return rows.some(
      (row) =>
        row.mode === 'steer' &&
        row.outcome === 'stopped' &&
        row.conversationId === target.conversationId,
    );
  }

  // A turn in flight: the transcript's latest status says the session is working.
  private async midTurn(key: string): Promise<boolean> {
    const tail = await this.deps.log().readLatest(key, 50);
    const latest = tail.findLast((event) => event.kind === 'session.status');
    return latest?.kind === 'session.status' && IN_A_TURN.has(latest.status);
  }
}

function holdTargetOf(conv: ConversationView): ChatHoldTarget | null {
  const ref = headlessRunRefOf(conv.ref);
  if (ref === null) return null;
  return {
    changeRequestId: ref.changeRequestId,
    conversationId: conv.id,
    activityRecordId: ref.activityRecordId,
  };
}
