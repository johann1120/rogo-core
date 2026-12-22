// "Ask about this CR" (the `cr` start on the Ask framework, intake-reruns-and-ask-about-intake
// Phase 4; the CR assistant before it): its workspace (_plans/chats-read-code.md 2.2, 2.3) over fakes: the purpose's `workspace`
// is the CR's repository at its branch (the target branch the fallback, a draft its target branch
// alone), and nothing for a CR gone or a repository that is now another customer's; the open path
// mounts it on a harness that reads extra directories, its empty tool lists gaining the read tools
// and its prompt its line only then; and a failed open releases the checkout — except when the
// session is already open (`SessionAlreadyOpenError`, `SessionBusyError`), which is not this open's
// to tear down. A release that fails is logged; the open's own error is what the caller gets.
//
// The person's open one (_plans/conversation-windows-and-detail-level.md 4.2): a second open
// returns the same conversation and opens no second session, two at once write one row, another
// person gets their own, and after End a new one; one at the CR's former customer is not theirs
// now. The open rule still comes first, and the open one comes back with no agent assigned now.

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentProfileFields } from '../../../prisma/seed-agents.js';
import {
  type AskService,
  askSystemPromptOf,
} from '../../../src/agent-execution/core/assist/AskService.js';
import {
  SessionAlreadyOpenError,
  SessionBusyError,
} from '../../../src/agent-execution/core/domain/session-errors.js';
import { FakeConversationStore } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationStore.js';
import { FakeConversationWorkspaces } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationWorkspaces.js';
import type {
  AccessDecision,
  IConversationAccess,
} from '../../../src/agent-execution/core/ports/ConversationAccess.port.js';
import type { ConversationView } from '../../../src/agent-execution/core/ports/Conversations.port.js';
import {
  registerConversationWorkspaces,
  resetConversationWorkspaces,
} from '../../../src/agent-execution/core/ports/ConversationWorkspaces.port.js';
import {
  type CrAskCode,
  crAskSubjectOf,
} from '../../../src/change-requests/core/assist-starts/cr.js';
import {
  SESSION_MAX_TOOL_CALLS,
  SESSION_MAX_TURNS,
} from '../../../src/platform/core/domain/settings/sessions.js';
import { registerSettings, resetSettings } from '../../../src/platform/core/ports/Settings.port.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { mapAgent } from '../../../src/shared/infrastructure/data/prisma/mappers.js';
import { crAskService, crStart } from '../../_helpers/ask-cr.js';
import { RecordingSessionHost } from '../../_helpers/cr-intake-harness.js';
import { withSessionTestGrants } from '../../_helpers/session-grants.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const OTHER_CUSTOMER = '00000000-0000-4000-8000-0000000000c2';
const CR = '00000000-0000-4000-8000-0000000000a1';
const REPO = '00000000-0000-4000-8000-0000000000e1';
const CLAUDE_AGENT = '00000000-0000-4000-8000-000000000101';
const DSH_AGENT = '00000000-0000-4000-8000-000000000102';
const ADA = 'auth0|ada';
const SUBJECT = { number: 7, title: 'Assist me' };
const DIR = '/data/worktrees/conversations/conv-1/sample-repo';
const LINE = `Read-only checkouts …\nsample-repo: ${DIR} @ rogo/cr-7 0123456`;

