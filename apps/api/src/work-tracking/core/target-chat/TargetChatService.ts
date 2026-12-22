// The target chat engine (_plans/target-chat-and-attachments.md, phase 3; arch.target-chat): one
// way to talk to a model about a target. A target is an adapter (`ChatTargets.port.ts`); this owns
// everything else, once — the conversation row and its key, the hosted session opened on the first
// message the way a conversation about runs opens one, the transcript, the working folder and the
// files in it, the `propose` tool every target gets, a person's decision on each proposed field,
// parking, closing and the idle sweep.
//
// Since _plans/mvp-rework/02-base-conversation.md (A4) the conversation itself is the base's: target
// chat is its first purpose (`purpose.ts`). A message goes through the base's `deliver` — checked,
// echoed once, delivered or the session re-opened in the background — and this service keeps what
// is target chat's own: the target's state and descriptor, the files, the agent check, the turn's
// text, the session it opens, the proposals and decisions, and its clean-up once closed.
//
// The caller sends the target's state with each message, so the model always reads what the
// person sees and no unsaved draft is kept on the server. The person's words are recorded as
// `owner.text`; the model is sent the words with the state in a fenced block, so the block never
// shows in the thread. Nothing here applies a proposal: the caller does, through its own write
// path (rule.chat-proposes-never-writes).

import { randomUUID } from 'node:crypto';

import type { TargetProposalOutcome } from '@rogo/api-schemas';
import { isAttachmentImage, schemaIssuePath } from '@rogo/api-schemas';
import type { Logger } from 'pino';
import type { ZodType } from 'zod';
import {
  readsDirectories,
  readsImages,
} from '../../../agent-execution/core/domain/execution-profile.js';
import { agentConfigForAssignment } from '../../../agent-execution/core/domain/mapAgentToConfig.js';
import {
  sessionCapScope,
  sessionTurnCapAt,
} from '../../../agent-execution/core/domain/session-caps.js';
import { SessionAlreadyOpenError } from '../../../agent-execution/core/domain/session-errors.js';
import { featureSessionKey } from '../../../agent-execution/core/domain/session-key.js';
import {
  type AccessDecision,
  getConversationAccess,
  type IConversationAccess,
  sessionScope,
  sessionSubjectPlace,
  sessionViewer,
  visibleSessionFile,
} from '../../../agent-execution/core/ports/ConversationAccess.port.js';
import type { ConversationScope } from '../../../agent-execution/core/ports/ConversationPurposes.port.js';
import {
  type Conversations,
  type ConversationView,
  type DeliverOutcome,
  getConversations,
} from '../../../agent-execution/core/ports/Conversations.port.js';
import {
  mountFor,
  NOTHING_MOUNTED,
  toolsetsWired,
  withToolsets,
} from '../../../agent-execution/core/ports/ConversationToolsets.port.js';
import {
  findConversationWorkspaces,
  mountWorkspace,
  NO_WORKSPACE,
  scopedWorkspace,
  withWorkspace,
  workspacesWired,
} from '../../../agent-execution/core/ports/ConversationWorkspaces.port.js';
import type {
  SessionHost,
  SessionParkReason,
} from '../../../agent-execution/core/ports/SessionHost.port.js';
import type { SessionToolDefinition } from '../../../agent-execution/core/ports/session-tools.js';
import { featureOwner } from '../../../change-requests/core/domain/run-owner.js';
import {
  READ_ONLY_DISALLOWED_TOOLS,
  toolWireName,
} from '../../../change-requests/core/structured-contract/index.js';
import type { ClaudeApiKeyUse } from '../../../platform/core/domain/settings/harnesses.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { person } from '../../../shared/core/domain/actor.js';
import type { Place } from '../../../shared/core/domain/permission.js';
import type { Agent } from '../../../shared/core/domain/types.js';
import type { Attachments } from '../ports/Attachments.port.js';
import {
  type AnyChatTarget,
  getChatTarget,
  type TargetRepository,
  type TargetSubject,
} from '../ports/ChatTargets.port.js';
import { WORK_ITEM_TARGET } from '../work-items/chat-target.js';
import { TargetChatRefusedError } from './errors.js';
import {
  TARGET_CHAT_FEATURE,
  TARGET_CHAT_OWNER,
  TARGET_CHAT_PURPOSE,
  TARGET_TOOLS_SERVER,
} from './feature.js';
import type { ChatFolders } from './ports/ChatFolders.port.js';
import type {
  StoredConversation,
  StoredProposal,
  TargetChatStore,
} from './ports/TargetChatStore.port.js';
import { buildProposeTool } from './proposals.js';

