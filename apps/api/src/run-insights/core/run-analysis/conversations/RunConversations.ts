// Conversations about runs (_plans/cr-retro/run-analysis-service.md, 7.2): a hosted session on the
// agent assigned to `run_conversation`, with the record tools and read-only checkouts of the run's
// code; a person tells it questions and each one is an analysis of its own, answered by the turn
// that answers it. Hosted sessions take no subscription slot (operator decision, 2026-10-04).
// Every way a turn can end closes its analysis: answered at turn end, failed on an error, a park,
// a close, or a restart (`recover`).
//
// On the base conversation (_plans/mvp-rework/03-move-chats-onto-base.md, step 4): a question goes
// through the base's `deliver` (echoed into the transcript, queued behind the turn in progress, a
// parked session re-opened in the background), with the analysis it is recorded as; the
// `run_conversation` purpose (`purpose.ts`) calls back into `queued`, `reopen` and `closed`. Each
// turn's owner is said in the transcript (`turn.owner`), so a page folds streamed text under the
// follow-up it answers.

import { randomUUID } from 'node:crypto';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';
import { agentConfigForAssignment } from '../../../../agent-execution/core/domain/mapAgentToConfig.js';
import { fastForRun } from '../../../../agent-execution/core/domain/run-effort.js';
import {
  sessionCapScope,
  sessionTurnCapAt,
} from '../../../../agent-execution/core/domain/session-caps.js';
import { featureSessionKey } from '../../../../agent-execution/core/domain/session-key.js';
import type { ConversationStore as BaseConversationStore } from '../../../../agent-execution/core/ports/ConversationStore.port.js';
import {
  ConversationRefusedError as BaseRefusedError,
  type Conversations,
  type ConversationView,
} from '../../../../agent-execution/core/ports/Conversations.port.js';
import {
  type MountedToolsets,
  mountFor,
  NOTHING_MOUNTED,
  toolsetsWired,
  withToolsets,
} from '../../../../agent-execution/core/ports/ConversationToolsets.port.js';
import type {
  HostedTurn,
  SessionHost,
  SessionParkReason,
} from '../../../../agent-execution/core/ports/SessionHost.port.js';
import { featureOwner } from '../../../../change-requests/core/domain/run-owner.js';
import {
  READ_ONLY_DISALLOWED_TOOLS,
  toolWireName,
} from '../../../../change-requests/core/structured-contract/index.js';
import type { Agent } from '../../../../shared/core/domain/types.js';
import type { StoredRecord } from '../../run-record/domain/records.js';
import type { Analysis } from '../domain/analysis.js';
import { type Asker, askerId, customerScopeOf } from '../domain/asker.js';
import type { Conversation } from '../domain/conversation.js';
import { type RunScope, ScopeUnresolvedError } from '../domain/scope.js';
import { TARGET_CODE } from '../kinds/kind.js';
import { checkoutPlansOf } from '../model/checkout-plans.js';
import type { RunAnalysisReads } from '../model/reads.js';
import { buildRecordTools, RECORD_TOOL_IDS, RECORD_TOOLS_SERVER } from '../model/record-tools.js';
import type { AnalysisStore } from '../ports/AnalysisStore.port.js';
import type { ConversationStore } from '../ports/ConversationStore.port.js';
import type { RunCheckouts } from '../ports/RunCheckouts.port.js';

export const RUN_ANALYSIS_SESSION_FEATURE = 'run-analysis';
export const RUN_CONVERSATION_ACTIVITY = 'run_conversation';
// The `kind` an analysis told in a conversation is stored under.
export const CONVERSATION_KIND = 'run_conversation';
// The base conversation's purpose id (_plans/mvp-rework/03-move-chats-onto-base.md): the `purpose`
// column of a conversation's row in `agent_execution.conversations`.
export const RUN_CONVERSATION_PURPOSE = 'run_conversation';
// The purpose event that says whose answer the turn starting now is (null: the opening turn).
export const TURN_OWNER_EVENT = 'turn.owner';

const READ_TOOLS = ['Read', 'Grep', 'Glob'];

export class ConversationRefusedError extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'CLOSED' | 'OUTSIDE_CUSTOMER' | 'NO_AGENT',
    message: string,
  ) {
    super(message);
    this.name = 'ConversationRefusedError';
  }
}