function agentOn(id: string, profileId: string): Agent {
  const created = new Date('2026-01-01T00:00:00.000Z');
  return mapAgent({
    id,
    description: profileId,
    type: 'model',
    family: 'anthropic',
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
]);

const ALLOW = {
  canWrite: () => Promise.resolve({ ok: true }),
  canOpen: () => Promise.resolve({ ok: true }),
} as unknown as IConversationAccess;

function aView(over: Partial<ConversationView> = {}): ConversationView {
  return {
    id: 'conv-1',
    purpose: 'assist',
    type: 'change_request',
    ref: { kind: 'cr', subjectId: CR },
    customerId: CUSTOMER,
    openedBy: ADA,
    state: 'open',
    sessionKey: 'assist:conv-1',
    live: false,
    ...over,
  };
}

withSessionTestGrants();

describe('AskService, the cr start — its workspace', () => {
  let host: RecordingSessionHost;
  let workspaces: FakeConversationWorkspaces;
  let code: CrAskCode | null;
  let owner: string | null;
  let agentId: string;
  let warn: unknown;
  let service: AskService;
  let settings: FakeSettings;

  beforeEach(async () => {
    settings = new FakeSettings();
    await settings.override('ask.access', 'confined');
    registerSettings(settings);
    host = new RecordingSessionHost();
    workspaces = new FakeConversationWorkspaces();
    workspaces.next = { readDirs: [DIR], promptLine: LINE };
    registerConversationWorkspaces(workspaces);
    code = { repositoryId: REPO, featureBranchName: 'rogo/cr-7', targetBranch: 'develop' };
    owner = CUSTOMER;
    agentId = CLAUDE_AGENT;
    const logger = pino({ level: 'silent' });
    warn = vi.spyOn(logger, 'warn');
    const store = new FakeConversationStore();
    service = crAskService({
      store: () => store,
      host: () => host,
      access: () => ALLOW,
      customerOf: () => Promise.resolve(CUSTOMER),
      subjectOf: () => Promise.resolve(SUBJECT),
      crOf: () => Promise.resolve(code),
      customerOfRepository: () => Promise.resolve(owner),
      agentFor: () => Promise.resolve(agentId),
      agentOf: (id) => Promise.resolve(AGENTS.get(id) ?? null),
      folderOf: (id) => Promise.resolve(`/data/cr-assist/${id}`),
      logger,
      newId: () => 'conv-1',
    });
  });

  afterEach(() => {
    resetConversationWorkspaces();
    resetSettings();
  });

  describe('workspaceOf', () => {
    it('keeps the committed feature and target branches beside each other without a live worktree', async () => {
      await expect(service.workspaceOf(aView(), EVERYONE)).resolves.toEqual([
        {
          repositoryId: REPO,
          checkoutKey: 'feature',
          branch: 'rogo/cr-7',
          fallbackBranch: 'develop',
        },
        { repositoryId: REPO, checkoutKey: 'target', branch: 'develop' },
      ]);
    });

    it('is the target branch alone for a draft not yet cut', async () => {
      code = { repositoryId: REPO, featureBranchName: null, targetBranch: 'develop' };
      await expect(service.workspaceOf(aView(), EVERYONE)).resolves.toEqual([
        { repositoryId: REPO, checkoutKey: 'target', branch: 'develop' },
      ]);
    });

    it('is nothing for a CR gone, a repository now another customer’s, or no customer', async () => {
      code = null;
      await expect(service.workspaceOf(aView(), EVERYONE)).resolves.toEqual([]);
      code = { repositoryId: REPO, featureBranchName: 'rogo/cr-7', targetBranch: 'develop' };
      owner = OTHER_CUSTOMER;
      await expect(service.workspaceOf(aView(), EVERYONE)).resolves.toEqual([]);
      owner = CUSTOMER;
      await expect(service.workspaceOf(aView({ customerId: null }), EVERYONE)).resolves.toEqual([]);
    });
  });

  describe('the turn cap', () => {
    it('is sessions.maxTurns’ default, never the agent row’s 40', async () => {
      await service.open(crStart(CR), ADA);
      expect(host.lastOpen('assist:conv-1').params.maxTurns).toBe(1000);
    });

    it('is sessions.maxTurns at the CR’s repository, over its customer’s', async () => {
      await settings.override(SESSION_MAX_TURNS, 8, { level: 'customer', id: CUSTOMER });
      await settings.override(SESSION_MAX_TURNS, 6, { level: 'repository', id: REPO });
      await service.open(crStart(CR), ADA);
      expect(host.lastOpen('assist:conv-1').params.maxTurns).toBe(6);
    });

    it('is the customer’s when the CR is gone from under it', async () => {
      await settings.override(SESSION_MAX_TURNS, 8, { level: 'customer', id: CUSTOMER });
      code = null;
      await service.open(crStart(CR), ADA);
      expect(host.lastOpen('assist:conv-1').params.maxTurns).toBe(8);
    });

    it('is sessions.maxToolCalls on a dsh agent', async () => {
      agentId = DSH_AGENT;
      await settings.override(SESSION_MAX_TOOL_CALLS, 23, { level: 'repository', id: REPO });
      await service.open(crStart(CR), ADA);
      expect(host.lastOpen('assist:conv-1').params.maxTurns).toBe(23);
    });
  });

  describe('the open path', () => {
    it('mounts nothing on a harness that reads no extra directories: `[]` kept, its own prompt', async () => {
      agentId = DSH_AGENT;
      await service.open(crStart(CR), ADA);
      expect(workspaces.mounts).toEqual([]);
      const { params } = host.lastOpen('assist:conv-1');
      expect(params.tools).toEqual([]);
      expect(params.allowedTools).toEqual([]);
      expect('additionalDirectories' in params).toBe(false);
      expect('confineReads' in params).toBe(false);
      expect(params.systemPromptAppend).toBe(askSystemPromptOf(crAskSubjectOf(SUBJECT, CR)));
    });

    it('a failed mount is logged and the session opens without code', async () => {
      workspaces.mountError = new Error('fetch hung');
      await service.open(crStart(CR), ADA);
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'conv-1' }),
        'conversation.workspace.failed',
      );
      // No checkout: only the confined Read and Grep every session has (cr-assist-tool-limits 1.2).
      const { params } = host.lastOpen('assist:conv-1');
      expect(params.tools).toEqual(['Read', 'Grep']);
      expect(params.confineReads).toBe(true);
      expect('additionalDirectories' in params).toBe(false);
    });

    it.each([
      ['SessionAlreadyOpenError', new SessionAlreadyOpenError('assist:conv-1')],
      ['SessionBusyError', new SessionBusyError('assist:conv-1')],
    ])('an open refused with %s releases nothing', async (_what, refusal) => {
      vi.spyOn(host, 'open').mockRejectedValueOnce(refusal);
      await expect(service.open(crStart(CR), ADA)).rejects.toBe(refusal);
      expect(workspaces.mounts).toHaveLength(1);
      expect(workspaces.released).toEqual([]);
    });

    it('any other failed open releases the checkout and throws its own error', async () => {
      const failure = new Error('no slot');
      vi.spyOn(host, 'open').mockRejectedValueOnce(failure);
      await expect(service.open(crStart(CR), ADA)).rejects.toBe(failure);
      expect(workspaces.released).toEqual(['conv-1']);
    });

    it('a release that fails is logged; the open’s own error stands', async () => {
      const failure = new Error('no slot');
      workspaces.releaseError = new Error('busy');
      vi.spyOn(host, 'open').mockRejectedValueOnce(failure);
      await expect(service.open(crStart(CR), ADA)).rejects.toBe(failure);
      expect(workspaces.released).toEqual(['conv-1']);
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'conv-1' }),
        'conversation.workspace.release_failed',
      );
    });

    it('a re-open mounts and releases the same way', async () => {
      await service.open(crStart(CR), ADA);
      await host.close('assist:conv-1');
      const failure = new Error('no slot');
      vi.spyOn(host, 'open').mockRejectedValueOnce(failure);
      await expect(service.reopen('conv-1', 'again')).rejects.toBe(failure);
      expect(workspaces.mounts).toHaveLength(2);
      expect(workspaces.released).toEqual(['conv-1']);
    });
  });
});