const READ_TOOLS = ['Read', 'Grep', 'Glob'];
// Longer than any sweep pass; a process that died mid-pass frees it by expiry.
const LEASE_MS = 5 * 60_000;
const SWEEP_BATCH = 100;

export interface TargetChatDeps {
  store: TargetChatStore;
  host: () => SessionHost;
  attachments: () => Attachments;
  folders: ChatFolders;
  // The agent assigned to an activity for a customer: the customer → client → global chain the
  // Execution page shows (`resolveAgentForCustomer`).
  agentFor: (activityType: string, customerId: string) => Promise<string | null>;
  agentOf: (agentId: string) => Promise<Agent | null>;
  // A conversation with no message for this long is closed.
  idleMinutes: number;
  logger: Pick<Logger, 'info' | 'warn'>;
  now?: () => Date;
  newId?: () => string;
  holder?: string;
  // The base conversation a message goes through; the registered one by default.
  conversations?: () => Conversations;
  // Who may open, write and join (12, A2); the registered `ConversationAccess` by default.
  access?: () => IConversationAccess;
}

export interface OpenTargetChatInput {
  type: string;
  ref: unknown;
  state: unknown;
  descriptor?: unknown;
  activity?: string;
}

export interface TellTargetChatInput {
  text: string;
  state: unknown;
  descriptor?: unknown;
  attachmentIds?: readonly string[];
  // The client's optimistic-echo key, stored as the echo's `clientId`.
  localId?: string;
}

// What a message carries of the target: the base conversation's `context` for target chat.
export interface TargetChatContext {
  state: unknown;
  descriptor?: unknown;
}

// What `accept` settled for a message, which its turn's text needs.
export interface TargetChatAccepted {
  state: unknown;
  files: { id: string; filename: string; name: string; image: boolean }[];
  seesImages: boolean;
}

export interface TargetChatView {
  conversation: StoredConversation;
  proposals: StoredProposal[];
}

// What the latest message said of the target: what the tools and `propose` read.
interface Latest {
  state: unknown;
  descriptor: unknown;
}

export class TargetChatService {
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly holder: string;
  private readonly latest = new Map<string, Latest>();
  // What a person decided since the model last heard from them, per conversation.
  private readonly decided = new Map<string, string[]>();

  private readonly conversations: () => Conversations;
  private readonly access: () => IConversationAccess;

  constructor(private readonly deps: TargetChatDeps) {
    this.conversations = deps.conversations ?? getConversations;
    this.access = deps.access ?? getConversationAccess;
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? (() => randomUUID());
    this.holder = deps.holder ?? randomUUID();
  }

  // A conversation about one target: its customer and agent settled, no session yet.
  async open(openedBy: string, input: OpenTargetChatInput): Promise<TargetChatView> {
    const target = targetOf(input.type);
    const parsed = parse(target.refSchema, input.ref, 'ref');
    const state = parse(target.stateSchema, input.state, 'state');
    const descriptor = parseDescriptor(target, input.descriptor);
    const activityType = input.activity ?? target.activityType;
    if (!target.allowedActivities.includes(activityType)) {
      throw new TargetChatRefusedError(
        'ACTIVITY_NOT_ALLOWED',
        `A ${target.type} conversation runs ${target.allowedActivities.join(' or ')}, not ${activityType}.`,
      );
    }
    const customerId = await target.customerOf(parsed);
    if (customerId === null) throw new TargetChatRefusedError('NOT_FOUND', 'No such target.');
    const viewer = await sessionViewer(openedBy);
    const key = await sessionScope(viewer, customerId);
    const ref = await this.checkedRef(target, openedBy, customerId, parsed, state, key);
    const agentId = await this.hostedAgent(activityType, customerId);
    const id = this.newId();
    const conversation = await this.deps.store.create({
      id,
      type: target.type,
      ref,
      customerId,
      openedBy,
      activityType,
      agentId,
      descriptor,
      descriptorVersion: versionOf(descriptor),
      sessionKey: featureSessionKey(TARGET_CHAT_FEATURE, id),
    });
    this.latest.set(id, { state, descriptor });
    return { conversation, proposals: [] };
  }

