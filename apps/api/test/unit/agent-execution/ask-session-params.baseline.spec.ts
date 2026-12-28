/* eslint-disable security/detect-non-literal-fs-filename -- Golden fixture URLs are fixed literals relative to this spec, never external paths. */
// Phase B.1 of stuck-gates-and-ask-code-access: the pre-switch Ask sessions, captured BEFORE
// Phase 0. The golden prompt text intentionally does not call production prompt builders. Keep
// the fixture as the confined baseline; list intentional prompt/code changes in the plan.
// Written without running checks, per the operator's end-of-plan-only verification rule.

import { readFileSync } from 'node:fs';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agentProfileFields } from '../../../prisma/seed-agents.js';
import { AskService } from '../../../src/agent-execution/core/assist/AskService.js';
import { plainAskStart } from '../../../src/agent-execution/core/assist/plain.js';
import { type AskStart, AskStarts } from '../../../src/agent-execution/core/assist/starts.js';
import { FakeConversationStore } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationStore.js';
import { FakeConversationWorkspaces } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationWorkspaces.js';
import type { IConversationAccess } from '../../../src/agent-execution/core/ports/ConversationAccess.port.js';
import { resetConversationToolsets } from '../../../src/agent-execution/core/ports/ConversationToolsets.port.js';
import {
  registerConversationWorkspaces,
  resetConversationWorkspaces,
} from '../../../src/agent-execution/core/ports/ConversationWorkspaces.port.js';
import { crAskStart } from '../../../src/change-requests/core/assist-starts/cr.js';
import { intakeAskStart } from '../../../src/change-requests/core/assist-starts/intake.js';
import {
  getSettings,
  registerSettings,
  resetSettings,
} from '../../../src/platform/core/ports/Settings.port.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { mapAgent } from '../../../src/shared/infrastructure/data/prisma/mappers.js';
import { workItemAskStart } from '../../../src/work-tracking/core/assist-starts/work-item.js';
import { RecordingSessionHost } from '../../_helpers/cr-intake-harness.js';
import { withSessionTestGrants } from '../../_helpers/session-grants.js';

const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const AGENT = '00000000-0000-4000-8000-000000000101';
const REPO = '00000000-0000-4000-8000-0000000000f1';
const DIR = '/data/code/customer-repo';
const BASELINE: ReadonlyMap<string, unknown> = new Map(
  Object.entries(
    JSON.parse(
      readFileSync(
        new URL('../../fixtures/ask-session-params.baseline.json', import.meta.url),
        'utf8',
      ),
    ) as Record<string, unknown>,
  ),
);
const INTENDED_PROMPTS: ReadonlyMap<string, string> = new Map(
  Object.entries(
    JSON.parse(
      readFileSync(
        new URL('../../fixtures/ask-session-params.intended-prompts.json', import.meta.url),
        'utf8',
      ),
    ) as Record<string, string>,
  ),
);
const STARTS: AskStart[] = [
  { kind: 'ask' },
  { kind: 'cr', subjectId: 'cr-18' },
  { kind: 'intake', subjectId: 'intake-1' },
  { kind: 'work_item', subjectId: 'work-22' },
];

const customerOfRepository = () => Promise.resolve(CUSTOMER);

function kinds(): AskStarts {
  return new AskStarts([
    plainAskStart({ customersOf: () => Promise.resolve([{ id: CUSTOMER, name: 'Customer' }]) }),
    crAskStart({
      customerOf: () => Promise.resolve(CUSTOMER),
      subjectOf: () => Promise.resolve({ number: 18, title: 'Fix the gate' }),
      crOf: () =>
        Promise.resolve({
          repositoryId: REPO,
          featureBranchName: 'rogo/cr-18',
          targetBranch: 'main',
        }),
      customerOfRepository,
    }),
    intakeAskStart({
      intakeOf: () =>
        Promise.resolve({
          customerId: CUSTOMER,
          workItemId: 'work-22',
          workItemRef: 'RQ-22',
          number: 1,
          status: 'submitted',
          verdict: 'needs_epic',
          repositoryIds: [REPO],
        }),
      customerOfRepository,
    }),
    workItemAskStart({
      workItemOf: () =>
        Promise.resolve({
          customerId: CUSTOMER,
          displayNumber: 'RQ-22',
          title: 'Export invoices',
          noun: 'Request',
          status: 'todo',
          repositoryIds: [REPO],
        }),
      customerOfRepository,
    }),
  ]);
}

beforeEach(async () => {
  const confined = new FakeSettings();
  await confined.override('ask.access', 'confined');
  registerSettings(confined);
  resetConversationToolsets();
  resetConversationWorkspaces();
});
afterEach(() => {
  resetConversationWorkspaces();
  resetConversationToolsets();
  resetSettings();
});

withSessionTestGrants();