describe('AskService, the cr start — the person’s open one', () => {
  const BOB = 'auth0|bob';
  let host: RecordingSessionHost;
  let store: FakeConversationStore;
  let customer: string;
  let agentId: string | null;
  let allowed: AccessDecision;
  let service: AskService;

  beforeEach(async () => {
    const confined = new FakeSettings();
    await confined.override('ask.access', 'confined');
    registerSettings(confined);
    host = new RecordingSessionHost();
    store = new FakeConversationStore();
    customer = CUSTOMER;
    agentId = CLAUDE_AGENT;
    allowed = { ok: true };
    let n = 0;
    service = crAskService({
      store: () => store,
      host: () => host,
      access: () => ({ canOpen: () => Promise.resolve(allowed) }) as unknown as IConversationAccess,
      customerOf: () => Promise.resolve(customer),
      subjectOf: () => Promise.resolve(SUBJECT),
      crOf: () => Promise.resolve(null),
      customerOfRepository: () => Promise.resolve(null),
      agentFor: () => Promise.resolve(agentId),
      agentOf: (id) => Promise.resolve(AGENTS.get(id) ?? null),
      folderOf: (id) => Promise.resolve(`/data/cr-assist/${id}`),
      logger: pino({ level: 'silent' }),
      newId: () => {
        n += 1;
        return `conv-${String(n)}`;
      },
    });
  });

  afterEach(() => {
    resetSettings();
  });

  it('a second open returns the same conversation and opens no second session', async () => {
    const first = await service.open(crStart(CR), ADA);
    const second = await service.open(crStart(CR), ADA);
    expect(second.id).toBe(first.id);
    expect(second).toMatchObject({ sessionKey: 'assist:conv-1', state: 'open', live: true });
    expect(host.opened).toHaveLength(1);
    expect(store.rows.size).toBe(1);
  });

  it('its ref names the start, the CR and its number, which names the window', async () => {
    const view = await service.open(crStart(CR), ADA);
    // Intended change (4.4): the ref carries the start and the window's title as well.
    expect(view.ref).toEqual({
      kind: 'cr',
      subjectId: CR,
      name: `CR-${String(SUBJECT.number)} ${SUBJECT.title}`,
      title: `Ask about CR-${String(SUBJECT.number)}`,
      changeRequestId: CR,
      changeRequestNumber: SUBJECT.number,
    });
  });

  it('two opens at once write one row and open one session', async () => {
    const looked = vi.spyOn(store, 'findOpen');
    const [a, b] = await Promise.all([
      service.open(crStart(CR), ADA),
      service.open(crStart(CR), ADA),
    ]);
    // Both looked before either wrote: the write is what kept them to one.
    expect(
      await Promise.all(looked.mock.results.map((result) => result.value as Promise<unknown>)),
    ).toEqual([null, null]);
    expect(b.id).toBe(a.id);
    expect(store.rows.size).toBe(1);
    expect(host.opened.map((open) => open.key)).toEqual([a.sessionKey]);
  });

  it('a parked one comes back as it is: not live, its session the base’s to re-open', async () => {
    const first = await service.open(crStart(CR), ADA);
    await host.close(first.sessionKey);
    const again = await service.open(crStart(CR), ADA);
    expect(again).toMatchObject({ id: first.id, live: false });
    expect(host.opened).toHaveLength(1);
  });

  it('another person gets their own', async () => {
    const ada = await service.open(crStart(CR), ADA);
    const bob = await service.open(crStart(CR), BOB);
    expect(bob.id).not.toBe(ada.id);
    expect(bob.openedBy).toBe(BOB);
    expect((await service.open(crStart(CR), ADA)).id).toBe(ada.id);
    expect((await service.open(crStart(CR), BOB)).id).toBe(bob.id);
  });

  it('after End, a new one', async () => {
    const first = await service.open(crStart(CR), ADA);
    await store.close(first.id, new Date());
    const next = await service.open(crStart(CR), ADA);
    expect(next.id).not.toBe(first.id);
    expect(next.state).toBe('open');
    expect(host.opened.map((open) => open.key)).toEqual([first.sessionKey, next.sessionKey]);
    expect((await store.get(first.id))?.state).toBe('closed');
  });

  it('one on another CR is not this CR’s', async () => {
    const first = await service.open(crStart(CR), ADA);
    const other = await service.open(crStart('00000000-0000-4000-8000-0000000000a2'), ADA);
    expect(other.id).not.toBe(first.id);
  });

  it('one opened while the CR was another customer’s is not reused', async () => {
    const first = await service.open(crStart(CR), ADA);
    customer = OTHER_CUSTOMER;
    const moved = await service.open(crStart(CR), ADA);
    expect(moved.id).not.toBe(first.id);
    expect(moved.customerId).toBe(OTHER_CUSTOMER);
  });

  it('the open rule comes first: a person refused gets no conversation, theirs open or not', async () => {
    await service.open(crStart(CR), ADA);
    allowed = { ok: false, code: 'FORBIDDEN', says: 'You may not.' };
    await expect(service.open(crStart(CR), ADA)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('the open one comes back with no agent assigned now; a new one is NO_AGENT', async () => {
    const first = await service.open(crStart(CR), ADA);
    agentId = null;
    expect((await service.open(crStart(CR), ADA)).id).toBe(first.id);
    await expect(service.open(crStart(CR), BOB)).rejects.toMatchObject({ code: 'NO_AGENT' });
  });
});