  async placeOf(scope: ConversationScope): Promise<Place | null> {
    const { customerId, type } = scope;
    if (!customerId || !type || !getChatTarget(type)) return null;
    const ref = scope.ref as { subjects?: TargetSubject[] } | null;
    const subjects = ref?.subjects ?? [];
    let place: Place | null = null;
    let multiple = false;
    for (const { arg, id } of subjects) {
      const located = await sessionSubjectPlace(customerId, arg, id);
      if (!located) return null;
      if (place && (place.productId !== located.productId || place.projectId !== located.projectId))
        multiple = true;
      place = located;
    }
    return !place || multiple ? { customerId } : place;
  }

  private async checkedRef(
    target: AnyChatTarget,
    openedBy: string,
    customerId: string,
    parsed: unknown,
    state: unknown,
    key?: string,
  ) {
    const subjects = await target.subjects?.(parsed, state);
    if (subjects === null) throw new TargetChatRefusedError('NOT_FOUND', 'No such target.');
    const ref =
      subjects?.length || key
        ? {
            ...(parsed as object),
            ...(subjects?.length && { subjects }),
            ...(key && { sessionScope: key }),
          }
        : parsed;
    refuseUnless(
      await this.access().canOpen(person(openedBy), TARGET_CHAT_PURPOSE, {
        type: target.type,
        customerId,
        ref,
      }),
      'No such target.',
    );
    return ref;
  }

  // The person's message, through the base conversation (A4): checked (opener, open, the target's
  // state, an assistant still assigned), echoed once, then sent queued — or, with no session, the
  // session opened in the background with it as the first prompt. The answer comes before that
  // open ends ('reopening').
  async tell(person: string, id: string, input: TellTargetChatInput): Promise<DeliverOutcome> {
    const conversation = await this.openOne(person, id);
    return this.conversations().deliver(conversation.sessionKey, {
      text: input.text,
      by: person,
      context: {
        state: input.state,
        ...(input.descriptor !== undefined && { descriptor: input.descriptor }),
      },
      ...(input.attachmentIds !== undefined && { attachmentIds: [...input.attachmentIds] }),
      ...(input.localId !== undefined && { localId: input.localId }),
    });
  }

  // The purpose's `accept`: the target's state and descriptor read, the assistant checked, the
  // files linked and copied in — all before the base echoes the message, so a refused one leaves
  // nothing in the thread.
  async accept(
    id: string,
    text: string,
    context: TargetChatContext,
    attachmentIds: readonly string[],
  ): Promise<TargetChatAccepted> {
    const conversation = await this.deps.store.get(id);
    if (conversation === null) {
      throw new TargetChatRefusedError('NOT_FOUND', `No conversation ${id}.`);
    }
    const target = targetOf(conversation.type);
    const state = parse(target.stateSchema, context.state, 'state');
    const viewer = await sessionViewer(conversation.openedBy);
    if (target.subjects) {
      const parsed = parse(target.refSchema, conversation.ref, 'ref');
      await this.checkedRef(target, conversation.openedBy, conversation.customerId, parsed, state);
    }
    if (viewer.isRestricted()) {
      for (const file of attachmentIds) {
        if (!(await visibleSessionFile(viewer, conversation.customerId, file)))
          throw new TargetChatRefusedError('NOT_FOUND', 'Not found.');
      }
    }
    let { descriptor } = conversation;
    if (context.descriptor !== undefined) {
      descriptor = parseDescriptor(target, context.descriptor);
      await this.deps.store.setDescriptor(id, descriptor, versionOf(descriptor));
    }
    this.latest.set(id, { state, descriptor });
    const agent = await this.agentFor(conversation);
    const files = await this.attach(conversation, attachmentIds);
    await this.deps.store.touch(id, this.now());
    this.deps.logger.info({ id, chars: text.length, files: files.length }, 'target_chat.accepted');
    return { state, files, seesImages: readsImages(agent.harness) };
  }

  // What the model is sent for a message: with what `accept` settled, or — a message held while
  // questions were open — the target as the latest message carried it.
  textOf(id: string, text: string, accepted?: TargetChatAccepted): string {
    if (accepted !== undefined) {
      return this.turnText(id, text, accepted.state, accepted.files, accepted.seesImages);
    }
    return this.turnText(id, text, this.latest.get(id)?.state ?? null, [], true);
  }