describe('Ask session params before the access switch (confined baseline)', () => {
  for (const start of STARTS) {
    for (const mounted of [false, true]) {
      for (const mode of ['confined', 'full'] as const) {
        const name = `${start.kind}/${mounted ? 'mounted' : 'empty'}`;
        const intendedPrompt = INTENDED_PROMPTS.get(name);
        it(`${name}/${mode}`, async () => {
          await getSettings().set('ask.access', { level: 'global', id: null }, mode, 'spec');
          const host = new RecordingSessionHost();
          const store = new FakeConversationStore();
          const workspaces = new FakeConversationWorkspaces();
          if (mounted) {
            workspaces.next = {
              readDirs: [DIR],
              promptLine: `Read-only code: ${DIR} @ main 0123456`,
            };
          }
          registerConversationWorkspaces(workspaces);
          const at = new Date('2026-01-01T00:00:00.000Z');
          const agent = mapAgent({
            id: AGENT,
            description: 'auto-session-claude-sonnet-5-5-medium',
            type: 'model',
            family: 'anthropic',
            ...agentProfileFields('auto-session-claude-sonnet-5-5-medium'),
            modelEntryId: null,
            modelEntry: null,
            configuration: { parameters: {} },
            isActive: true,
            createdAt: at,
            updatedAt: at,
          });
          const service = new AskService({
            store: () => store,
            host: () => host,
            access: () =>
              ({ canOpen: () => Promise.resolve({ ok: true }) }) as unknown as IConversationAccess,
            starts: kinds(),
            fullAccessDirectories: ['/src', '/data'],
            agentFor: () => Promise.resolve(AGENT),
            agentOf: () => Promise.resolve(agent),
            folderOf: (id) => Promise.resolve(`/data/assist/${id}`),
            logger: pino({ level: 'silent' }),
            newId: () => 'conv-baseline',
          });
          const view = await service.open(start, 'auth0|ada');
          const { params } = host.lastOpen(view.sessionKey);
          expect(params.systemPromptAppend).toContain('at most five short lines or bullets');
          expect(params.systemPromptAppend).toContain('underlying cause, not a status report');
          if (mode === 'full') {
            expect(params).toMatchObject({
              cwd: '/data/assist/conv-baseline',
              askAccess: 'full',
              permissionMode: 'bypassPermissions',
              confineReads: false,
              additionalDirectories: mounted ? ['/src', '/data', DIR] : ['/src', '/data'],
            });
            expect(params.tools).toBeUndefined();
            expect(params.disallowedTools).toBeUndefined();
            expect(params.systemPromptAppend).toContain('acts run immediately and are audited');
            expect(params.systemPromptAppend).toContain('Actions reserved to a person');
            expect(workspaces.mounts[0]?.conversation.askAccess).toBe('full');
            return;
          }
          expect({
            cwd: params.cwd,
            tools: params.tools ?? null,
            allowedTools: params.allowedTools ?? null,
            disallowedTools: params.disallowedTools ?? null,
            confineReads: params.confineReads ?? null,
            additionalDirectories: params.additionalDirectories ?? null,
            permissionMode: params.permissionMode,
            systemPromptAppend: params.systemPromptAppend ?? null,
          }).toEqual({
            ...(BASELINE.get(name) as Record<string, unknown>),
            ...(intendedPrompt !== undefined && { systemPromptAppend: intendedPrompt }),
          });
          expect(workspaces.mounts).toHaveLength(1);
          expect(workspaces.mounts[0]?.readsDirectories).toBe(true);
        });
      }
    }
  }
});

describe('an Ask on Codex, whose harness reads no extra directories', () => {
  it.each([
    ['full', true],
    ['confined', false],
  ] as const)('%s access: code mounted %s', async (mode, mounted) => {
    await getSettings().set('ask.access', { level: 'global', id: null }, mode, 'spec');
    const host = new RecordingSessionHost();
    const store = new FakeConversationStore();
    const workspaces = new FakeConversationWorkspaces();
    workspaces.next = { readDirs: [DIR], promptLine: `Read-only code: ${DIR} @ main 0123456` };
    registerConversationWorkspaces(workspaces);
    const at = new Date('2026-01-01T00:00:00.000Z');
    const agent = mapAgent({
      id: AGENT,
      description: 'headless-codex-gpt-6-3-astra',
      type: 'model',
      family: 'openai',
      ...agentProfileFields('headless-codex-gpt-6-3-astra'),
      modelEntryId: null,
      modelEntry: null,
      configuration: { parameters: {} },
      isActive: true,
      createdAt: at,
      updatedAt: at,
    });
    const service = new AskService({
      store: () => store,
      host: () => host,
      access: () =>
        ({ canOpen: () => Promise.resolve({ ok: true }) }) as unknown as IConversationAccess,
      starts: kinds(),
      agentFor: () => Promise.resolve(AGENT),
      agentOf: () => Promise.resolve(agent),
      folderOf: (id) => Promise.resolve(`/data/assist/${id}`),
      logger: pino({ level: 'silent' }),
      newId: () => 'conv-codex',
    });
    const view = await service.open({ kind: 'cr', subjectId: 'cr-18' }, 'auth0|ada');
    const { params } = host.lastOpen(view.sessionKey);
    const prompt = params.systemPromptAppend ?? '';
    expect(prompt.includes(DIR)).toBe(mounted);
    expect(prompt.includes('No repository code is mounted')).toBe(!mounted);
    expect(workspaces.mounts).toHaveLength(mounted ? 1 : 0);
  });
});
