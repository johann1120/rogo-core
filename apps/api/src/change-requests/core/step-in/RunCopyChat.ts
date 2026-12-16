// Ask a copy (_plans/mvp-rework/04-join-any-session.md, "The chat (steer) and the copy"): a person
// talks to a FORK of a running headless run while the run goes on untouched. Core: ports only.
//
//   - opened at once, when the person asks: a new conversation, purpose `run_copy`, key
//     `run-copy:<conversation>`, its session a fork of the run's own (`HostedSessions.open`'s
//     `{ fork: { from: stepSessionKey(seat) } }`) on the run's harness, model, agent and cwd —
//     read-only built-ins only. Its first turn asks the copy where it is and what it is unsure of,
//     so the person meets a summary rather than an empty thread
//   - only where the harness `forks` (Claude Code; never a harness id), and only with a free
//     subscription slot: where the run holds the only one (Codex's one refresh token) none is free,
//     and no copy is offered
//   - it outlives the run: an idle park releases its slot, and the next message resumes the copy's
//     OWN session (its key's anchor), never a second fork
//   - closed by the person (the step-in `closed`), or by 02's idle rules

import type { Logger } from 'pino';
import {
  type HarnessId,
  harnessCapabilities,
} from '../../../agent-execution/core/domain/execution-profile.js';
import { featureSessionKey } from '../../../agent-execution/core/domain/session-key.js';
import type { ConversationPurpose } from '../../../agent-execution/core/ports/ConversationPurposes.port.js';
import type { ConversationStore } from '../../../agent-execution/core/ports/ConversationStore.port.js';
import {
  ConversationRefusedError,
  type Conversations,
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
import { getLogger } from '../../../logger.js';
import { withRunContext } from '../../../run-context.js';
import type { Agent } from '../../../shared/core/domain/types.js';
import { featureOwner } from '../domain/run-owner.js';
import {
  ChatSlotHolder,
  type ChatSlots,
  chatAgentConfig,
  chatTurnCap,
  RUN_CHAT_ACCESS,
  RUN_COPY_TOOLSETS,
  readOnlyChatParams,
  resumableTuple,
} from './chat-common.js';
import { headlessRunConversationId } from './headless-run.js';

export const RUN_COPY_PURPOSE = 'run_copy';
// The copy's session key prefix and the feature its session is owned by.
export const RUN_COPY_FEATURE = 'run-copy';
export const RUN_COPY_SUBJECT_TYPE = 'step_in';

// What the copy is asked first: where it is, not to carry on.
export const RUN_COPY_OPENING =
  'You are a copy of a run that is still going, made so that a person can ask about it. The ' +
  'run goes on without you: do not carry on with its task, and change nothing. In two or three ' +
  'sentences, say where you are in the task and what you are least sure of; then wait for their ' +
  'questions.';

export function runCopySessionKey(conversationId: string): string {
  return featureSessionKey(RUN_COPY_FEATURE, conversationId);
}

// What a copy's conversation is about.
export interface RunCopyRef {
  readonly changeRequestId: string;
  readonly activityRecordId: string;
  readonly stepInId: string;
  // The run's own key, the fork's source.
  readonly runKey: string;
}

export function runCopyRefOf(ref: unknown): RunCopyRef | null {
  if (ref === null || typeof ref !== 'object') return null;
  const r = ref as Record<string, unknown>;
  const { changeRequestId, activityRecordId, stepInId, runKey } = r;
  if (
    typeof changeRequestId !== 'string' ||
    typeof activityRecordId !== 'string' ||
    typeof stepInId !== 'string' ||
    typeof runKey !== 'string'
  ) {
    return null;
  }
  return { changeRequestId, activityRecordId, stepInId, runKey };
}

// The session a copy was forked from, for the step-in row.
export interface RunCopySource {
  readonly key: string;
  readonly providerSessionId: string;
  readonly harness: string;
  readonly model: string;
  readonly cwd: string;
  readonly agentId: string;
}

export interface RunCopyChatDeps {
  readonly host: () => SessionHost;
  readonly conversations: () => Pick<ConversationStore, 'get' | 'create' | 'close'>;
  // 02's base, for the person's close (row, session, room, then `onClosed`).
  readonly base?: () => Pick<Conversations, 'close'> | undefined;
  readonly anchors: () => Pick<IHostedSessionStore, 'get'> | undefined;
  readonly agentOf: (id: string) => Promise<Agent | null>;
  readonly slots?: () => ChatSlots | undefined;
  readonly newId: () => string;
  readonly logger: Pick<Logger, 'info' | 'warn'>;
  readonly now?: () => Date;
}

export class RunCopyChat {
  private readonly slots: ChatSlotHolder;
  private readonly now: () => Date;

  constructor(private readonly deps: RunCopyChatDeps) {
    this.slots = new ChatSlotHolder(() => deps.slots?.(), deps.logger, 'run-copy');
    this.now = deps.now ?? (() => new Date());
  }

  // Whether a run on this harness can be copied at all: it must fork.
  static offered(harness: string): boolean {
    try {
      return harnessCapabilities(harness as HarnessId).forks;
    } catch (error) {
      getLogger().debug({ err: error, harness }, 'step_in.harness_unknown');
      return false;
    }
  }

  // The copy, opened at once: its conversation, a slot, the fork. Refused (nothing kept) when the
  // run has no session yet, its harness does not fork, or no slot is free.
  // In the change request's frame (run-logging 8.8).
  start(input: {
    stepInId: string;
    changeRequestId: string;
    activityRecordId: string;
    runKey: string;
    by: string;
  }): Promise<{ conversationId: string; source: RunCopySource }> {
    return withRunContext(
      { changeRequestId: input.changeRequestId, activityRecordId: input.activityRecordId },
      () => this.startIn(input),
    );
  }

  private async startIn(input: {
    stepInId: string;
    changeRequestId: string;
    activityRecordId: string;
    runKey: string;
    by: string;
  }): Promise<{ conversationId: string; source: RunCopySource }> {
    const tuple = resumableTuple(await this.deps.anchors()?.get(input.runKey));
    if (tuple === null) {
      throw new ConversationRefusedError(
        'NOT_STARTED',
        'The run has no session to copy yet: try again in a moment',
        409,
      );
    }
    if (!RunCopyChat.offered(tuple.harness)) {
      throw new ConversationRefusedError('NO_FORK', 'A run on this harness cannot be copied', 422);
    }
    const config = await chatAgentConfig(this.deps.agentOf, tuple.agentId);
    const runConversationId = headlessRunConversationId(input.runKey);
    const run =
      runConversationId === null ? null : await this.deps.conversations().get(runConversationId);
    const maxTurns = await chatTurnCap(tuple, config, run?.customerId ?? null);
    const conversationId = this.deps.newId();
    const key = runCopySessionKey(conversationId);
    const harness = tuple.harness as HarnessId;
    if (!(await this.slots.take(conversationId, harness, config.authMode))) {
      throw new ConversationRefusedError(
        'NO_SLOT',
        'No slot of the subscription is free while the run holds one: no copy can be made',
        409,
      );
    }
    try {
      const ref: RunCopyRef = {
        changeRequestId: input.changeRequestId,
        activityRecordId: input.activityRecordId,
        stepInId: input.stepInId,
        runKey: input.runKey,
      };
      await this.deps.conversations().create({
        id: conversationId,
        purpose: RUN_COPY_PURPOSE,
        type: RUN_COPY_SUBJECT_TYPE,
        ref,
        customerId: run?.customerId ?? null,
        openedBy: input.by,
        activityType: run?.activityType ?? null,
        agentId: tuple.agentId,
        sessionKey: key,
      });
      // 11 R5: the Rogo toolsets the purpose offers the person who asked for the copy.
      const view = toolsetsWired() ? await this.find(conversationId) : null;
      const mounted =
        view === null
          ? NOTHING_MOUNTED
          : await mountFor(
              { conversation: view, opener: input.by, model: tuple.model },
              (error) => {
                this.deps.logger.warn({ key, err: error }, 'run_copy.toolsets_failed');
              },
            );
      await this.deps.host().open({
        key,
        owner: featureOwner(RUN_COPY_FEATURE, conversationId, run?.customerId ?? ''),
        harness,
        fork: { from: input.runKey },
        maxBudgetUsd: config.maxBudgetUsd,
        agentId: tuple.agentId,
        params: withToolsets(
          readOnlyChatParams(tuple, config, key, RUN_COPY_OPENING, maxTurns),
          mounted,
        ),
      });
    } catch (error) {
      await this.slots.release(conversationId);
      await this.deps.conversations().close(conversationId, this.now());
      throw error;
    }
    this.deps.logger.info(
      { key, conversationId, from: input.runKey, stepInId: input.stepInId },
      'run_copy.opened',
    );
    return { conversationId, source: { key: input.runKey, ...tuple } };
  }

  // A re-open after an idle park: the copy's own session, resumed (its key has its own anchor
  // now, so the host forks nothing).
  open(conv: ConversationView, firstMessage: string): Promise<void> {
    const ref = runCopyRefOf(conv.ref);
    if (ref === null) return this.openIn(conv, firstMessage);
    return withRunContext(
      { changeRequestId: ref.changeRequestId, activityRecordId: ref.activityRecordId },
      () => this.openIn(conv, firstMessage),
    );
  }

  private async openIn(conv: ConversationView, firstMessage: string): Promise<void> {
    const ref = runCopyRefOf(conv.ref);
    const tuple = resumableTuple(await this.deps.anchors()?.get(conv.sessionKey));
    if (ref === null || tuple === null) {
      throw new ConversationRefusedError('NOT_RESUMABLE', 'The copy left no session', 409);
    }
    const config = await chatAgentConfig(this.deps.agentOf, tuple.agentId);
    const maxTurns = await chatTurnCap(tuple, config, conv.customerId);
    const harness = tuple.harness as HarnessId;
    if (!(await this.slots.take(conv.id, harness, config.authMode))) {
      throw new Error('No slot of the subscription is free: the copy waits for one; try again');
    }
    const mounted = toolsetsWired()
      ? await mountFor({ conversation: conv, model: tuple.model }, (error) => {
          this.deps.logger.warn({ key: conv.sessionKey, err: error }, 'run_copy.toolsets_failed');
        })
      : NOTHING_MOUNTED;
    try {
      await this.deps.host().open({
        key: conv.sessionKey,
        owner: featureOwner(RUN_COPY_FEATURE, conv.id, conv.customerId ?? ''),
        harness,
        fork: { from: ref.runKey },
        maxBudgetUsd: config.maxBudgetUsd,
        agentId: tuple.agentId,
        params: withToolsets(
          readOnlyChatParams(tuple, config, conv.sessionKey, firstMessage, maxTurns),
          mounted,
        ),
      });
    } catch (error) {
      await this.slots.release(conv.id);
      throw error;
    }
  }

  // The person closed the copy: 02's base close (row, session, room, then `onClosed`).
  async close(conversationId: string, by: string): Promise<void> {
    const base = this.deps.base?.();
    if (base === undefined) {
      const key = runCopySessionKey(conversationId);
      if (this.deps.host().isOpen(key)) await this.deps.host().close(key);
      await this.deps.conversations().close(conversationId, this.now());
    } else {
      await base.close(conversationId, by);
    }
    await this.slots.release(conversationId);
  }

  async find(id: string): Promise<ConversationView | null> {
    const row = await this.deps.conversations().get(id);
    if (row?.purpose !== RUN_COPY_PURPOSE) return null;
    const sessionKey = row.sessionKey ?? runCopySessionKey(row.id);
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

  // The purpose `run_copy` on 02's interface.
  purpose(): ConversationPurpose {
    return {
      id: RUN_COPY_PURPOSE,
      keyPrefix: RUN_COPY_FEATURE,
      find: (id) => this.find(id),
      access: RUN_CHAT_ACCESS,
      // A copy is a plain chat: a message typed mid-answer waits for the answer.
      defaultPriority: 'next',
      accept: (conv) => {
        if (conv.state !== 'open') {
          throw new ConversationRefusedError('CLOSED', 'This copy is closed', 409);
        }
        return Promise.resolve();
      },
      turnText: (_conv, input) => Promise.resolve(input.text),
      reopen: (conv, firstMessage) => this.open(conv, firstMessage),
      toolsets: () => RUN_COPY_TOOLSETS,
      onParked: async (key) => {
        await this.slots.release(key.slice(RUN_COPY_FEATURE.length + 1));
      },
      onClosed: async (conv) => {
        await this.slots.release(conv.id);
      },
    };
  }
}