export interface RunConversationsDeps {
  conversations: ConversationStore;
  // The base conversation's rows (03, 1.0): each conversation has one beside its own record.
  rows: () => BaseConversationStore;
  // The base conversation (03, 4.2): questions are delivered through it, and a close is its.
  base: () => Conversations;
  analyses: AnalysisStore;
  host: () => SessionHost;
  reads: () => RunAnalysisReads;
  checkouts: RunCheckouts;
  agentFor: (repositoryId: string | null) => Promise<string | null>;
  agentOf: (agentId: string) => Promise<Agent | null>;
  readBudget: number;
  logger: Logger;
  newId?: () => string;
}

export class RunConversations {
  // Which analysis each turn still to end answers, oldest first, per conversation; null for a
  // turn no question owns (the opening one). In memory: a restart fails what was running.
  private readonly turns = new Map<string, (string | null)[]>();
  // Questions asked while a turn ran, sent when it ends (`tell`): analysis id → what to send.
  private readonly held = new Map<string, { question: string; by: string }>();
  private readonly newId: () => string;

  constructor(private readonly deps: RunConversationsDeps) {
    this.newId = deps.newId ?? (() => randomUUID());
  }

  // Opens the conversation's hosted session over a resolved scope.
  async open(scope: RunScope, asker: Asker, opts: { primer?: string } = {}): Promise<Conversation> {
    const records = await this.recordsOf(scope);
    const first = records.at(0);
    if (first === undefined) throw new ScopeUnresolvedError('the conversation names no record');
    const id = this.newId();
    const agentId = await this.deps.agentFor(first.repositoryId);
    if (agentId === null) {
      throw new ConversationRefusedError(
        'NO_AGENT',
        `no agent is assigned to ${RUN_CONVERSATION_ACTIVITY}`,
      );
    }
    const conversation = await this.deps.conversations.create({
      id,
      asker,
      customerId: customerScopeOf(asker) ?? first.customerId,
      changeRequestId: first.changeRequestId,
      recordIds: records.map((r) => r.id),
      sessionKey: featureSessionKey(RUN_ANALYSIS_SESSION_FEATURE, id),
      agentId,
      primer: opts.primer ?? null,
    });
    await this.deps.rows().create({
      id,
      purpose: RUN_CONVERSATION_PURPOSE,
      type: 'run_record',
      ref: { recordIds: conversation.recordIds, changeRequestId: conversation.changeRequestId },
      customerId: conversation.customerId,
      openedBy: askerId(asker),
      activityType: RUN_CONVERSATION_ACTIVITY,
      agentId,
      sessionKey: conversation.sessionKey,
    });
    this.turns.set(id, [null]);
    await this.openSession(conversation, records, introOf(conversation));
    await this.sayOwner(conversation.sessionKey, null);
    return conversation;
  }

  // A question into the conversation: an analysis, running until the turn that answers it ends.
  // Delivered through the base, which echoes it and queues it behind the turn in progress, or
  // re-opens a parked session with it in the background (`reopen`).
  async tell(conversationId: string, question: string, asker: Asker): Promise<Analysis> {
    const conversation = await this.openConversation(conversationId, asker);
    const analysis = await this.deps.analyses.create({
      id: this.newId(),
      asker,
      customerId: conversation.customerId,
      changeRequestId: conversation.changeRequestId,
      conversationId,
      scopeRequest: { recordIds: conversation.recordIds },
      recordIds: conversation.recordIds,
      analyst: 'model',
      checks: null,
      kind: CONVERSATION_KIND,
      question,
      state: 'running',
    });
    // A turn is running (03 by-hand run): a message sent now is taken into that turn by the
    // harness, which then ends once for two questions and every answer after lands one off. So
    // the question waits on the turn map and goes out when the turn before it ends.
    if ((this.turns.get(conversationId)?.length ?? 0) > 0) {
      this.turns.get(conversationId)?.push(analysis.id);
      this.held.set(analysis.id, { question, by: askerId(asker) });
      return analysis;
    }
    await this.send(conversation, analysis.id, question, askerId(asker));
    return analysis;
  }

  // A question delivered through the base, which echoes it (and re-opens a parked session with it).
  private async send(
    conversation: Conversation,
    analysisId: string,
    question: string,
    by: string,
  ): Promise<void> {
    const conversationId = conversation.id;
    try {
      await this.deps.base().deliver(conversation.sessionKey, {
        text: question,
        by,
        context: { analysisId },
      });
    } catch (error) {
      // Not taken: the question has no turn coming.
      this.dropFromTurns(conversationId, analysisId);
      await this.deps.analyses.end(analysisId, {
        state: 'failed',
        error: errorMessage(error),
      });
      if (
        error instanceof BaseRefusedError &&
        (error.code === 'CLOSED' || error.code === 'NOT_FOUND')
      ) {
        throw new ConversationRefusedError(error.code, error.message);
      }
      throw error;
    }
  }

