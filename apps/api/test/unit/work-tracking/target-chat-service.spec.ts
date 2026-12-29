// The target chat engine (_plans/target-chat-and-attachments.md, 3.1–3.6, 3.8) over fakes, with a
// fake target: a conversation opens with no session, the first message opens one read-only on the
// profile's model and caps, the target's state rides in the turn and never in the thread, files are
// linked and copied in, `propose` stores what fits and refuses what does not, a person decides each
// field once, and close, the idle sweep, recovery, a failed open and the join rule. The code it
// reads (_plans/chats-read-code.md 2.1, 2.3): its target's repositories, mounted on a harness that
// reads extra directories, the customer's only, and released by a failed open that was ours.

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { agentProfileFields } from '../../../prisma/seed-agents.js';
import { accessOr } from '../../../src/agent-execution/core/conversations/access.js';
import { ConversationService } from '../../../src/agent-execution/core/conversations/ConversationService.js';
import { ConversationWorkspacesService } from '../../../src/agent-execution/core/conversations/workspaces.js';
import {
  SessionAlreadyOpenError,
  SessionBusyError,
} from '../../../src/agent-execution/core/domain/session-errors.js';
import {
  registerConversationPurpose,
  resetConversationPurposes,
} from '../../../src/agent-execution/core/ports/ConversationPurposes.port.js';
import {
  registerConversationWorkspaces,
  resetConversationWorkspaces,
  type WorkspaceCheckouts,
} from '../../../src/agent-execution/core/ports/ConversationWorkspaces.port.js';
import { featureOwner } from '../../../src/change-requests/core/domain/run-owner.js';
import {
  MERGE_CONFLICT_TARGET,
  mergeConflictRepositoriesOf,
} from '../../../src/change-requests/core/pipeline/base-conflict/index.js';
import {
  type IBaseConflicts,
  registerBaseConflicts,
  resetBaseConflicts,
} from '../../../src/change-requests/core/ports/BaseConflicts.port.js';
import {
  type IChangeRequestService,
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  registerOrgDirectory,
  resetOrgDirectory,
} from '../../../src/organization/core/ports/OrgDirectory.port.js';
import {
  SESSION_MAX_TOOL_CALLS,
  SESSION_MAX_TURNS,
} from '../../../src/platform/core/domain/settings/sessions.js';
import { registerSettings, resetSettings } from '../../../src/platform/core/ports/Settings.port.js';
import { person } from '../../../src/shared/core/domain/actor.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import { FakeAgentSessionLog } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionLog.js';
import { FakeOrgDirectory } from '../../../src/shared/core/ports/__fakes__/FakeOrgDirectory.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { mapAgent } from '../../../src/shared/infrastructure/data/prisma/mappers.js';
import { AttachmentsService } from '../../../src/work-tracking/core/attachments/attachments.js';
import { FakeAttachmentStore } from '../../../src/work-tracking/core/attachments/ports/__fakes__/FakeAttachmentStore.js';
import { FakeArchiveReader } from '../../../src/work-tracking/core/ports/__fakes__/FakeArchiveReader.js';
import {
  type ChatTarget,
  registerChatTarget,
  resetChatTargets,
} from '../../../src/work-tracking/core/ports/ChatTargets.port.js';
import { TARGET_CHAT_FEATURE } from '../../../src/work-tracking/core/target-chat/feature.js';
import { FakeChatFolders } from '../../../src/work-tracking/core/target-chat/ports/__fakes__/FakeChatFolders.js';
import { FakeTargetChatStore } from '../../../src/work-tracking/core/target-chat/ports/__fakes__/FakeTargetChatStore.js';
import { buildTargetChatPurpose } from '../../../src/work-tracking/core/target-chat/purpose.js';
import { TargetChatService } from '../../../src/work-tracking/core/target-chat/TargetChatService.js';
import {
  buildFormTarget,
  formTarget,
} from '../../../src/work-tracking/core/target-chat/targets/form.js';
import {
  WORK_ITEM_TARGET,
  workItemRepositoriesOf,
} from '../../../src/work-tracking/core/work-items/chat-target.js';
import { RecordingSessionHost } from '../../_helpers/cr-intake-harness.js';
import { withSessionTestGrants } from '../../_helpers/session-grants.js';

const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const OTHER_CUSTOMER = '00000000-0000-4000-8000-0000000000c2';
const ADA = 'auth0|ada';
const BOB = 'auth0|bob';

const CLAUDE_AGENT = '00000000-0000-4000-8000-000000000101';
const DSH_AGENT = '00000000-0000-4000-8000-000000000102';
const HEADLESS_AGENT = '00000000-0000-4000-8000-000000000103';
const NULL_AGENT = '00000000-0000-4000-8000-000000000104';

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('rest of it')]);

function agentOn(id: string, profileId: string, type = 'model'): Agent {
  const created = new Date('2026-01-01T00:00:00.000Z');
  return mapAgent({
    id,
    description: profileId,
    type,
    family: type === 'model' ? 'anthropic' : null,
    ...agentProfileFields(profileId),
    modelEntryId: null,
    modelEntry: null,
    configuration: { parameters: {} },
    isActive: true,
    createdAt: created,
    updatedAt: created,
  });
}

const AGENTS = new Map<string, Agent>([
  [CLAUDE_AGENT, agentOn(CLAUDE_AGENT, 'auto-session-claude-sonnet-5-5-medium')],
  [DSH_AGENT, agentOn(DSH_AGENT, 'auto-session-dsh-qwen3-coder')],
  [HEADLESS_AGENT, agentOn(HEADLESS_AGENT, 'headless-claude-sonnet-5-5')],
  [NULL_AGENT, agentOn(NULL_AGENT, 'no-model', 'null')],
]);

// A target of its own: a note with a title and a summary, its customer looked up by its id.
interface NoteRef {
  noteId: string;
}
interface NoteState {
  title: string;
  summary: string;
}

const NOTES = new Map<string, string>([
  ['n1', CUSTOMER],
  ['n2', CUSTOMER],
  ['n3', OTHER_CUSTOMER],
]);

