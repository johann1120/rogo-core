// Baseline (_plans/cr-assist-tool-limits.md, 0.3): the CR assistant session's read confinement,
// today, from `CrAssistService`'s open through `ClaudeSdkInteractiveSession` to the options it hands
// the SDK's `query()` (a stand-in SDK: no live Claude, no credentials).
//
// - No checkout mounted: no built-in tool at all (`tools: []`, `allowedTools: []`), no
//   `additionalDirectories`, no `confineReads`, so the SDK gets no `settings`.
// - A checkout mounted (`withWorkspace`): Read, Grep and Glob in both lists, the checkout as the one
//   `additionalDirectories` entry, `confineReads`, so the SDK gets
//   `settings.permissions.blockReadsOutsideWorkingDirectories`.
//
// Phase 1.2 changed both (the tests marked 1.2): confined Read/Grep always granted on a harness
// that confines reads, and the session's own tool-results folder added to `additionalDirectories`
// once the session id is known (fresh, resumed, forked — and never another session's).

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agentProfileFields } from '../../../prisma/seed-agents.js';
import type { AskService } from '../../../src/agent-execution/core/assist/AskService.js';
import { FakeConversationStore } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationStore.js';
import { FakeConversationWorkspaces } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationWorkspaces.js';
import type { AgentSessionParams } from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import type { IConversationAccess } from '../../../src/agent-execution/core/ports/ConversationAccess.port.js';
import {
  NO_WORKSPACE,
  registerConversationWorkspaces,
  resetConversationWorkspaces,
} from '../../../src/agent-execution/core/ports/ConversationWorkspaces.port.js';
import { ClaudeSdkInteractiveSession } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeSdkInteractiveSession.js';
import { claudeConfigDir } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import { claudeToolResultsDir } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/transcript-files.js';
import type { CrAskCode } from '../../../src/change-requests/core/assist-starts/cr.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../../../src/change-requests/core/structured-contract/read-only-tools.js';
import { registerSettings, resetSettings } from '../../../src/platform/core/ports/Settings.port.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { mapAgent } from '../../../src/shared/infrastructure/data/prisma/mappers.js';
import { crAskService, crStart } from '../../_helpers/ask-cr.js';
import { RecordingSessionHost } from '../../_helpers/cr-intake-harness.js';
import { withSessionTestGrants } from '../../_helpers/session-grants.js';

const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const CR = '00000000-0000-4000-8000-0000000000a1';
const REPO = '00000000-0000-4000-8000-0000000000e1';
const CLAUDE_AGENT = '00000000-0000-4000-8000-000000000101';
const ADA = 'auth0|ada';
const KEY = 'assist:conv-1';
const CWD = '/data/cr-assist/conv-1';
const DIR = '/data/worktrees/conversations/conv-1/sample-repo';
const LINE = `Read-only checkouts …\nsample-repo: ${DIR} @ rogo/cr-7 0123456`;
const CAPS = { spawnDepth: 1, concurrent: 3 };

// A session's tool-results folder, as the adapter computes it (1.2).
function resultsOf(id: string): string {
  return claudeToolResultsDir(claudeConfigDir(), CWD, id) ?? '';
}

function claudeAgent(): Agent {
  const created = new Date('2026-01-01T00:00:00.000Z');
  return mapAgent({
    id: CLAUDE_AGENT,
    description: 'auto-session-claude-sonnet-5-5-medium',
    type: 'model',
    family: 'anthropic',
    ...agentProfileFields('auto-session-claude-sonnet-5-5-medium'),
    modelEntryId: null,
    modelEntry: null,
    configuration: { parameters: {} },
    isActive: true,
    createdAt: created,
    updatedAt: created,
  });
}

const noop = (): void => {
  // silent
};
const silent = { warn: noop, info: noop, error: noop, debug: noop } as unknown as pino.Logger;

function never<T>(): Promise<T> {
  return new Promise<T>(() => {
    // the stand-in model never answers
  });
}

