// One `answer_*` assembly for the editor bridge and the conversations' toolsets
// (_plans/model-step-tools/model-step-tools.md, 10.1, 10.2): the core composer gives the bridge's
// block for the same reads; the `rogo-cr` catalog row composes it through the catalog's own rows
// for the caller (`AnswerReads`) with the api's context; the in-process reads hold each read to
// the person's grants (`NOT_OFFERED` names the tool) and hand back the wire's JSON; step-in and run
// copy mount the answers, the recorded checks and the settings read; and `settings_read` finds a
// setting by words or key with its value in force.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { comparable, extractBlock } from '../../../scripts/skills-verify/compare.js';
import { catalogReadsFor } from '../../../src/agent-execution/core/conversations/catalog-reads.js';
import {
  ANSWERS,
  AnswerError,
  type AnswerReads,
  answerInputJsonSchema,
  answerNamed,
} from '../../../src/change-requests/core/agent-interface/answers/compose.js';
import {
  registerAnswerReads,
  resetAnswerReads,
} from '../../../src/change-requests/core/ports/AnswerReads.port.js';
import {
  RUN_COPY_TOOLSETS,
  STEP_IN_TOOLSETS,
} from '../../../src/change-requests/core/step-in/chat-common.js';
import { ANSWER_TOOLS } from '../../../src/change-requests/features/agent-interface/chat-read-tools.js';
import { env } from '../../../src/env.js';
import { FakeGrants } from '../../../src/organization/core/ports/__fakes__/FakeGrants.js';
import { registerGrants, resetGrants } from '../../../src/organization/core/ports/Grants.port.js';
import {
  type CatalogTool,
  registerToolset,
  resetToolsets,
} from '../../../src/platform/core/agent-toolsets/Toolsets.port.js';
import { describeSetting } from '../../../src/platform/core/domain/settings/descriptor.js';
import { SETTINGS } from '../../../src/platform/core/domain/settings/index.js';
import type { SettingView } from '../../../src/platform/core/ports/Settings.port.js';
import { settingsRead } from '../../../src/platform/core/settings/settings-read.js';
import { answerTools } from '../../../src/platform/features/mcp/editor/answers/compose.js';
import type { EditorProfile } from '../../../src/platform/features/mcp/editor/profiles.js';
import type { PersonViaConversation, SystemActor } from '../../../src/shared/core/domain/actor.js';
import {
  API_SHA,
  CR_ID,
  explainCrAt,
  foundOne,
  READ_AT,
  subscriptionsList,
  systemStatus,
  WEB_URL,
} from '../../_helpers/editor-answer-fixtures.js';

// Fixed reads, every call recorded.
function fakeReads(
  answers: Record<string, unknown>,
  offered: readonly string[] = Object.keys(answers),
): AnswerReads & { calls: string[] } {
  const table = new Map(Object.entries(answers));
  const calls: string[] = [];
  return {
    calls,
    offered: new Set(offered),
    call: (tool) => {
      calls.push(tool);
      if (!offered.includes(tool))
        return Promise.reject(
          Object.assign(new Error(`The api does not offer ${tool} to you`), {
            code: 'NOT_OFFERED',
          }),
        );
      return Promise.resolve(table.get(tool));
    },
  };
}

// A block's lines past its header, its page link and its `read at` line left out.
function body(text: string): string[] {
  return comparable(extractBlock(text)?.slice(1) ?? []).filter((line) => !line.startsWith('open'));
}

const SOURCES = {
  context: () =>
    Promise.resolve({ env: 'prod', readAt: READ_AT, apiSha: API_SHA, webUrl: WEB_URL }),
};

const PROFILE: EditorProfile = {
  env: 'prod',
  apiUrl: 'https://api.test',
  webUrl: WEB_URL,
  auth: { mode: 'none' },
};

const SYSTEM: SystemActor = {
  kind: 'system',
  systemId: 'operations',
  name: 'Operations',
  customerId: null,
};