  // The purpose's `accept` (03, 4.2): the question's analysis joins the turns still to end. When
  // none was waiting, the next turn is its own, so the transcript says so.
  async queued(conversationId: string, analysisId: string): Promise<void> {
    const queue = this.turns.get(conversationId) ?? [];
    // A held question is on the map already, in its place; its turn's owner was said at its send.
    if (queue.includes(analysisId)) return;
    queue.push(analysisId);
    this.turns.set(conversationId, queue);
    if (queue.length === 1) {
      const conversation = await this.deps.conversations.get(conversationId);
      if (conversation !== null) await this.sayOwner(conversation.sessionKey, analysisId);
    }
  }

  // The purpose's `reopen` (03, 4.2), run by the base off the request: the turn map is the
  // questions asked since the park, oldest first — a park ended the old session's turns (`parked`)
  // — so every question asked meanwhile keeps its analysis; then the session opens with the first
  // message, which is the first of them.
  async reopen(conversationId: string, firstMessage: string): Promise<void> {
    const conversation = await this.deps.conversations.get(conversationId);
    if (conversation === null) {
      throw new ConversationRefusedError('NOT_FOUND', `no conversation ${conversationId}`);
    }
    const order = (this.turns.get(conversationId) ?? []).filter((id): id is string => id !== null);
    this.turns.set(conversationId, order);
    await this.openSession(
      conversation,
      await this.recordsOf({ records: [] }, conversation),
      firstMessage,
    );
    await this.sayOwner(conversation.sessionKey, order[0] ?? null);
  }

  // The conversation's end, through the base: its row closed, its session closed, its room ended,
  // then `closed` (the purpose's `onClosed`). False when it was not open.
  async close(conversationId: string): Promise<boolean> {
    const conversation = await this.deps.conversations.get(conversationId);
    if (conversation === null) return false;
    const wasOpen = conversation.state === 'open';
    try {
      await this.deps.base().close(conversationId, null);
    } catch (error) {
      if (!(error instanceof BaseRefusedError && error.code === 'NOT_FOUND')) throw error;
      // No base row (none should be left after the backfill): close what is its own.
      await this.deps
        .host()
        .close(conversation.sessionKey)
        .catch((closeError: unknown) => {
          this.deps.logger.warn(
            { conversationId, err: closeError },
            'run_conversation.close_failed',
          );
        });
      await this.closed(conversationId);
    }
    return wasOpen;
  }

  // The purpose's `onClosed`: the record closed, what was running failed, the checkouts released.
  async closed(conversationId: string): Promise<void> {
    await this.deps.conversations.close(conversationId);
    await this.failRunning(conversationId, 'the conversation was closed');
    this.turns.delete(conversationId);
    await this.deps.checkouts.release(conversationId).catch((error: unknown) => {
      this.deps.logger.warn(
        { conversationId, err: error },
        'run_conversation.checkouts.unreleased',
      );
    });
  }

  // After a restart: whatever was running has no turn to end it any more.
  async recover(): Promise<number> {
    let failed = 0;
    for (const conversation of await this.deps.conversations.listOpen(500)) {
      failed += await this.failRunning(conversation.id, 'interrupted: the api restarted');
    }
    return failed;
  }

  // A session parked while a turn ran: its question has no answer coming. The old session's turns
  // end with it either way, so the session opened again answers only what is asked after (03,
  // 4.2: the re-open's turn map). An idle park fails nothing: what was left running stays running
  // until a close or a restart's recover ends it.
  async parked(key: string, why: SessionParkReason): Promise<void> {
    const conversationId = key.slice(RUN_ANALYSIS_SESSION_FEATURE.length + 1);
    const waiting = (this.turns.get(conversationId) ?? []).filter(
      (id): id is string => id !== null && this.held.has(id),
    );
    this.turns.delete(conversationId);
    // Questions still held for a turn of the parked session go out now; the first re-opens it.
    const conversation =
      waiting.length === 0 ? null : await this.deps.conversations.get(conversationId);
    for (const id of waiting) {
      const held = this.held.get(id);
      this.held.delete(id);
      if (conversation === null || held === undefined) continue;
      await this.send(conversation, id, held.question, held.by).catch((error: unknown) => {
        this.deps.logger.warn({ conversationId, err: error }, 'run_conversation.held_unsent');
      });
    }
    if (why === 'idle') return;
    await this.failRunning(conversationId, `the session stopped: ${why}`);
  }