const noteTarget: ChatTarget<NoteRef, NoteState> = {
  type: 'note',
  activityType: 'target_chat',
  allowedActivities: ['target_chat', 'note_chat'],
  refSchema: z.object({ noteId: z.string().min(1) }),
  stateSchema: z.object({ title: z.string(), summary: z.string() }),
  customerOf: (ref) => Promise.resolve(NOTES.get(ref.noteId) ?? null),
  describe: (ctx) =>
    Promise.resolve({ title: `the note ${ctx.ref.noteId}`, context: 'A note has two fields.' }),
  proposalSchema: () =>
    z.strictObject({
      title: z.string().max(50).optional(),
      summary: z.string().max(200).optional(),
    }),
  seen: (state, fields) =>
    Object.fromEntries(Object.entries(state).filter(([key]) => fields.includes(key))),
  tools: (ctx) => [
    {
      name: 'peek',
      description: 'The note as the latest message carried it.',
      inputSchema: {},
      handler: () => Promise.resolve({ customerId: ctx.customerId, state: ctx.state() }),
    },
  ],
};

const STATE: NoteState = { title: 'Login loops', summary: 'After SSO.' };

const formDescriptor = (version: number, keys: string[]) => ({
  version,
  purpose: 'A bug.',
  fields: keys.map((key) => ({ key, label: key, kind: 'text' })),
});

// A message's session opens in the background (02, A4): let it.
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

withSessionTestGrants();