// The options the adapter hands `query()` for these params; the session is closed again.
async function sdkOptionsFor(
  params: AgentSessionParams,
  sessionId?: string,
): Promise<Record<string, unknown>> {
  let seen: Record<string, unknown> | undefined;
  const sdk = {
    query: (opts: { options: Record<string, unknown> }) => {
      seen = opts.options;
      return {
        [Symbol.asyncIterator]: () => ({
          next: () => never<IteratorResult<Record<string, unknown>>>(),
        }),
        interrupt: () => Promise.resolve(),
        streamInput: () => Promise.resolve(),
      };
    },
  };
  const session = new ClaudeSdkInteractiveSession('ias_cr_assist', params, silent, {
    ...(sessionId !== undefined && { sessionId }),
    baselineCostUsd: 0,
  });
  session.start(sdk as unknown as Parameters<typeof session.start>[0], CAPS);
  await session.close();
  if (seen === undefined) throw new Error('query() was never called');
  return seen;
}

withSessionTestGrants();

describe('AskService, the cr start — the session’s read confinement today (baseline 0.3)', () => {
  let host: RecordingSessionHost;
  let workspaces: FakeConversationWorkspaces;
  let service: AskService;
  let prevKey: string | undefined;

  beforeEach(async () => {
    prevKey = process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    process.env['CLAUDE_CODE_OAUTH_TOKEN'] = 'test-token';
    const confined = new FakeSettings();
    await confined.override('ask.access', 'confined');
    registerSettings(confined);
    host = new RecordingSessionHost();
    workspaces = new FakeConversationWorkspaces();
    registerConversationWorkspaces(workspaces);
    const code: CrAskCode = {
      repositoryId: REPO,
      featureBranchName: 'rogo/cr-7',
      targetBranch: 'develop',
    };
    const store = new FakeConversationStore();
    service = crAskService({
      store: () => store,
      host: () => host,
      access: () =>
        ({ canOpen: () => Promise.resolve({ ok: true }) }) as unknown as IConversationAccess,
      customerOf: () => Promise.resolve(CUSTOMER),
      subjectOf: () => Promise.resolve({ number: 7, title: 'Assist me' }),
      crOf: () => Promise.resolve(code),
      customerOfRepository: () => Promise.resolve(CUSTOMER),
      agentFor: () => Promise.resolve(CLAUDE_AGENT),
      agentOf: (id) => Promise.resolve(id === CLAUDE_AGENT ? claudeAgent() : null),
      folderOf: (id) => Promise.resolve(`/data/cr-assist/${id}`),
      logger: pino({ level: 'silent' }),
      newId: () => 'conv-1',
    });
  });

  afterEach(() => {
    resetConversationWorkspaces();
    resetSettings();
    if (prevKey === undefined) delete process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    else process.env['CLAUDE_CODE_OAUTH_TOKEN'] = prevKey;
  });

  describe('no checkout mounted', () => {
    beforeEach(() => {
      workspaces.next = NO_WORKSPACE;
    });

    it('the session params: confined Read and Grep, no extra directory (1.2)', async () => {
      await service.open(crStart(CR), ADA);
      const { params } = host.lastOpen(KEY);
      expect(workspaces.mounts).toHaveLength(1);
      expect(params.cwd).toBe(CWD);
      expect(params.tools).toEqual(['Read', 'Grep']);
      expect(params.allowedTools).toEqual(['Read', 'Grep']);
      expect(params.disallowedTools).toEqual(READ_ONLY_DISALLOWED_TOOLS);
      expect(params).not.toHaveProperty('additionalDirectories');
      expect(params.confineReads).toBe(true);
    });

    it('the SDK options: Read and Grep, reads blocked outside cwd; no session id, no extra directory (1.2)', async () => {
      await service.open(crStart(CR), ADA);
      const options = await sdkOptionsFor(host.lastOpen(KEY).params);
      expect(options['cwd']).toBe(CWD);
      expect(options['tools']).toEqual(['Read', 'Grep']);
      expect(options['allowedTools']).toEqual(['Read', 'Grep']);
      expect(options['disallowedTools']).toEqual(READ_ONLY_DISALLOWED_TOOLS);
      expect(options['permissionMode']).toBe('default');
      expect(options['settingSources']).toEqual([]);
      expect(options).not.toHaveProperty('additionalDirectories');
      expect(options['settings']).toEqual({
        permissions: { blockReadsOutsideWorkingDirectories: true },
      });
    });

    describe('the session’s own tool-results folder (1.2)', () => {
      const SESSION = '11111111-1111-4111-8111-111111111111';
      const SOURCE = '22222222-2222-4222-8222-222222222222';
      const OTHER = '33333333-3333-4333-8333-333333333333';

      it('a fresh session: its own folder, nothing else of the config folder', async () => {
        await service.open(crStart(CR), ADA);
        const options = await sdkOptionsFor(host.lastOpen(KEY).params, SESSION);
        expect(options['additionalDirectories']).toEqual([resultsOf(SESSION)]);
        expect(resultsOf(SESSION).endsWith(`/${SESSION}/tool-results`)).toBe(true);
        expect(options['additionalDirectories']).not.toContain(claudeConfigDir());
        expect(options['additionalDirectories']).not.toContain(resultsOf(OTHER));
      });

      it('a resumed session: its own folder', async () => {
        await service.open(crStart(CR), ADA);
        const params = { ...host.lastOpen(KEY).params, resume: SESSION };
        const options = await sdkOptionsFor(params);
        expect(options['additionalDirectories']).toEqual([resultsOf(SESSION)]);
      });

      it('a fork: its new folder and the one of the session it copied, no other', async () => {
        await service.open(crStart(CR), ADA);
        const params = { ...host.lastOpen(KEY).params, resume: SOURCE, forkSession: true };
        const options = await sdkOptionsFor(params, SESSION);
        expect(options['additionalDirectories']).toEqual([resultsOf(SESSION), resultsOf(SOURCE)]);
        expect(options['additionalDirectories']).not.toContain(resultsOf(OTHER));
      });

      it('without confinement no folder is added', async () => {
        await service.open(crStart(CR), ADA);
        const params = { ...host.lastOpen(KEY).params };
        delete params.confineReads;
        const options = await sdkOptionsFor(params, SESSION);
        expect(options).not.toHaveProperty('additionalDirectories');
      });
    });
  });

  describe('a checkout mounted', () => {
    beforeEach(() => {
      workspaces.next = { readDirs: [DIR], promptLine: LINE };
    });

    it('the session params: Read, Grep and Glob, the checkout, confineReads', async () => {
      await service.open(crStart(CR), ADA);
      const { params } = host.lastOpen(KEY);
      expect(params.cwd).toBe(CWD);
      expect(params.tools).toEqual(['Read', 'Grep', 'Glob']);
      expect(params.allowedTools).toEqual(['Read', 'Grep', 'Glob']);
      expect(params.disallowedTools).toEqual(READ_ONLY_DISALLOWED_TOOLS);
      expect(params.additionalDirectories).toEqual([DIR]);
      expect(params.confineReads).toBe(true);
    });

    it('the SDK options: the checkout the one extra directory, reads blocked outside cwd and it', async () => {
      await service.open(crStart(CR), ADA);
      const options = await sdkOptionsFor(host.lastOpen(KEY).params);
      expect(options['cwd']).toBe(CWD);
      expect(options['tools']).toEqual(['Read', 'Grep', 'Glob']);
      expect(options['allowedTools']).toEqual(['Read', 'Grep', 'Glob']);
      expect(options['disallowedTools']).toEqual(READ_ONLY_DISALLOWED_TOOLS);
      expect(options['additionalDirectories']).toEqual([DIR]);
      expect(options['settings']).toEqual({
        permissions: { blockReadsOutsideWorkingDirectories: true },
      });
    });
  });
});