  // The purpose's `reopen`: the session opened (again) with this first prompt. A parked session
  // resumes its transcript.
  async reopen(id: string, firstMessage: string): Promise<void> {
    const conversation = await this.deps.store.get(id);
    if (conversation === null) {
      throw new TargetChatRefusedError('NOT_FOUND', `No conversation ${id}.`);
    }
    await this.asOpener(conversation, async (viewer) => {
      const target = targetOf(conversation.type);
      const agent = await this.agentFor(conversation);
      await this.openSession(conversation, target, agent, firstMessage, viewer);
    });
  }

  // A person's decision on one proposed field. The same decision again answers as before; a
  // different one is refused. The model hears it with the next message.
  async decide(
    person: string,
    id: string,
    proposalId: string,
    decision: { field: string; outcome: TargetProposalOutcome; value?: unknown },
  ): Promise<StoredProposal> {
    const conversation = await this.openOne(person, id);
    const proposal = await this.deps.store.proposal(proposalId);
    if (proposal?.conversationId !== id) {
      throw new TargetChatRefusedError('NOT_FOUND', `No proposal ${proposalId} here.`);
    }
    if (!Object.keys(proposal.changes).includes(decision.field)) {
      throw new TargetChatRefusedError(
        'NOT_A_FIELD',
        `The proposal does not change ${decision.field}.`,
      );
    }
    const outcome = await this.deps.store.decide({
      proposalId,
      field: decision.field,
      outcome: decision.outcome,
      value: decision.value ?? null,
      decidedBy: person,
      decidedAt: this.now(),
    });
    if (outcome === 'conflict') {
      throw new TargetChatRefusedError(
        'DECIDED_OTHERWISE',
        `${decision.field} was already decided otherwise.`,
      );
    }
    if (outcome === 'written') {
      const notes = this.decided.get(id) ?? [];
      notes.push(`${decision.field} ${decision.outcome}`);
      this.decided.set(id, notes);
      await this.deps
        .host()
        .emit(conversation.sessionKey, {
          kind: 'target.proposal.decided',
          actor: 'owner',
          proposalId,
          field: decision.field,
          outcome: decision.outcome,
        })
        .catch((error: unknown) => {
          this.deps.logger.warn({ id, err: error }, 'target_chat.decided.emit_failed');
        });
    }
    return (await this.deps.store.proposal(proposalId)) ?? proposal;
  }

  // The purpose's `workspace` (_plans/chats-read-code.md 2.1): the code its target names for this
  // conversation (`repositoriesOf`: a work item's projects, a merge conflict's CR repository, each
  // the conversation's customer's), read with the target as the latest message carried it — the ctx
  // `openSession` builds. None for a conversation gone or a target that names no code.
  async workspaceOf(id: string, viewer: Viewer): Promise<readonly TargetRepository[]> {
    const conversation = await this.deps.store.get(id);
    if (conversation === null) return [];
    const target = targetOf(conversation.type);
    if (target.repositoriesOf === undefined) return [];
    return scopedWorkspace(
      viewer,
      conversation.customerId,
      await target.repositoriesOf(this.contextOf(conversation), viewer),
    );
  }

  async readAs(sub: string, id: string): Promise<TargetChatView | null> {
    const conversation = await this.deps.store.get(id);
    if (!conversation) return null;
    refuseUnless(await this.access().canRead(person(sub), this.viewOf(conversation)), 'Not found.');
    return { conversation, proposals: await this.deps.store.proposals(id) };
  }

  async get(id: string): Promise<TargetChatView | null> {
    const conversation = await this.deps.store.get(id);
    if (conversation === null) return null;
    return { conversation, proposals: await this.deps.store.proposals(id) };
  }

  // Ends it, through the base (A4): the row closed, the session closed, the room ended, then
  // `closed` below. True when it was open. One already closed is cleaned up again, as before.
  async close(id: string): Promise<boolean> {
    const conversation = await this.deps.store.get(id);
    if (conversation === null) return false;
    const wasOpen = conversation.state === 'open';
    await this.conversations().close(id, null);
    if (!wasOpen) await this.closed(id);
    return wasOpen;
  }