  // Who may join the conversation's session room: anyone while it is open.
  async joinAllowed(conversationId: string): Promise<boolean> {
    const conversation = await this.deps.conversations.get(conversationId);
    return conversation?.state === 'open';
  }

  async get(conversationId: string): Promise<Conversation | null> {
    return this.deps.conversations.get(conversationId);
  }

  // ── turns ──

  async turnEnded(conversationId: string, turn: HostedTurn): Promise<void> {
    const queue = this.turns.get(conversationId);
    const owner = queue?.shift();
    const next = queue?.[0];
    if (next !== undefined) {
      const conversation = await this.deps.conversations.get(conversationId);
      if (conversation !== null) {
        await this.sayOwner(conversation.sessionKey, next);
        const held = next === null ? undefined : this.held.get(next);
        if (next !== null && held !== undefined) {
          this.held.delete(next);
          await this.send(conversation, next, held.question, held.by).catch((error: unknown) => {
            this.deps.logger.warn({ conversationId, err: error }, 'run_conversation.held_unsent');
          });
        }
      }
    }
    if (owner === undefined || owner === null) return;
    const usage = {
      ...(turn.usage !== undefined && {
        tokensInput: turn.usage.inputTokens,
        tokensOutput: turn.usage.outputTokens,
      }),
      ...(turn.costUsd !== undefined && { costUsd: turn.costUsd }),
    };
    if (turn.status === 'idle') {
      await this.deps.analyses.end(owner, {
        state: 'answered',
        answerText: turn.text,
        answer: { answer: turn.text },
        evidence: null,
        usage,
      });
      return;
    }
    await this.deps.analyses.end(owner, {
      state: 'failed',
      error: turn.status === 'error' ? 'the turn ended in an error' : 'the session ended',
      usage,
    });
  }

  // ── the session ──

  private async openSession(
    conversation: Conversation,
    records: readonly StoredRecord[],
    initialPrompt: string,
  ): Promise<void> {
    const agentId = conversation.agentId ?? '';
    const agent = await this.deps.agentOf(agentId);
    if (agent === null)
      throw new ConversationRefusedError('NO_AGENT', `agent ${agentId} not found`);
    const config = agentConfigForAssignment(agent);
    if (config.model === null || config.authMode === null || config.harness === 'none') {
      throw new ConversationRefusedError(
        'NO_AGENT',
        `agent ${agent.name} cannot hold a hosted session`,
      );
    }
    const first = records.at(0);
    const plans =
      first === undefined
        ? []
        : await checkoutPlansOf(this.deps.reads().reader, TARGET_CODE, first);
    const prepared = await this.deps.checkouts.prepare(conversation.id, plans);
    const tools = buildRecordTools(this.deps.reads(), {
      asker: conversation.asker,
      recordIds: conversation.recordIds,
      readBudget: this.deps.readBudget,
    });
    const customerId = conversation.customerId ?? '';
    // The session settings at the first record's repository, else the conversation's customer, else
    // global — never the agent row's maxTurns (_plans/agent-run-caps-as-settings.md 2.4).
    const maxTurns = await sessionTurnCapAt(
      config,
      sessionCapScope(first?.repositoryId, conversation.customerId),
    );
    // 11 R5: the Rogo toolsets the purpose offers the person, through 12's guard.
    const mounted = toolsetsWired()
      ? await this.toolsetsFor(conversation.id, config.model)
      : NOTHING_MOUNTED;
    await this.deps.host().open({
      key: conversation.sessionKey,
      owner: featureOwner(RUN_ANALYSIS_SESSION_FEATURE, conversation.id, customerId),
      harness: config.harness,
      maxBudgetUsd: config.maxBudgetUsd,
      agentId,
      onTurnEnd: (turn) => this.turnEnded(conversation.id, turn),
      params: withToolsets(
        {
          cwd: prepared.root,
          initialPrompt,
          model: config.model,
          authMode: config.authMode,
          permissionMode: 'default',
          correlationId: conversation.sessionKey,
          systemPromptAppend: systemPromptOf(
            prepared.dirs.map((d) => ({ name: d.name, problem: d.problem })),
          ),
          sessionTools: { serverName: RECORD_TOOLS_SERVER, tools },
          tools: READ_TOOLS,
          allowedTools: [
            ...RECORD_TOOL_IDS.map((tool) => toolWireName(RECORD_TOOLS_SERVER, tool)),
            ...READ_TOOLS,
          ],
          disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
          settingSources: [],
          ...(maxTurns !== null && { maxTurns }),
          ...(config.effort !== null && { effort: config.effort }),
          ...fastForRun(config),
        },
        mounted,
      ),
    });
  }