describe('the answer composers (10.1)', () => {
  afterEach(() => {
    resetAnswerReads();
  });

  it('the core composer and the editor bridge give the same block for the same reads', async () => {
    const answers = { find_cr: foundOne, explain_cr: explainCrAt('gate_parked') };
    const core = await answerNamed('answer_cr_now').run({ number: 5 }, fakeReads(answers), SOURCES);
    const bridge = answerTools({
      profile: PROFILE,
      now: () => new Date(READ_AT),
      apiSha: () => Promise.resolve(API_SHA),
    }).find((tool) => tool.name === 'answer_cr_now');
    expect(await bridge?.run({ number: 5 }, fakeReads(answers))).toBe(core);
    expect(core).toContain('── rogo cr-now · prod · CR-5 ──');
  });

  it('the bridge lists each answer with the catalog’s own input as JSON Schema', () => {
    const listed = answerTools({ profile: PROFILE, apiSha: () => Promise.resolve(API_SHA) });
    expect(listed.map((tool) => tool.name)).toEqual(ANSWERS.map((answer) => answer.name));
    expect(answerInputJsonSchema('answer_cr_now')).toMatchObject({
      type: 'object',
      properties: { number: { type: 'integer', minimum: 1 }, repository: { type: 'string' } },
      required: ['number'],
    });
    expect(answerInputJsonSchema('answer_env')).not.toHaveProperty('$schema');
  });

  it('answer_env with no edit clone says so, and reads only what is offered', async () => {
    const reads = fakeReads(
      { system_status: systemStatus, subscriptions_list: subscriptionsList },
      ['system_status', 'subscriptions_list'],
    );
    const text = await answerNamed('answer_env').run({}, reads, SOURCES);
    expect(text).toContain('clone       not read here (no edit clone)');
    expect(text).toContain('not offered to you (rogo.view)');
    expect(reads.calls).toEqual(['system_status', 'subscriptions_list']);
  });

  it('a read not offered names the tool and the api’s commit', async () => {
    await expect(
      answerNamed('answer_cr_timing').run({ number: 5 }, fakeReads({}, []), SOURCES),
    ).rejects.toThrow(
      new AnswerError('NOT_OFFERED', `The api does not offer find_cr to you (api ${API_SHA})`),
    );
  });

  it('the rogo-cr row composes through the catalog reads for its caller, with the api’s context', async () => {
    const seen: { caller: unknown; names: readonly string[] }[] = [];
    registerAnswerReads((caller, names) => {
      seen.push({ caller, names });
      return Promise.resolve(
        fakeReads({ find_cr: foundOne, explain_cr: explainCrAt('gate_parked') }),
      );
    });
    const row = await ANSWER_TOOLS.answer_cr_now.run(SYSTEM, { number: 5 });
    const core = await answerNamed('answer_cr_now').run(
      { number: 5 },
      fakeReads({ find_cr: foundOne, explain_cr: explainCrAt('gate_parked') }),
      SOURCES,
    );
    // The same block but its header's environment, its page link and its `read at` line, which
    // are this api's.
    expect(body(row)).toEqual(body(core));
    expect(row).toContain(`open        ${env.WEB_ORIGIN}/change-requests/${CR_ID}`);
    expect(seen[0]?.caller).toBe(SYSTEM);
    expect(seen[0]?.names).toEqual(expect.arrayContaining(['find_cr', 'explain_cr', 'cr_logs']));
    await expect(ANSWER_TOOLS.answer_cr_now.run(SYSTEM, { number: 0 })).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
    });
  });

  it('step-in and run copy mount the answers, the recorded checks and the settings read', () => {
    for (const refs of [STEP_IN_TOOLSETS, RUN_COPY_TOOLSETS]) {
      const names = refs.map((ref) => `${ref.toolset}/${ref.tool}`);
      expect(names).toEqual(
        expect.arrayContaining([
          'rogo-cr/answer_cr_now',
          'rogo-cr/answer_cr_errors',
          'rogo-cr/cr_checks',
          'rogo-ops/system_status',
          'rogo-ops/settings_read',
        ]),
      );
    }
    expect(RUN_COPY_TOOLSETS.map((ref) => ref.tool)).not.toContain('redo_preview');
  });
});

// A catalog row with a fixed answer.
function row(name: string, answer: () => unknown): CatalogTool {
  return {
    name,
    description: name,
    inputShape: {},
    effect: 'read',
    card: false,
    callers: 'any',
    run: () => Promise.resolve(answer()),
  };
}

const A = '00000000-0000-4000-8000-0000000000a1';