  // The purpose's `onClosed`: the folder goes, and so do its files' links and what it kept.
  async closed(id: string): Promise<void> {
    await this.deps.store.setSessionOpen(id, false);
    await this.deps.folders.remove(id);
    await this.deps.attachments().unlink({ kind: TARGET_CHAT_OWNER, id });
    this.latest.delete(id);
    this.decided.delete(id);
  }

  // Closer of a person's own: refused for anyone but the opener (`ConversationAccess`'s write rule;
  // one already closed is closed again, as before).
  async closeAs(sub: string, id: string): Promise<boolean> {
    const conversation = await this.deps.store.get(id);
    if (conversation === null) return false;
    const decision = await this.access().canWrite(person(sub), {
      ...this.viewOf(conversation),
      state: 'open',
    });
    if (!decision.ok && decision.code === 'NOT_OPENER') {
      throw new TargetChatRefusedError('NOT_OPENER', 'Only its opener closes a conversation.');
    }
    refuseUnless(decision, `No conversation ${id}.`);
    return this.close(id);
  }

  // A parked session: the next message opens it again.
  async parked(key: string, _why: SessionParkReason): Promise<void> {
    const id = key.slice(TARGET_CHAT_FEATURE.length + 1);
    await this.deps.store.setSessionOpen(id, false);
  }

  // After a restart no process holds a session: every open conversation waits for its next message.
  async recover(): Promise<number> {
    let parked = 0;
    const open = await this.deps.store.listOpen(1000);
    for (const conversation of open) {
      if (!conversation.sessionOpen) continue;
      await this.deps.store.setSessionOpen(conversation.id, false);
      parked += 1;
    }
    return parked;
  }

  // Who may join its session room: while it is open, whom the purpose's join rule admits
  // (`ConversationAccess.canJoinRoom`: its opener, until C1).
  async joinAllowed(id: string, sub: string, moment: 'join' | 'delivery'): Promise<boolean> {
    const conversation = await this.deps.store.get(id);
    if (conversation === null) return false;
    if (moment === 'join' && conversation.state !== 'open') return false;
    const decision = await this.access().canJoinRoom(person(sub), conversation.sessionKey);
    return decision.ok;
  }

  // One pass: conversations idle past the window close, and folders no open one holds go.
  async sweep(): Promise<{ closed: number; folders: number } | null> {
    const { store } = this.deps;
    if (!(await store.takeLease(this.holder, LEASE_MS))) return null;
    try {
      const before = new Date(this.now().getTime() - this.deps.idleMinutes * 60_000);
      let closed = 0;
      for (const id of await store.idleBefore(before, SWEEP_BATCH)) {
        if (await this.close(id)) closed += 1;
      }
      const listed = await store.listOpen(10_000);
      const open = new Set(listed.map((c) => c.id));
      let folders = 0;
      for (const id of await this.deps.folders.list()) {
        if (open.has(id)) continue;
        await this.deps.folders.remove(id);
        folders += 1;
      }
      if (closed + folders > 0) this.deps.logger.info({ closed, folders }, 'target_chat.swept');
      return { closed, folders };
    } finally {
      await store.releaseLease(this.holder);
    }
  }

  // ── the session ──

  private async asOpener<T>(
    conversation: StoredConversation,
    run: (viewer: Viewer) => Promise<T>,
  ): Promise<T> {
    const viewer = await sessionViewer(conversation.openedBy);
    refuseUnless(
      await this.access().canWrite(person(conversation.openedBy), this.viewOf(conversation)),
      'Not found.',
    );
    return run(viewer);
  }