describe('TargetChatService', () => {
  let store: FakeTargetChatStore;
  let folders: FakeChatFolders;
  let host: RecordingSessionHost;
  let attachmentStore: FakeAttachmentStore;
  let attachments: AttachmentsService;
  let agentFor: ReturnType<
    typeof vi.fn<(activity: string, customer: string) => Promise<string | null>>
  >;
  let clock: Date;
  let ids: number;
  let service: TargetChatService;
  let base: ConversationService;
  let log: FakeAgentSessionLog;
  let settings: FakeSettings;

  beforeEach(() => {
    settings = new FakeSettings();
    registerSettings(settings);
    registerChatTarget(noteTarget);
    store = new FakeTargetChatStore();
    folders = new FakeChatFolders();
    host = new RecordingSessionHost();
    attachmentStore = new FakeAttachmentStore();
    attachments = new AttachmentsService({
      store: attachmentStore,
      archives: new FakeArchiveReader(),
      retentionHours: 24,
    });
    agentFor = vi.fn(() => Promise.resolve<string | null>(CLAUDE_AGENT));
    clock = new Date();
    ids = 0;
    log = new FakeAgentSessionLog(createInMemoryStore());
    service = new TargetChatService({
      store,
      host: () => host,
      attachments: () => attachments,
      folders,
      agentFor,
      agentOf: (id) => Promise.resolve(AGENTS.get(id) ?? null),
      idleMinutes: 30,
      logger: pino({ level: 'silent' }),
      now: () => clock,
      newId: () => {
        ids += 1;
        return `00000000-0000-4000-8000-${String(ids).padStart(12, '0')}`;
      },
      holder: 'this-process',
      conversations: () => base,
      // Its rules through `ConversationAccess` (12, A2), over this base and today's grants.
      access: accessOr(() => base),
    });
    // Target chat is the base conversation's first purpose (02, A4): a message goes through the
    // base over the same host and the same rows.
    registerConversationPurpose(buildTargetChatPurpose(service, () => host));
    base = new ConversationService({
      host: () => host,
      log: () => log,
      store: () => store.asConversationStore(),
      logger: pino({ level: 'silent' }),
      now: () => clock,
    });
  });

  afterEach(() => {
    resetChatTargets();
    resetConversationPurposes();
    resetSettings();
  });

  const open = (noteId = 'n1', extra: { activity?: string } = {}) =>
    service.open(ADA, { type: 'note', ref: { noteId }, state: STATE, ...extra });

  const upload = (filename: string, contentType: string, content: Buffer) =>
    attachments.upload(person(ADA), { customerId: CUSTOMER, filename, contentType, content });

  async function talking(noteId = 'n1') {
    const { conversation } = await open(noteId);
    await service.tell(ADA, conversation.id, { text: 'help', state: STATE });
    await settle();
    return conversation;
  }

  // A form target's conversation of the chat's customer, with its first message (a work item's,
  // a merge conflict's).
  async function formChat(type: string, formId: string, state: Record<string, unknown>) {
    const { conversation } = await service.open(ADA, {
      type,
      ref: { customerId: CUSTOMER, formId },
      state,
      descriptor: formDescriptor(1, ['title']),
    });
    await service.tell(ADA, conversation.id, { text: 'help', state });
    await settle();
    return conversation;
  }

  async function proposed(noteId = 'n1') {
    const { conversation } = await open(noteId);
    await service.tell(ADA, conversation.id, { text: 'help', state: STATE });
    await settle();
    const answer = (await host.call(conversation.sessionKey, 'propose', {
      changes: { title: 'New title', summary: 'New summary' },
      rationale: 'Both better.',
    })) as { proposalId: string };
    return { conversation, proposalId: answer.proposalId };
  }

  const decidedEvents = () =>
    host.emitted.filter((e) => e.event.kind === 'target.proposal.decided');

  describe('open', () => {
    it('writes the row with the customer from customerOf, and opens no session', async () => {
      const view = await open('n3');
      expect(view.proposals).toEqual([]);
      const row = store.conversations.get(view.conversation.id);
      expect(row).toMatchObject({
        type: 'note',
        ref: { noteId: 'n3' },
        customerId: OTHER_CUSTOMER,
        openedBy: ADA,
        activityType: 'target_chat',
        agentId: CLAUDE_AGENT,
        descriptor: null,
        descriptorVersion: null,
        sessionKey: `target-chat:${view.conversation.id}`,
        state: 'open',
        sessionOpen: false,
      });
      expect(agentFor).toHaveBeenCalledWith('target_chat', OTHER_CUSTOMER);
      expect(host.opened).toEqual([]);
      expect(host.emitted).toEqual([]);
    });

    it('refuses a type no target registered', async () => {
      await expect(
        service.open(ADA, { type: 'nope', ref: { noteId: 'n1' }, state: STATE }),
      ).rejects.toMatchObject({ refusal: 'UNKNOWN_TARGET' });
    });

    it('refuses a ref or a state its target does not parse', async () => {
      await expect(
        service.open(ADA, { type: 'note', ref: { id: 'n1' }, state: STATE }),
      ).rejects.toMatchObject({ refusal: 'INVALID_TARGET' });
      await expect(
        service.open(ADA, { type: 'note', ref: { noteId: 'n1' }, state: { title: 3 } }),
      ).rejects.toMatchObject({ refusal: 'INVALID_TARGET' });
      expect(store.conversations.size).toBe(0);
    });

    it('takes an allowed activity and refuses any other', async () => {
      const view = await open('n1', { activity: 'note_chat' });
      expect(view.conversation.activityType).toBe('note_chat');
      expect(agentFor).toHaveBeenLastCalledWith('note_chat', CUSTOMER);
      await expect(open('n1', { activity: 'developer' })).rejects.toMatchObject({
        refusal: 'ACTIVITY_NOT_ALLOWED',
      });
    });

    it('refuses a target customerOf does not know', async () => {
      await expect(open('missing')).rejects.toMatchObject({ refusal: 'NOT_FOUND' });
    });

    it.each([
      ['no agent', null],
      ['the Null agent', NULL_AGENT],
      ['an agent that does not exist', '00000000-0000-4000-8000-0000000009ff'],
    ])('refuses NO_AGENT for %s, before any row', async (_what, agentId) => {
      agentFor.mockResolvedValue(agentId);
      await expect(open()).rejects.toMatchObject({ refusal: 'NO_AGENT' });
      expect(store.conversations.size).toBe(0);
    });

    it('opens on a headless agent: any agent that runs a model holds a chat', async () => {
      agentFor.mockResolvedValue(HEADLESS_AGENT);
      await open();
      expect(store.conversations.size).toBe(1);
    });
  });

  describe('tell', () => {
    // Intended change (02, A4): `tell` goes through the base, which emits the words — one
    // `owner.text`, with its sender — then `received`, then opens the session in the background.
    it('the base emits the words alone, and opens the session read-only on the profile with the state fenced in the prompt', async () => {
      const { conversation } = await open();
      const key = conversation.sessionKey;
      expect(
        await service.tell(ADA, conversation.id, { text: 'Draft the summary', state: STATE }),
      ).toBe('reopening');
      await settle();

      expect(host.emitted.filter((e) => e.event.kind === 'owner.text')).toEqual([
        {
          key,
          event: { kind: 'owner.text', actor: 'owner', text: 'Draft the summary', by: ADA },
        },
      ]);
      expect(host.emitted.map((e) => e.event.kind)).toEqual([
        'owner.text',
        'session.status',
        'session.status',
      ]);
      expect(JSON.stringify(host.emitted)).not.toContain('target-state');

      expect(host.opened).toHaveLength(1);
      const opened = host.lastOpen(key);
      expect(opened).toMatchObject({
        key,
        owner: featureOwner(TARGET_CHAT_FEATURE, conversation.id, CUSTOMER),
        harness: 'claude_code',
        maxBudgetUsd: 2,
        agentId: CLAUDE_AGENT,
      });
      const { params } = opened;
      expect(params).toMatchObject({
        cwd: `/data/target-chat/${conversation.id}`,
        model: 'claude-sonnet-5-5',
        authMode: 'subscription',
        effort: 'medium',
        // `sessions.maxTurns`' default, not the agent row's 40 (_plans/agent-run-caps-as-settings.md 2.4).
        maxTurns: 1000,
        permissionMode: 'default',
        tools: ['Read', 'Grep', 'Glob'],
        settingSources: [],
        disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
        allowedTools: ['mcp__target__propose', 'mcp__target__peek', 'Read', 'Grep', 'Glob'],
      });
      expect(params.sessionTools?.serverName).toBe('target');
      expect(params.sessionTools?.tools.map((t) => t.name)).toEqual(['propose', 'peek']);
      expect(params.systemPromptAppend).toContain('the note n1');
      expect(params.systemPromptAppend).toContain('A note has two fields.');
      expect(params.initialPrompt).toContain('Draft the summary');
      expect(params.initialPrompt).toContain('<target-state>');
      expect(params.initialPrompt).toContain(JSON.stringify(STATE, null, 2));
      expect(store.conversations.get(conversation.id)?.sessionOpen).toBe(true);
    });

    // Baseline (_plans/chats-read-code.md, 0.1): today's open params with nothing mounted, pinned
    // exactly — the key set, no `additionalDirectories`, the whole prompt, the tools and the
    // allowed tools; the session tools by server and tool name (they are closures built per open).
    it('baseline: the exact open params with nothing mounted', async () => {
      const { conversation } = await open();
      await service.tell(ADA, conversation.id, { text: 'Draft the summary', state: STATE });
      await settle();

      const { params } = host.lastOpen(conversation.sessionKey);
      expect(Object.keys(params).toSorted((a, b) => a.localeCompare(b))).toEqual([
        'allowedTools',
        'authMode',
        'correlationId',
        'cwd',
        'disallowedTools',
        'effort',
        'initialPrompt',
        'maxTurns',
        'model',
        'permissionMode',
        'sessionTools',
        'settingSources',
        'systemPromptAppend',
        'tools',
      ]);
      expect('additionalDirectories' in params).toBe(false);
      expect(params.systemPromptAppend).toBe(
        [
          'You are Rogo’s assistant beside a form a person is filling in. You help them get it right.',
          'It is: the note n1.',
          'A note has two fields.',
          'Each message ends with the target as the person sees it now, in a <target-state> block: read it, it is the truth, and never echo it back.',
          'To change anything, call `propose` with the fields and the values you suggest, and a one-line rationale. You never change the target yourself: the person accepts or dismisses each field in the form.',
          'Files the person attached are in your working folder; read them with Read. Keep replies short: the form is where the person looks.',
        ].join('\n\n'),
      );
      expect(params.tools).toEqual(['Read', 'Grep', 'Glob']);
      expect(params.allowedTools).toEqual([
        'mcp__target__propose',
        'mcp__target__peek',
        'Read',
        'Grep',
        'Glob',
      ]);
      expect({
        serverName: params.sessionTools?.serverName,
        tools: params.sessionTools?.tools.map((t) => t.name),
      }).toEqual({ serverName: 'target', tools: ['propose', 'peek'] });
    });

    it('sends a second message into the live session, queued', async () => {
      const { conversation } = await open();
      await service.tell(ADA, conversation.id, { text: 'one', state: STATE });
      await settle();
      const next = { title: 'Login loops after SSO', summary: 'Twice.' };
      expect(await service.tell(ADA, conversation.id, { text: 'two', state: next })).toBe('sent');
      expect(host.opened).toHaveLength(1);
      expect(host.sent).toHaveLength(1);
      // Intended change (02, A4): target chat's default priority, 'next', not `queue: true`.
      expect(host.sent[0]).toMatchObject({ key: conversation.sessionKey, priority: 'next' });
      expect(host.sent[0]?.text).toContain('two');
      expect(host.sent[0]?.text).toContain(JSON.stringify(next, null, 2));
      // The target's tools read the state of the latest message.
      await expect(host.call(conversation.sessionKey, 'peek', {})).resolves.toEqual({
        customerId: CUSTOMER,
        state: next,
      });
    });

    it('opens the session again when the send finds it parked', async () => {
      const { conversation } = await open();
      await service.tell(ADA, conversation.id, { text: 'one', state: STATE });
      await settle();
      // Parked with no handler told: the row still says open, the host has no process.
      await host.park(conversation.sessionKey, 'idle');
      await service.tell(ADA, conversation.id, { text: 'two', state: STATE });
      await settle();
      expect(host.sent).toEqual([]);
      expect(host.opened).toHaveLength(2);
      expect(host.lastOpen(conversation.sessionKey).params.initialPrompt).toContain('two');
    });

    it('opens it again after the park handler marked it parked', async () => {
      host.onParked(TARGET_CHAT_FEATURE, (key, why) => service.parked(key, why));
      const { conversation } = await open();
      await service.tell(ADA, conversation.id, { text: 'one', state: STATE });
      await settle();
      await host.park(conversation.sessionKey, 'idle');
      expect(store.conversations.get(conversation.id)?.sessionOpen).toBe(false);
      await service.tell(ADA, conversation.id, { text: 'two', state: STATE });
      await settle();
      expect(host.opened).toHaveLength(2);
      expect(store.conversations.get(conversation.id)?.sessionOpen).toBe(true);
    });

    it('refuses another person, a closed conversation and one that does not exist', async () => {
      const { conversation } = await open();
      await expect(
        service.tell(BOB, conversation.id, { text: 'hi', state: STATE }),
      ).rejects.toMatchObject({ refusal: 'NOT_OPENER' });
      await service.close(conversation.id);
      await expect(
        service.tell(ADA, conversation.id, { text: 'hi', state: STATE }),
      ).rejects.toMatchObject({ refusal: 'CLOSED' });
      await expect(
        service.tell(ADA, '00000000-0000-4000-8000-0000000009aa', { text: 'hi', state: STATE }),
      ).rejects.toMatchObject({ refusal: 'NOT_FOUND' });
      expect(host.opened).toEqual([]);
    });

    it('refuses a state its target does not parse', async () => {
      const { conversation } = await open();
      await expect(
        service.tell(ADA, conversation.id, { text: 'hi', state: { title: 1 } }),
      ).rejects.toMatchObject({ code: 'INVALID_TARGET', status: 422 });
      // Refused before the echo: nothing in the thread.
      expect(host.emitted).toEqual([]);
    });

    it('links the files to the conversation, copies them in and names them in the turn', async () => {
      const { conversation } = await open();
      const shot = await upload('shot one.png', 'image/png', PNG);
      const log = await upload('../app.log', 'text/plain', Buffer.from('boom\n'));
      await service.tell(ADA, conversation.id, {
        text: 'See these',
        state: STATE,
        attachmentIds: [shot.id, log.id],
      });
      await settle();

      const owned = await attachments.ofOwner({ kind: 'target_chat', id: conversation.id });
      expect(owned.map((f) => f.id)).toEqual([shot.id, log.id]);
      const shotName = `${shot.id.slice(0, 8)}-shot-one.png`;
      const logName = `${log.id.slice(0, 8)}-app.log`;
      const folder = folders.folders.get(conversation.id);
      expect([...(folder?.keys() ?? [])]).toEqual([shotName, logName]);
      expect(folder?.get(shotName)).toEqual(PNG);

      expect(host.emitted[0]?.event).toEqual({
        kind: 'owner.text',
        actor: 'owner',
        text: 'See these',
        by: ADA,
        attachmentIds: [shot.id, log.id],
      });
      const prompt = host.lastOpen(conversation.sessionKey).params.initialPrompt;
      expect(prompt).toContain(`(attached: shot one.png at ./${shotName})`);
      expect(prompt).toContain(`(attached: app.log at ./${logName})`);
      expect(prompt).not.toContain('cannot see');
    });

    it('caps the session at sessions.maxTurns set for the customer, never the agent row’s cap', async () => {
      await settings.override(SESSION_MAX_TURNS, 12, { level: 'customer', id: CUSTOMER });
      const { conversation } = await open();
      await service.tell(ADA, conversation.id, { text: 'Draft the summary', state: STATE });
      await settle();
      expect(host.lastOpen(conversation.sessionKey).params.maxTurns).toBe(12);
    });

    it('caps a dsh session at sessions.maxToolCalls, in tool calls', async () => {
      agentFor.mockResolvedValue(DSH_AGENT);
      await settings.override(SESSION_MAX_TURNS, 12, { level: 'customer', id: CUSTOMER });
      await settings.override(SESSION_MAX_TOOL_CALLS, 34, { level: 'customer', id: CUSTOMER });
      const { conversation } = await open();
      await service.tell(ADA, conversation.id, { text: 'Draft the summary', state: STATE });
      await settle();
      const opened = host.lastOpen(conversation.sessionKey);
      expect(opened.harness).toBe('dsh');
      expect(opened.params.maxTurns).toBe(34);
    });

    it('tells a harness that does not read images that the person attached one it cannot see', async () => {
      agentFor.mockResolvedValue(DSH_AGENT);
      const { conversation } = await open();
      const shot = await upload('shot.png', 'image/png', PNG);
      const notes = await upload('notes.md', 'text/markdown', Buffer.from('# notes'));
      await service.tell(ADA, conversation.id, {
        text: 'From the screenshot',
        state: STATE,
        attachmentIds: [shot.id, notes.id],
      });
      await settle();
      const opened = host.lastOpen(conversation.sessionKey);
      expect(opened.harness).toBe('dsh');
      const prompt = opened.params.initialPrompt;
      expect(prompt).toContain(
        '(The person attached an image, shot.png, which you cannot see: ask them to describe it.)',
      );
      expect(prompt).not.toContain('(attached: shot.png');
      // A text file it reads as any other.
      expect(prompt).toContain(`(attached: notes.md at ./${notes.id.slice(0, 8)}-notes.md)`);
    });

    it('refuses a file of another customer, and opens nothing', async () => {
      const { conversation } = await open();
      const foreign = await attachments.upload(person(ADA), {
        customerId: OTHER_CUSTOMER,
        filename: 'x.txt',
        contentType: 'text/plain',
        content: Buffer.from('x'),
      });
      await expect(
        service.tell(ADA, conversation.id, {
          text: 'hi',
          state: STATE,
          attachmentIds: [foreign.id],
        }),
      ).rejects.toMatchObject({ code: 'ATTACHMENT_NOT_FOUND', status: 422 });
      expect(host.opened).toEqual([]);
      expect(host.emitted).toEqual([]);
    });

    // Intended change (02, A4): the open runs after the answer, so its failure is the session's
    // `error` in the thread, not the call's; the message waits for the next open.
    it('removes the folder and leaves no session when the open fails; the next message opens it with both', async () => {
      const { conversation } = await open();
      const shot = await upload('shot.png', 'image/png', PNG);
      vi.spyOn(host, 'open').mockRejectedValueOnce(new Error('no slot'));
      expect(
        await service.tell(ADA, conversation.id, {
          text: 'hi',
          state: STATE,
          attachmentIds: [shot.id],
        }),
      ).toBe('reopening');
      await settle();
      expect(host.emitted.at(-1)?.event).toMatchObject({
        kind: 'session.status',
        status: 'error',
        reason: 'no slot',
      });
      expect(folders.folders.has(conversation.id)).toBe(false);
      expect(store.conversations.get(conversation.id)?.sessionOpen).toBe(false);
      // The next message tries again, and the first goes with it.
      await service.tell(ADA, conversation.id, { text: 'again', state: STATE });
      await settle();
      expect(store.conversations.get(conversation.id)?.sessionOpen).toBe(true);
      expect(host.lastOpen(conversation.sessionKey).params.initialPrompt).toContain('hi');
      expect(host.sent.map((m) => m.text.split('\n')[0])).toEqual(['again']);
    });
  });

  describe('propose', () => {
    it('stores what fits, with the values it saw, and emits target.proposal', async () => {
      const conversation = await talking();
      const answer = await host.call(conversation.sessionKey, 'propose', {
        changes: { title: 'Login loops after SSO' },
        rationale: 'Names the trigger.',
      });
      const [proposal] = await store.proposals(conversation.id);
      expect(answer).toEqual({
        proposalId: proposal?.id,
        fields: ['title'],
        status: 'shown to the person',
      });
      expect(proposal).toMatchObject({
        conversationId: conversation.id,
        changes: { title: 'Login loops after SSO' },
        rationale: 'Names the trigger.',
        descriptorVersion: null,
        seen: { title: 'Login loops' },
        decisions: [],
      });
      expect(host.emitted.at(-1)).toEqual({
        key: conversation.sessionKey,
        event: {
          kind: 'target.proposal',
          actor: 'agent',
          proposalId: proposal?.id,
          changes: { title: 'Login loops after SSO' },
          rationale: 'Names the trigger.',
        },
      });
      const view = await service.get(conversation.id);
      expect(view?.proposals.map((p) => p.id)).toEqual([proposal?.id]);
    });

    it('sees the values of the latest message, and keeps what it saw when the state moves on', async () => {
      const conversation = await talking();
      const first = await host.call(conversation.sessionKey, 'propose', {
        changes: { summary: 'Loops after SSO, twice.' },
        rationale: 'Clearer.',
      });
      await service.tell(ADA, conversation.id, {
        text: 'I edited it',
        state: { title: 'Login loops', summary: 'Mine now.' },
      });
      await host.call(conversation.sessionKey, 'propose', {
        changes: { summary: 'Loops after SSO.' },
        rationale: 'Shorter.',
      });
      const proposals = await store.proposals(conversation.id);
      expect(proposals.map((p) => p.seen)).toEqual([
        { summary: 'After SSO.' },
        { summary: 'Mine now.' },
      ]);
      expect(proposals[0]?.id).toBe((first as { proposalId: string }).proposalId);
    });

    it.each([
      ['a field the target does not have', { color: 'red' }],
      ['a value over its limit', { title: 'x'.repeat(51) }],
      ['a value of the wrong type', { title: 7 }],
      ['no field at all', {}],
    ])('refuses %s with a tool error and stores nothing', async (_what, changes) => {
      const conversation = await talking();
      const before = host.emitted.length;
      await expect(
        host.call(conversation.sessionKey, 'propose', { changes, rationale: 'Because.' }),
      ).rejects.toThrow();
      expect(store.proposalRows.size).toBe(0);
      expect(host.emitted).toHaveLength(before);
    });
  });

  describe('decide', () => {
    it('takes each field on its own: mixed outcomes on one proposal, one after another', async () => {
      const { conversation, proposalId } = await proposed();
      const afterTitle = await service.decide(ADA, conversation.id, proposalId, {
        field: 'title',
        outcome: 'accepted',
        value: 'New title, edited',
      });
      expect(afterTitle.decisions).toEqual([
        expect.objectContaining({
          field: 'title',
          outcome: 'accepted',
          value: 'New title, edited',
          decidedBy: ADA,
        }),
      ]);
      const afterSummary = await service.decide(ADA, conversation.id, proposalId, {
        field: 'summary',
        outcome: 'dismissed',
      });
      expect(afterSummary.decisions.map((d) => [d.field, d.outcome, d.value])).toEqual([
        ['title', 'accepted', 'New title, edited'],
        ['summary', 'dismissed', null],
      ]);
      expect(decidedEvents().map((e) => e.event)).toEqual([
        {
          kind: 'target.proposal.decided',
          actor: 'owner',
          proposalId,
          field: 'title',
          outcome: 'accepted',
        },
        {
          kind: 'target.proposal.decided',
          actor: 'owner',
          proposalId,
          field: 'summary',
          outcome: 'dismissed',
        },
      ]);
    });

    it('answers the same decision again and writes nothing new; refuses a different one', async () => {
      const { conversation, proposalId } = await proposed();
      await service.decide(ADA, conversation.id, proposalId, {
        field: 'title',
        outcome: 'accepted',
      });
      const again = await service.decide(ADA, conversation.id, proposalId, {
        field: 'title',
        outcome: 'accepted',
      });
      expect(again.decisions).toHaveLength(1);
      expect(store.decisions).toHaveLength(1);
      expect(decidedEvents()).toHaveLength(1);
      await expect(
        service.decide(ADA, conversation.id, proposalId, { field: 'title', outcome: 'dismissed' }),
      ).rejects.toMatchObject({ refusal: 'DECIDED_OTHERWISE' });
      expect(store.decisions).toHaveLength(1);
    });

    it('refuses a field the proposal does not change, and a proposal of another conversation', async () => {
      const { conversation, proposalId } = await proposed('n1');
      const other = await proposed('n2');
      await expect(
        service.decide(ADA, conversation.id, proposalId, { field: 'color', outcome: 'accepted' }),
      ).rejects.toMatchObject({ refusal: 'NOT_A_FIELD' });
      await expect(
        service.decide(ADA, conversation.id, other.proposalId, {
          field: 'title',
          outcome: 'accepted',
        }),
      ).rejects.toMatchObject({ refusal: 'NOT_FOUND' });
      await expect(
        service.decide(BOB, conversation.id, proposalId, { field: 'title', outcome: 'accepted' }),
      ).rejects.toMatchObject({ refusal: 'NOT_OPENER' });
      expect(store.decisions).toEqual([]);
    });

    it('tells the model what the person decided with the next message, once', async () => {
      const { conversation, proposalId } = await proposed();
      await service.decide(ADA, conversation.id, proposalId, {
        field: 'title',
        outcome: 'accepted',
      });
      await service.decide(ADA, conversation.id, proposalId, {
        field: 'summary',
        outcome: 'dismissed',
      });
      await service.tell(ADA, conversation.id, { text: 'next', state: STATE });
      await service.tell(ADA, conversation.id, { text: 'after', state: STATE });
      expect(host.sent[0]?.text).toContain(
        '(Since your last proposal the person decided: title accepted; summary dismissed.)',
      );
      expect(host.sent[1]?.text).not.toContain('Since your last proposal');
    });
  });

  describe('close', () => {
    it('closes the session, removes the folder and the links, and closes the row', async () => {
      const { conversation } = await open();
      const shot = await upload('shot.png', 'image/png', PNG);
      await service.tell(ADA, conversation.id, {
        text: 'hi',
        state: STATE,
        attachmentIds: [shot.id],
      });
      await settle();
      await expect(service.close(conversation.id)).resolves.toBe(true);
      expect(host.closed).toEqual([conversation.sessionKey]);
      expect(folders.folders.has(conversation.id)).toBe(false);
      expect(await attachments.ofOwner({ kind: 'target_chat', id: conversation.id })).toEqual([]);
      expect(store.conversations.get(conversation.id)).toMatchObject({
        state: 'closed',
        sessionOpen: false,
        closedAt: clock,
      });
      // The file stays, unreferenced, for the attachments sweep.
      expect(attachmentStore.files.get(shot.id)?.unreferencedSince).not.toBeNull();
    });

    it('lets only the opener close it', async () => {
      const { conversation } = await open();
      await expect(service.closeAs(BOB, conversation.id)).rejects.toMatchObject({
        refusal: 'NOT_OPENER',
      });
      await expect(service.closeAs(ADA, conversation.id)).resolves.toBe(true);
      await expect(service.closeAs(ADA, '00000000-0000-4000-8000-0000000009aa')).resolves.toBe(
        false,
      );
    });
  });

  describe('sweep and recovery', () => {
    it('closes the conversations idle past the window and removes folders no open one holds', async () => {
      const idle = (await open('n1')).conversation;
      const busy = (await open('n2')).conversation;
      clock = new Date(Date.now() + 31 * 60_000);
      await service.tell(ADA, busy.id, { text: 'still here', state: STATE });
      await folders.prepare('00000000-0000-4000-8000-0000000000ff');

      await expect(service.sweep()).resolves.toEqual({ closed: 1, folders: 1 });
      expect(store.conversations.get(idle.id)?.state).toBe('closed');
      expect(store.conversations.get(busy.id)?.state).toBe('open');
      expect(await folders.list()).toEqual([busy.id]);
    });

    it('answers null while another process holds the lease', async () => {
      await open();
      clock = new Date(Date.now() + 31 * 60_000);
      await store.takeLease('another-process', 60_000);
      await expect(service.sweep()).resolves.toBeNull();
      expect([...store.conversations.values()].map((c) => c.state)).toEqual(['open']);
    });

    it('parks every open conversation that held a session after a restart', async () => {
      const live = (await open('n1')).conversation;
      const quiet = (await open('n2')).conversation;
      await service.tell(ADA, live.id, { text: 'hi', state: STATE });
      await settle();
      await expect(service.recover()).resolves.toBe(1);
      expect(store.conversations.get(live.id)?.sessionOpen).toBe(false);
      expect(store.conversations.get(quiet.id)?.sessionOpen).toBe(false);
    });
  });

  describe('with the form target', () => {
    const ref = { customerId: CUSTOMER, formId: 'new-bug' };

    it('keeps the descriptor and its version, and holds a proposal to the one the latest message sent', async () => {
      registerChatTarget(formTarget);
      const { conversation } = await service.open(ADA, {
        type: 'form',
        ref,
        state: { title: 'x', severity: null },
        descriptor: formDescriptor(1, ['title', 'severity']),
      });
      expect(conversation).toMatchObject({ customerId: CUSTOMER, descriptorVersion: 1 });
      await service.tell(ADA, conversation.id, { text: 'hi', state: { title: 'x' } });
      // The session opens in the background (it reads its turn cap first).
      await settle();
      await host.call(conversation.sessionKey, 'propose', {
        changes: { severity: 'high' },
        rationale: 'It blocks sign-in.',
      });
      await service.tell(ADA, conversation.id, {
        text: 'I changed the kind',
        state: { title: 'x' },
        descriptor: formDescriptor(2, ['title']),
      });
      expect(store.conversations.get(conversation.id)?.descriptorVersion).toBe(2);
      await expect(
        host.call(conversation.sessionKey, 'propose', {
          changes: { severity: 'high' },
          rationale: 'Again.',
        }),
      ).rejects.toThrow('does not fit the target');
      await host.call(conversation.sessionKey, 'propose', {
        changes: { title: 'Sign-in loops' },
        rationale: 'Clearer.',
      });
      const proposals = await store.proposals(conversation.id);
      expect(proposals.map((p) => [p.descriptorVersion, p.changes, p.seen])).toEqual([
        [1, { severity: 'high' }, { severity: null }],
        [2, { title: 'Sign-in loops' }, { title: 'x' }],
      ]);
    });

    it('refuses an open whose descriptor does not parse', async () => {
      registerChatTarget(formTarget);
      await expect(
        service.open(ADA, { type: 'form', ref, state: {}, descriptor: { version: 1 } }),
      ).rejects.toMatchObject({ refusal: 'INVALID_TARGET' });
    });
  });

  describe('joinAllowed', () => {
    it('lets the opener join while it is open, and nobody else', async () => {
      const { conversation } = await open();
      await expect(service.joinAllowed(conversation.id, ADA, 'join')).resolves.toBe(true);
      await expect(service.joinAllowed(conversation.id, BOB, 'join')).resolves.toBe(false);
      await expect(
        service.joinAllowed('00000000-0000-4000-8000-0000000009aa', ADA, 'join'),
      ).resolves.toBe(false);
      await service.close(conversation.id);
      await expect(service.joinAllowed(conversation.id, ADA, 'join')).resolves.toBe(false);
    });

    it('still delivers a closed chat’s last events to its opener alone', async () => {
      const { conversation } = await open();
      await service.close(conversation.id);
      await expect(service.joinAllowed(conversation.id, ADA, 'delivery')).resolves.toBe(true);
      await expect(service.joinAllowed(conversation.id, BOB, 'delivery')).resolves.toBe(false);
      await expect(
        service.joinAllowed('00000000-0000-4000-8000-0000000009aa', ADA, 'delivery'),
      ).resolves.toBe(false);
    });
  });
  // _plans/chats-read-code.md 2.1, 2.3: the real workspace service over a recording engine, so the
  // purpose's `workspace` → `workspaceOf` → the target's `repositoriesOf` path runs whole.
  describe('the workspace', () => {
    const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
    const OWN_PROJECT = '00000000-0000-4000-8000-0000000000d1';
    const FOREIGN_PROJECT = '00000000-0000-4000-8000-0000000000d2';
    const OWN_REPO = '00000000-0000-4000-8000-0000000000e1';
    const FOREIGN_REPO = '00000000-0000-4000-8000-0000000000e2';
    const READS_CODE_LINE =
      'The read-only checkouts below are for searching the code (Grep, Glob) and reading whole files. Where one of your tools shows something a checkout cannot — a conflict’s sides, what a commit changed — use that tool for it.';

    // The engine as the base sees it: every call recorded; a branch is always there.
    class RecordingCheckouts implements WorkspaceCheckouts {
      readonly pinned: { repositoryId: string; branch?: string; fallback?: string }[] = [];
      readonly prepared: string[] = [];
      readonly released: string[] = [];
      failRelease = false;

      pinBranch(repositoryId: string, branch?: string, fallback?: string) {
        this.pinned.push({
          repositoryId,
          ...(branch !== undefined && { branch }),
          ...(fallback !== undefined && { fallback }),
        });
        return Promise.resolve({ sha: SHA, branch: branch ?? 'main', fellBack: false });
      }

      prepare(id: string, pins: readonly { repositoryId: string; sha: string }[]) {
        this.prepared.push(id);
        return Promise.resolve({
          dirs: pins.map((pin) => ({
            repositoryId: pin.repositoryId,
            name: `repo-${pin.repositoryId.slice(-2)}`,
            path: `/data/worktrees/conversations/${id}/repo-${pin.repositoryId.slice(-2)}`,
          })),
        });
      }

      release(id: string): Promise<void> {
        this.released.push(id);
        return this.failRelease ? Promise.reject(new Error('busy')) : Promise.resolve();
      }
    }

    let checkouts: RecordingCheckouts;
    let seen: unknown[];

    beforeEach(() => {
      checkouts = new RecordingCheckouts();
      seen = [];
      registerConversationWorkspaces(
        new ConversationWorkspacesService({
          checkouts,
          store: () => store.asConversationStore(),
          logger: pino({ level: 'silent' }),
        }),
      );
      // The note target naming one repository, and recording the ctx it was asked with.
      registerChatTarget({
        ...noteTarget,
        repositoriesOf: (ctx) => {
          seen.push(ctx);
          return Promise.resolve([{ repositoryId: OWN_REPO }]);
        },
      });
      registerOrgDirectory(
        new FakeOrgDirectory({
          clients: [{ id: 'client-1', name: 'Shyfox' }],
          customers: [
            { id: CUSTOMER, clientId: 'client-1', name: 'Rogo' },
            { id: OTHER_CUSTOMER, clientId: 'client-1', name: 'Ledgerly' },
          ],
          products: [
            {
              id: 'product-own',
              customerId: CUSTOMER,
              name: 'Rogo',
              projects: [{ id: OWN_PROJECT, productId: 'product-own', name: 'api' }],
            },
            {
              id: 'product-foreign',
              customerId: OTHER_CUSTOMER,
              name: 'Ledgerly',
              projects: [{ id: FOREIGN_PROJECT, productId: 'product-foreign', name: 'payments' }],
            },
          ],
          repositories: [
            { id: OWN_REPO, projectId: OWN_PROJECT, name: 'api', defaultBranch: 'main' },
            {
              id: FOREIGN_REPO,
              projectId: FOREIGN_PROJECT,
              name: 'payments',
              defaultBranch: 'main',
            },
          ],
        }),
      );
    });

    afterEach(() => {
      resetConversationWorkspaces();
      resetOrgDirectory();
      resetBaseConflicts();
      resetChangeRequestService();
    });

    it('mounts its target’s repositories: the folders, the confinement, the read tools once each, the line', async () => {
      const conversation = await talking();
      const { params } = host.lastOpen(conversation.sessionKey);
      const dir = `/data/worktrees/conversations/${conversation.id}/repo-e1`;

      // Asked with the ctx `openSession` builds: the latest state, the stored customer.
      expect(seen).toEqual([
        { ref: { noteId: 'n1' }, customerId: CUSTOMER, state: STATE, descriptor: null },
      ]);
      expect(checkouts.pinned).toEqual([{ repositoryId: OWN_REPO }]);
      expect(checkouts.prepared).toEqual([conversation.id]);
      expect(Object.keys(params).toSorted((a, b) => a.localeCompare(b))).toEqual([
        'additionalDirectories',
        'allowedTools',
        'authMode',
        'confineReads',
        'correlationId',
        'cwd',
        'disallowedTools',
        'effort',
        'initialPrompt',
        'maxTurns',
        'model',
        'permissionMode',
        'sessionTools',
        'settingSources',
        'systemPromptAppend',
        'tools',
      ]);
      expect(params.cwd).toBe(`/data/target-chat/${conversation.id}`);
      expect(params.additionalDirectories).toEqual([dir]);
      expect(params.confineReads).toBe(true);
      // Target chat already loads the read tools: the union adds none twice.
      expect(params.tools).toEqual(['Read', 'Grep', 'Glob']);
      expect(params.allowedTools).toEqual([
        'mcp__target__propose',
        'mcp__target__peek',
        'Read',
        'Grep',
        'Glob',
      ]);
      expect(params.systemPromptAppend).toBe(
        [
          'You are Rogo’s assistant beside a form a person is filling in. You help them get it right.',
          'It is: the note n1.',
          'A note has two fields.',
          'Each message ends with the target as the person sees it now, in a <target-state> block: read it, it is the truth, and never echo it back.',
          'To change anything, call `propose` with the fields and the values you suggest, and a one-line rationale. You never change the target yourself: the person accepts or dismisses each field in the form.',
          'Files the person attached are in your working folder; read them with Read. Keep replies short: the form is where the person looks.',
          READS_CODE_LINE,
          [
            'The code this conversation may read, with Read, Grep and Glob (read-only: nothing in it can be changed):',
            `repo-e1: ${dir} @ main a1b2c3d`,
          ].join('\n'),
        ].join('\n\n'),
      );
    });

    it('mounts nothing for a target that names no code: the params are the baseline’s', async () => {
      registerChatTarget(noteTarget);
      const conversation = await talking();
      const { params } = host.lastOpen(conversation.sessionKey);
      expect('additionalDirectories' in params).toBe(false);
      expect('confineReads' in params).toBe(false);
      expect(params.systemPromptAppend).not.toContain('checkout');
      expect(checkouts.pinned).toEqual([]);
    });

    it('mounts nothing on a harness that reads no extra directories, and never asks the target', async () => {
      agentFor.mockResolvedValue(DSH_AGENT);
      const conversation = await talking();
      const { params } = host.lastOpen(conversation.sessionKey);
      expect(host.lastOpen(conversation.sessionKey).harness).toBe('dsh');
      expect('additionalDirectories' in params).toBe(false);
      expect('confineReads' in params).toBe(false);
      expect(params.systemPromptAppend).not.toContain('checkout');
      expect(seen).toEqual([]);
      expect(checkouts.pinned).toEqual([]);
    });

    it('a work item mounts its own customer’s projects’ repositories only: a foreign project id mounts nothing', async () => {
      registerChatTarget(
        buildFormTarget({ type: WORK_ITEM_TARGET, repositoriesOf: workItemRepositoriesOf }),
      );
      const foreign = await formChat(WORK_ITEM_TARGET, 'wi-1', {
        title: 'x',
        projectIds: [FOREIGN_PROJECT],
      });
      expect('additionalDirectories' in host.lastOpen(foreign.sessionKey).params).toBe(false);
      expect(checkouts.pinned).toEqual([]);

      const both = await formChat(WORK_ITEM_TARGET, 'wi-2', {
        title: 'x',
        projectIds: [FOREIGN_PROJECT, OWN_PROJECT],
      });
      expect(host.lastOpen(both.sessionKey).params.additionalDirectories).toEqual([
        `/data/worktrees/conversations/${both.id}/repo-e1`,
      ]);
      expect(checkouts.pinned).toEqual([{ repositoryId: OWN_REPO }]);
    });

    it('a merge conflict mounts its CR’s repository at the CR branch, the target branch the fallback — and nothing when the repository is another customer’s', async () => {
      const crs = new Map([
        ['merge-own', OWN_REPO],
        ['merge-foreign', FOREIGN_REPO],
      ]);
      registerBaseConflicts({
        get: (id: string) =>
          Promise.resolve(crs.has(id) ? { id, changeRequestId: `cr-${id}`, items: [] } : null),
      } as unknown as IBaseConflicts);
      registerChangeRequestService({
        findById: (id: string) =>
          Promise.resolve({
            id,
            repositoryId: crs.get(id.slice(3)),
            featureBranchName: 'rogo/cr-7',
            targetBranch: 'develop',
          }),
      } as unknown as IChangeRequestService);
      registerChatTarget(
        buildFormTarget({
          type: MERGE_CONFLICT_TARGET,
          repositoriesOf: mergeConflictRepositoriesOf,
        }),
      );

      const foreign = await formChat(MERGE_CONFLICT_TARGET, 'merge-foreign', { title: 'x' });
      expect('additionalDirectories' in host.lastOpen(foreign.sessionKey).params).toBe(false);
      expect(checkouts.pinned).toEqual([]);

      const own = await formChat(MERGE_CONFLICT_TARGET, 'merge-own', { title: 'x' });
      expect(host.lastOpen(own.sessionKey).params.additionalDirectories).toEqual([
        `/data/worktrees/conversations/${own.id}/repo-e1`,
      ]);
      expect(checkouts.pinned).toEqual([
        { repositoryId: OWN_REPO, branch: 'rogo/cr-7', fallback: 'develop' },
      ]);
    });

    it.each([
      ['SessionAlreadyOpenError', (key: string) => new SessionAlreadyOpenError(key)],
      ['SessionBusyError', (key: string) => new SessionBusyError(key)],
    ])('an open refused with %s releases nothing: the session is not ours to tear down', async (_what, refusal) => {
      const { conversation } = await open();
      vi.spyOn(host, 'open').mockRejectedValueOnce(refusal(conversation.sessionKey));
      await service.tell(ADA, conversation.id, { text: 'hi', state: STATE });
      await settle();
      expect(checkouts.prepared).toEqual([conversation.id]);
      expect(checkouts.released).toEqual([]);
      expect(folders.folders.has(conversation.id)).toBe(true);
    });

    it('any other failed open releases the checkout, with the folder', async () => {
      const { conversation } = await open();
      vi.spyOn(host, 'open').mockRejectedValueOnce(new Error('no slot'));
      await service.tell(ADA, conversation.id, { text: 'hi', state: STATE });
      await settle();
      expect(checkouts.released).toEqual([conversation.id]);
      expect(folders.folders.has(conversation.id)).toBe(false);
      expect(store.conversations.get(conversation.id)?.sessionOpen).toBe(false);
    });

    it('a release that fails is logged, and the open’s own error is the one that stands', async () => {
      const { conversation } = await open();
      checkouts.failRelease = true;
      vi.spyOn(host, 'open').mockRejectedValueOnce(new Error('no slot'));
      await service.tell(ADA, conversation.id, { text: 'hi', state: STATE });
      await settle();
      expect(checkouts.released).toEqual([conversation.id]);
      expect(host.emitted.at(-1)?.event).toMatchObject({
        kind: 'session.status',
        status: 'error',
        reason: 'no slot',
      });
      expect(folders.folders.has(conversation.id)).toBe(false);
    });
  });
});