describe('the in-process catalog reads (10.1)', () => {
  beforeEach(() => {
    registerGrants(new FakeGrants().grant('viewer-a', 'viewer', A));
    registerToolset({
      id: 'rogo-ops',
      tools: [
        row('system_status', () => ({ status: 'ready', at: new Date('2026-11-14T10:00:00.000Z') })),
        row('deployed', () => ({ deploySha: 'abc1234' })),
      ],
      errorOf: () => ({ code: 'INTERNAL_ERROR', status: 500, message: 'x' }),
    });
  });
  afterEach(() => {
    resetToolsets();
    resetGrants();
  });

  it('a person is offered what their grants allow; another read is refused NOT_OFFERED', async () => {
    const person: PersonViaConversation = {
      kind: 'person_via_model',
      way: 'conversation',
      sub: 'viewer-a',
      conversationId: 'conv-1',
      model: null,
      customerId: A,
    };
    const reads = await catalogReadsFor(person, ['system_status', 'deployed', 'nope']);
    expect([...reads.offered]).toEqual(['system_status']);
    expect(await reads.call('system_status', {})).toEqual({
      status: 'ready',
      at: '2026-11-14T10:00:00.000Z',
    });
    await expect(reads.call('deployed', {})).rejects.toMatchObject({
      code: 'NOT_OFFERED',
      message: 'The api does not offer deployed to you',
    });
  });

  it('a System reads every named row under its own rules', async () => {
    const reads = await catalogReadsFor(SYSTEM, ['system_status', 'deployed']);
    expect([...reads.offered].toSorted((a, b) => a.localeCompare(b))).toEqual([
      'deployed',
      'system_status',
    ]);
    expect(await reads.call('deployed', {})).toEqual({ deploySha: 'abc1234' });
  });
});

describe('settings_read (10.2)', () => {
  const rounds = SETTINGS.find((setting) => setting.key.includes('maxCycles'));
  const views = (overrides: Map<string, unknown>): SettingView[] =>
    SETTINGS.map((setting) => ({
      setting,
      local: null,
      effective: overrides.get(setting.key) ?? setting.default,
      source: overrides.has(setting.key)
        ? { from: 'override', scope: { level: 'repository', id: 'repo-1' } }
        : { from: 'default' },
    }));

  it('finds a setting by its words, with its value in force at the scope and where it is set', async () => {
    if (rounds === undefined) throw new Error('no maxCycles setting');
    const answer = await settingsRead(
      {
        settings: { describe: () => Promise.resolve(views(new Map([[rounds.key, 7]]))) },
      },
      { key: rounds.key, repositoryId: 'repo-1' },
    );
    expect(answer.scope).toBe('repository repo-1');
    expect(answer.settings).toEqual([
      expect.objectContaining({
        key: rounds.key,
        default: describeSetting(rounds).default,
        effective: 7,
        source: 'an override at repository repo-1',
        where: expect.stringContaining('/settings'),
      }),
    ]);
    const byWords = await settingsRead(
      { settings: { describe: () => Promise.resolve(views(new Map())) } },
      { query: rounds.key.split('.').at(-1) ?? '' },
    );
    expect(byWords.settings.map((setting) => setting.key)).toContain(rounds.key);
  });

  it('gives a change request’s frozen value for a setting frozen at its start', async () => {
    const frozenSetting = SETTINGS.find(
      (setting) => setting.effect === 'change_request' && setting.kind === 'integer',
    );
    if (frozenSetting === undefined) throw new Error('no frozen integer setting');
    const answer = await settingsRead(
      {
        settings: { describe: () => Promise.resolve(views(new Map())) },
        frozen: { read: () => Promise.resolve({ [frozenSetting.key]: frozenSetting.min ?? 1 }) },
      },
      { key: frozenSetting.key, changeRequestId: CR_ID },
    );
    expect(answer.settings[0]?.frozen).toBe(frozenSetting.min ?? 1);
  });

  it('says when nothing matches', async () => {
    const none = await settingsRead(
      { settings: { describe: () => Promise.resolve([]) } },
      { query: 'zzzz qqqq' },
    );
    expect(none.settings).toEqual([]);
    expect(none.says).toContain('No setting matches');
  });
});