  private async openSession(
    conversation: StoredConversation,
    target: AnyChatTarget,
    agent: Agent,
    initialPrompt: string,
    viewer: Viewer,
  ): Promise<void> {
    const config = agentConfigForAssignment(agent);
    if (config.model === null || config.authMode === null) {
      throw new TargetChatRefusedError('NO_AGENT', `${agent.name} cannot hold a hosted session.`);
    }
    const cwd = await this.deps.folders.prepare(conversation.id);
    // The session settings at the conversation's customer — never the agent row's maxTurns
    // (_plans/agent-run-caps-as-settings.md 2.4).
    const maxTurns = await sessionTurnCapAt(config, sessionCapScope(null, conversation.customerId));
    const latest = (): Latest => this.latestOf(conversation);
    const ctx = this.contextOf(conversation);
    const described = await target.describe(ctx);
    const propose = buildProposeTool({
      conversationId: conversation.id,
      target,
      context: () => ({ ...ctx, ...latest() }),
      descriptorVersion: () => versionOf(latest().descriptor),
      store: this.deps.store,
      newId: this.newId,
    });
    const tools: SessionToolDefinition[] = [
      {
        ...propose,
        handler: (...args: Parameters<typeof propose.handler>) =>
          this.asOpener(conversation, () => propose.handler(...args)),
      },
      ...target
        .tools({
          ref: conversation.ref,
          customerId: conversation.customerId,
          state: () => latest().state,
          descriptor: () => latest().descriptor,
        })
        .map((tool) => ({
          ...tool,
          handler: (input: Record<string, unknown>) =>
            this.asOpener(conversation, (seen) => tool.handler(input, seen)),
        })),
    ];
    // 11 R5: the Rogo toolsets its purpose offers the person, through 12's guard.
    const mounted = toolsetsWired()
      ? await mountFor(
          { conversation: this.viewOf(conversation), model: config.model },
          (error) => {
            this.deps.logger.warn(
              { id: conversation.id, err: error },
              'target_chat.toolsets.failed',
            );
          },
        )
      : NOTHING_MOUNTED;
    // The code its target names, checked out read-only by the base and mounted on a harness that
    // reads extra directories (_plans/chats-read-code.md 2.3; conversations.md Constraint 9).
    const workspace = workspacesWired()
      ? await mountWorkspace(
          {
            conversation: this.viewOf(conversation),
            viewer,
            readsDirectories: readsDirectories(config.harness),
          },
          (error) => {
            this.deps.logger.warn(
              { id: conversation.id, err: error },
              'conversation.workspace.failed',
            );
          },
        )
      : NO_WORKSPACE;
    try {
      await this.deps.host().open({
        key: conversation.sessionKey,
        owner: featureOwner(TARGET_CHAT_FEATURE, conversation.id, conversation.customerId),
        harness: config.harness,
        maxBudgetUsd: config.maxBudgetUsd,
        agentId: agent.id,
        params: withWorkspace(
          withToolsets(
            {
              cwd,
              initialPrompt,
              model: config.model,
              authMode: config.authMode,
              ...apiKeyUseParam(target.type),
              permissionMode: 'default',
              ...(viewer.isRestricted() && { confineReads: true }),
              correlationId: conversation.sessionKey,
              systemPromptAppend: systemPromptOf(
                described,
                workspace.readDirs.length > 0,
                conversation.type === WORK_ITEM_TARGET,
              ),
              sessionTools: { serverName: TARGET_TOOLS_SERVER, tools },
              tools: READ_TOOLS,
              allowedTools: [
                ...tools.map((tool) => toolWireName(TARGET_TOOLS_SERVER, tool.name)),
                ...READ_TOOLS,
              ],
              disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
              settingSources: [],
              ...(maxTurns !== null && { maxTurns }),
              ...(config.effort !== null && { effort: config.effort }),
            },
            mounted,
          ),
          workspace,
        ),
      });
    } catch (error) {
      // Another process drives the session (_plans/mvp-rework/01-session-resume.md, intended
      // change 7): the conversation, its folder and its workspace stay as they are — the session
      // is not ours to tear down — and the route answers 409.
      if (error instanceof SessionAlreadyOpenError) {
        await this.deps.store.setSessionOpen(conversation.id, false);
        throw error;
      }
      // A failed open leaves no folder, no checkout and no session; the next message tries again.
      await this.releaseWorkspace(conversation.id);
      await this.deps.folders.remove(conversation.id);
      await this.deps.store.setSessionOpen(conversation.id, false);
      throw error;
    }
    await this.deps.store.setSessionOpen(conversation.id, true);
  }

  // ── the parts ──

  // What the latest message said of the target, else nothing yet beside the stored descriptor.
  private latestOf(conversation: StoredConversation): Latest {
    return this.latest.get(conversation.id) ?? { state: null, descriptor: conversation.descriptor };
  }

  // What a target's describe, proposal schema and `repositoriesOf` read: the latest state.
  private contextOf(conversation: StoredConversation) {
    const latest = this.latestOf(conversation);
    return {
      ref: conversation.ref,
      customerId: conversation.customerId,
      state: latest.state,
      descriptor: latest.descriptor,
    };
  }