  // The toolsets for a conversation's session: its view through the base, mounted (nothing when it
  // has none — a toolset never stops the session).
  private async toolsetsFor(conversationId: string, model: string): Promise<MountedToolsets> {
    const warn = (error: unknown): void => {
      this.deps.logger.warn({ conversationId, err: error }, 'run_conversation.toolsets.failed');
    };
    let conversation: ConversationView | null = null;
    try {
      conversation = await this.deps.base().find(conversationId);
    } catch (error) {
      warn(error);
    }
    return conversation === null ? NOTHING_MOUNTED : mountFor({ conversation, model }, warn);
  }

  // Whose answer the turn starting now is, in the transcript (`turn.owner`). Never in the way of
  // the turn: a transcript that cannot take it is logged.
  private async sayOwner(sessionKey: string, analysisId: string | null): Promise<void> {
    try {
      await this.deps.base().emitPurposeEvent(sessionKey, TURN_OWNER_EVENT, { analysisId });
    } catch (error) {
      this.deps.logger.warn({ sessionKey, err: error }, 'run_conversation.turn_owner.unrecorded');
    }
  }

  private dropFromTurns(conversationId: string, analysisId: string): void {
    const queue = this.turns.get(conversationId);
    if (queue === undefined) return;
    this.turns.set(
      conversationId,
      queue.filter((id) => id !== analysisId),
    );
  }

  private async openConversation(conversationId: string, asker: Asker): Promise<Conversation> {
    const conversation = await this.deps.conversations.get(conversationId);
    if (conversation === null) {
      throw new ConversationRefusedError('NOT_FOUND', `no conversation ${conversationId}`);
    }
    if (conversation.state !== 'open') {
      throw new ConversationRefusedError('CLOSED', `conversation ${conversationId} is closed`);
    }
    const customer = customerScopeOf(asker);
    if (customer !== null && conversation.customerId !== customer) {
      throw new ConversationRefusedError(
        'OUTSIDE_CUSTOMER',
        'the conversation is another customer’s',
      );
    }
    return conversation;
  }

  private async recordsOf(scope: RunScope, conversation?: Conversation): Promise<StoredRecord[]> {
    const ids = conversation?.recordIds ?? scope.records.map((r) => r.recordId);
    const records: StoredRecord[] = [];
    for (const id of ids) {
      const record = await this.deps.reads().reader.record(id);
      if (record !== null) records.push(record);
    }
    return records;
  }

  private async failRunning(conversationId: string, error: string): Promise<number> {
    const running = await this.deps.analyses.list({
      conversationId,
      states: ['running'],
      limit: 500,
    });
    for (const analysis of running)
      await this.deps.analyses.end(analysis.id, { state: 'failed', error });
    return running.length;
  }
}

function introOf(conversation: Conversation): string {
  return [
    ...(conversation.primer === null ? [] : [conversation.primer, '']),
    'Read run_overview, then wait: the person asks the questions.',
  ].join('\n');
}

function systemPromptOf(dirs: readonly { name: string; problem: string | null }[]): string {
  const code =
    dirs.length === 0
      ? 'There is no checkout of the code; read the record only.'
      : dirs
          .map((d) =>
            d.problem === null
              ? `\`${d.name}/\` is the target repository at the run's last head, read-only.`
              : `\`${d.name}/\` could not be checked out (${d.problem}); use run_diff for its commits.`,
          )
          .join('\n');
  return [
    "You are Rogo's run analyst, in a conversation with a person about one or more CR runs.",
    'You read their run records through the run_record tools and the code with Read, Grep and Glob; you change nothing.',
    code,
    'Answer each question from the record and the code, citing where each claim is (a part, an attempt, a session line, a path at a commit). Say what the record does not hold.',
  ].join('\n');
}