  // The base's checkout of a failed open goes with it (_plans/chats-read-code.md 2.3); a release
  // that fails is logged, never the open's error.
  private async releaseWorkspace(id: string): Promise<void> {
    try {
      await findConversationWorkspaces()?.release(id);
    } catch (error) {
      this.deps.logger.warn({ id, err: error }, 'conversation.workspace.release_failed');
    }
  }

  // The conversation a person writes in: NOT_FOUND → CLOSED → the purpose's write rule
  // (`ConversationAccess`: its opener, holding the scope's edit permission).
  private async openOne(sub: string, id: string): Promise<StoredConversation> {
    const conversation = await this.deps.store.get(id);
    if (conversation === null)
      throw new TargetChatRefusedError('NOT_FOUND', `No conversation ${id}.`);
    refuseUnless(
      await this.access().canWrite(person(sub), this.viewOf(conversation)),
      `No conversation ${id}.`,
    );
    return conversation;
  }

  // The base's view of a stored conversation (what `ConversationAccess` reads).
  private viewOf(conversation: StoredConversation): ConversationView {
    return {
      id: conversation.id,
      purpose: TARGET_CHAT_PURPOSE,
      type: conversation.type,
      ref: conversation.ref,
      customerId: conversation.customerId,
      openedBy: conversation.openedBy,
      state: conversation.state,
      sessionKey: conversation.sessionKey,
      live: this.deps.host().isOpen(conversation.sessionKey),
    };
  }

  // The agent assigned to the activity, if it can hold a hosted session: any agent that runs a model,
  // whatever its mode (as CR assist and the run conversation host theirs). The refusal says which it
  // is: nothing assigned, or an agent assigned that runs no model.
  private async hostedAgent(activityType: string, customerId: string): Promise<string> {
    const agentId = await this.deps.agentFor(activityType, customerId);
    const agent = agentId === null ? null : await this.deps.agentOf(agentId);
    if (agent === null) {
      throw new TargetChatRefusedError('NO_AGENT', `No agent is assigned to ${activityType}.`);
    }
    if (!hosts(agent)) {
      throw new TargetChatRefusedError(
        'NO_AGENT',
        `${agent.name} is assigned to ${activityType}, but it runs no model, so it cannot hold a chat.`,
      );
    }
    return agent.id;
  }

  private async agentFor(conversation: StoredConversation): Promise<Agent> {
    const agent = await this.deps.agentOf(conversation.agentId);
    if (agent === null || !hosts(agent)) {
      throw new TargetChatRefusedError('NO_AGENT', 'The conversation’s assistant is gone.');
    }
    return agent;
  }

  // A message's files, linked to the conversation and copied into its folder.
  private async attach(
    conversation: StoredConversation,
    ids: readonly string[],
  ): Promise<{ id: string; filename: string; name: string; image: boolean }[]> {
    if (ids.length === 0) return [];
    const attachments = this.deps.attachments();
    await attachments.link(
      conversation.customerId,
      { kind: TARGET_CHAT_OWNER, id: conversation.id },
      ids,
    );
    await this.deps.folders.prepare(conversation.id);
    const files = [];
    for (const id of ids) {
      const read = await attachments.read(id);
      if (read === null) continue;
      const name = await this.deps.folders.write(
        conversation.id,
        `${id.slice(0, 8)}-${safeName(read.file.filename)}`,
        read.content,
      );
      files.push({
        id,
        filename: read.file.filename,
        name,
        image: isAttachmentImage(read.file.contentType),
      });
    }
    return files;
  }

  // What the model is sent: the words, the files, what the person decided since, and the target's
  // state in a fenced block.
  private turnText(
    id: string,
    text: string,
    state: unknown,
    files: readonly { filename: string; name: string; image: boolean }[],
    seesImages: boolean,
  ): string {
    const decided = this.decided.get(id) ?? [];
    this.decided.delete(id);
    return [
      text,
      ...files.map((file) =>
        file.image && !seesImages
          ? `(The person attached an image, ${file.filename}, which you cannot see: ask them to describe it.)`
          : `(attached: ${file.filename} at ./${file.name})`,
      ),
      ...(decided.length === 0
        ? []
        : [`(Since your last proposal the person decided: ${decided.join('; ')}.)`]),
      '',
      '<target-state>',
      '```json',
      JSON.stringify(state, null, 2),
      '```',
      '</target-state>',
    ].join('\n');
  }
}

function hosts(agent: Agent): boolean {
  const config = agentConfigForAssignment(agent);
  return config.harness !== 'none' && config.model !== null && config.authMode !== null;
}

function targetOf(type: string): AnyChatTarget {
  const target = getChatTarget(type);
  if (target === null) throw new TargetChatRefusedError('UNKNOWN_TARGET', `No target ${type}.`);
  return target;
}

function parse<T>(schema: ZodType<T>, value: unknown, what: string): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue === undefined ? '' : ` at ${schemaIssuePath(issue, { under: what })}`;
  throw new TargetChatRefusedError(
    'INVALID_TARGET',
    `The ${what} is not valid${where}: ${issue?.message ?? 'refused'}.`,
  );
}

function parseDescriptor(target: AnyChatTarget, value: unknown): unknown {
  if (target.descriptorSchema === undefined) return null;
  return parse(target.descriptorSchema, value, 'descriptor');
}

function versionOf(descriptor: unknown): number | null {
  const version = (descriptor as { version?: unknown } | null)?.version;
  return typeof version === 'number' ? version : null;
}

function safeName(filename: string): string {
  const safe = filename
    .replaceAll(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+/, '')
    .slice(0, 120);
  return safe === '' ? 'file' : safe;
}

function systemPromptOf(
  described: { title: string; context: string },
  readsCode: boolean,
  allowsActs: boolean,
): string {
  return [
    'You are Rogo’s assistant beside a form a person is filling in. You help them get it right.',
    `It is: ${described.title}.`,
    described.context,
    'Each message ends with the target as the person sees it now, in a <target-state> block: read it, it is the truth, and never echo it back.',
    ...(allowsActs
      ? [
          'To change the draft fields, call `propose` with the values you suggest and a one-line rationale. The person accepts or dismisses each field in the form.',
          'For other work, use your offered catalog tools as the person. Reversible changes have Undo; other actions ask for approval. Never save or replace the person’s unsaved draft through a catalog action.',
        ]
      : [
          'To change anything, call `propose` with the fields and the values you suggest, and a one-line rationale. You never change the target yourself: the person accepts or dismisses each field in the form.',
        ]),
    'Files the person attached are in your working folder; read them with Read. Keep replies short: the form is where the person looks.',
    // Only with code mounted (_plans/chats-read-code.md 2.1): with none the prompt is as before.
    ...(readsCode
      ? [
          'The read-only checkouts below are for searching the code (Grep, Glob) and reading whole files. Where one of your tools shows something a checkout cannot — a conflict’s sides, what a commit changed — use that tool for it.',
        ]
      : []),
  ].join('\n\n');
}

let _service: TargetChatService | undefined;

export function registerTargetChatService(service: TargetChatService): void {
  _service = service;
}

export function getTargetChatService(): TargetChatService {
  if (!_service) throw new Error('TargetChatService not wired. Call wireApiPorts() first.');
  return _service;
}

export function resetTargetChatService(): void {
  _service = undefined;
}

// An access refusal as target chat's own (its routes and the base answer it with its status). Not
// found and missing say the same (R7.2); `notFound` is the words for it here.
function refuseUnless(decision: AccessDecision, notFound: string): void {
  if (decision.ok) return;
  switch (decision.code) {
    case 'NOT_FOUND': {
      throw new TargetChatRefusedError('NOT_FOUND', notFound);
    }
    case 'CLOSED':
    case 'NOT_OPENER':
    case 'UNAVAILABLE': {
      throw new TargetChatRefusedError(decision.code, decision.says);
    }
    default: {
      throw new TargetChatRefusedError('FORBIDDEN', decision.says);
    }
  }
}

// What a target's chat is for, as far as ANTHROPIC_API_KEY is concerned
// (_plans/claude-api-key-per-use.md, 2.4): a work item's draft is people's work, a merge conflict's
// resolutions are a change request's (`MERGE_CONFLICT_TARGET`, change-requests' own), and the plain
// form declares none — it stays on the subscription.
export function apiKeyUseOfTarget(type: string): ClaudeApiKeyUse | undefined {
  if (type === WORK_ITEM_TARGET) return 'work_items';
  if (type === 'merge_conflict') return 'cr_work';
  return undefined;
}

function apiKeyUseParam(type: string): { apiKeyUse?: ClaudeApiKeyUse } {
  const use = apiKeyUseOfTarget(type);
  return use === undefined ? {} : { apiKeyUse: use };
}
