// Which credential each Claude surface runs on, and where ANTHROPIC_API_KEY is used
// (_plans/claude-api-key-per-use.md): a headless run (`ClaudeAgentSdkRunner`), a text completion
// (`ClaudeTextCompletion`) and a hosted session (`ClaudeSdkInteractiveSessionRunner`), against
// `harnesses.claudeCode.useApiKey` and `ANTHROPIC_API_KEY`, on the stubbed SDK. Phase 0 recorded the
// surfaces before the per-use switch (the rows it changed on purpose say so where they stand, 0.2):
// a headless run and a completion with the switch on are on the key only for a listed use, and a
// hosted session for a listed use moved onto it. Phases 2 and 3: a hosted session turns the switch
// off when the API refuses it for credit or refuses the key, as a headless run does; each caller
// declares its use — a target's chat by its target, a step-in or run copy as the change request's
// work.

import type { Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentSessionParams } from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import {
  HeadlessRunError,
  type RunParams,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { ClaudeAgentSdkRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeAgentSdkRunner.js';
import { ClaudeSdkInteractiveSessionRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeSdkInteractiveSession.js';
import { ClaudeTextCompletion } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeTextCompletion.js';
import {
  claudeCredential,
  claudeCredentialSwitch,
  configureClaudeCredential,
  loadSdk,
  resetClaudeCredential,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import { readOnlyChatParams } from '../../../src/change-requests/core/step-in/chat-common.js';
import {
  CLAUDE_CODE_USE_API_KEY,
  type ClaudeApiKeyUse,
} from '../../../src/platform/core/domain/settings/harnesses.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { apiKeyUseOfTarget } from '../../../src/work-tracking/core/target-chat/TargetChatService.js';
import {
  CLAUDE_STREAMS,
  type RecordedSdkStream,
  stubSdk,
} from '../../_helpers/claude-sdk-streams.js';

// The SDK every surface loads is a recorded stream here, never the real CLI.
vi.mock(
  '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js',
  async (original) => ({
    ...(await original<
      typeof import('../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js')
    >()),
    loadSdk: vi.fn(),
  }),
);

const SUCCESS = CLAUDE_STREAMS['success'] ?? [];

const RUN: RunParams = {
  prompt: 'Review the change.',
  cwd: '/data/worktrees/cr-1',
  model: 'claude-sonnet-5-5',
  maxTurns: 100,
  permissionMode: 'bypassPermissions',
  authMode: 'subscription',
  settingSources: [],
  tools: ['Read'],
  correlationId: 'corr-1',
};

const SESSION: AgentSessionParams = {
  cwd: '/data/worktrees/cr-1',
  initialPrompt: 'Hello.',
  model: 'claude-sonnet-5-5',
  permissionMode: 'default',
  authMode: 'subscription',
};

const CREDIT_LOW: RecordedSdkStream = [
  { type: 'system', subtype: 'init', session_id: 'sdk-1', model: 'claude-sonnet-5-5' },
  {
    type: 'assistant',
    session_id: 'sdk-1',
    error: 'billing_error',
    message: {
      content: [
        { type: 'text', text: 'Your credit balance is too low to access the Anthropic API.' },
      ],
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  },
  {
    type: 'result',
    session_id: 'sdk-1',
    subtype: 'success',
    is_error: true,
    num_turns: 1,
    duration_ms: 100,
    total_cost_usd: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
  },
];

const WORK_ITEM_SESSION: AgentSessionParams = {
  cwd: '/data/worktrees/cr-1',
  initialPrompt: 'Hello.',
  model: 'claude-sonnet-5-5',
  permissionMode: 'default',
  authMode: 'subscription',
  apiKeyUse: 'work_items',
};

const SESSION_CREDIT_LOW: RecordedSdkStream = [
  { type: 'system', subtype: 'init', session_id: 'sdk-1', model: 'claude-sonnet-5-5' },
  {
    type: 'assistant',
    session_id: 'sdk-1',
    error: 'billing_error',
    message: {
      content: [
        { type: 'text', text: 'Your credit balance is too low to access the Anthropic API.' },
      ],
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  },
];

function logger(): Logger & { info: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn> } {
  return {
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn(),
  } as unknown as Logger & { info: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn> };
}

type Env = Record<string, string | undefined>;

// The env each surface hands its subprocess.
async function headlessEnv(params: RunParams = RUN): Promise<Env> {
  let seen: Record<string, unknown> = {};
  const runner = new ClaudeAgentSdkRunner(logger(), () =>
    Promise.resolve(
      stubSdk(SUCCESS, (options) => {
        seen = options;
      }),
    ),
  );
  await runner.run(params);
  return seen['env'] as Env;
}

async function completionEnv(use?: ClaudeApiKeyUse): Promise<Env> {
  let seen: Record<string, unknown> = {};
  vi.mocked(loadSdk).mockResolvedValue(
    stubSdk(SUCCESS, (options) => {
      seen = options;
    }),
  );
  await new ClaudeTextCompletion().complete('Judge this.', {
    model: 'claude-haiku-5-5',
    authMode: 'subscription',
    ...(use !== undefined && { apiKeyUse: use }),
  });
  return seen['env'] as Env;
}

async function sessionEnv(params: AgentSessionParams = SESSION): Promise<Env> {
  let seen: Record<string, unknown> = {};
  vi.mocked(loadSdk).mockResolvedValue(
    stubSdk(SUCCESS, (options) => {
      seen = options;
    }),
  );
  const session = await new ClaudeSdkInteractiveSessionRunner(logger()).open(params);
  await session.close();
  return seen['env'] as Env;
}

function onKey(env: Env): boolean {
  return (
    env['ANTHROPIC_API_KEY'] === 'sk-ant-credits' && env['CLAUDE_CODE_OAUTH_TOKEN'] === undefined
  );
}

function onToken(env: Env): boolean {
  return env['CLAUDE_CODE_OAUTH_TOKEN'] === 'oat-token' && env['ANTHROPIC_API_KEY'] === undefined;
}

// Opens a session on `stream`, lets it drain, and hands back the env it ran with.
async function openOn(
  stream: RecordedSdkStream,
  params: AgentSessionParams = WORK_ITEM_SESSION,
  log: Logger = logger(),
): Promise<Record<string, string | undefined>> {
  let seen: Record<string, unknown> = {};
  vi.mocked(loadSdk).mockResolvedValue(
    stubSdk(stream, (options) => {
      seen = options;
    }),
  );
  const session = await new ClaudeSdkInteractiveSessionRunner(log).open(params);
  // Drain the stream: the session ends on its own once the stub's messages are read.
  const events = session.events()[Symbol.asyncIterator]();
  while (!(await events.next()).done) {
    // nothing — the fold is what is under test
  }
  return seen['env'] as Record<string, string | undefined>;
}

let settings: FakeSettings;

async function switchTo(on: boolean): Promise<void> {
  await settings.override(CLAUDE_CODE_USE_API_KEY, on);
}

beforeEach(() => {
  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'oat-token');
  vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-credits');
  settings = new FakeSettings();
  configureClaudeCredential(claudeCredentialSwitch(settings));
});
afterEach(() => {
  resetClaudeCredential();
  vi.unstubAllEnvs();
});

describe('the Claude credential, per surface', () => {
  it('switch off, key set: every surface on the token', async () => {
    await switchTo(false);
    expect(onToken(await headlessEnv())).toBe(true);
    expect(onToken(await completionEnv())).toBe(true);
    expect(onToken(await sessionEnv())).toBe(true);
  });

  it('switch on, key set: a headless run and a completion on the key; a hosted session on the token', async () => {
    await switchTo(true);
    // CHANGED ON PURPOSE (0.2): on the key only for a listed use (`work_items` is, by default);
    // before the per-use switch, these two were on the key with no use at all.
    expect(onKey(await headlessEnv({ ...RUN, apiKeyUse: 'work_items' }))).toBe(true);
    expect(onKey(await completionEnv('work_items'))).toBe(true);
    expect(onToken(await headlessEnv())).toBe(true);
    expect(onToken(await completionEnv())).toBe(true);
    // CHANGED ON PURPOSE (0.2): a hosted session for a listed use moved onto the key; one for a
    // use not listed, or none, stays on the token as every hosted session did before.
    expect(onKey(await sessionEnv({ ...SESSION, apiKeyUse: 'work_items' }))).toBe(true);
    expect(onToken(await sessionEnv({ ...SESSION, apiKeyUse: 'cr_work' }))).toBe(true);
    expect(onToken(await sessionEnv())).toBe(true);
  });

  it('switch on, key unset: every surface on the token', async () => {
    await switchTo(true);
    // eslint-disable-next-line unicorn/no-useless-undefined
    vi.stubEnv('ANTHROPIC_API_KEY', undefined);
    const run = { ...RUN, apiKeyUse: 'work_items' } as const;
    expect((await headlessEnv(run))['CLAUDE_CODE_OAUTH_TOKEN']).toBe('oat-token');
    expect((await completionEnv('work_items'))['CLAUDE_CODE_OAUTH_TOKEN']).toBe('oat-token');
    const session = { ...SESSION, apiKeyUse: 'work_items' } as const;
    expect((await sessionEnv(session))['CLAUDE_CODE_OAUTH_TOKEN']).toBe('oat-token');
  });

  it('a headless run on the key refused for credit turns the switch off as system', async () => {
    await switchTo(true);
    const runner = new ClaudeAgentSdkRunner(logger(), () => Promise.resolve(stubSdk(CREDIT_LOW)));
    const thrown = await runner
      .run({ ...RUN, apiKeyUse: 'work_items' })
      .catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(HeadlessRunError);
    expect((thrown as HeadlessRunError).errorClass).toBe('unknown');
    expect(await settings.get(CLAUDE_CODE_USE_API_KEY)).toBe(false);
    expect((await settings.history(CLAUDE_CODE_USE_API_KEY.key, 1))[0]?.changedBy).toBe('system');
  });

  it('a headless run on the key reports no plan usage', async () => {
    await switchTo(true);
    const runner = new ClaudeAgentSdkRunner(logger(), () => Promise.resolve(stubSdk(SUCCESS)));
    expect((await runner.run({ ...RUN, apiKeyUse: 'work_items' })).planUsage).toBeUndefined();
  });
});

describe('a hosted Claude session and the API key', () => {
  beforeEach(async () => {
    await settings.override(CLAUDE_CODE_USE_API_KEY, true);
  });

  it('runs a work-item session on the key, a change request’s on the token, and logs which', async () => {
    const log = logger();
    const keyed = await openOn(CLAUDE_STREAMS['success'] ?? [], WORK_ITEM_SESSION, log);
    expect(keyed['ANTHROPIC_API_KEY']).toBe('sk-ant-credits');
    expect(keyed['CLAUDE_CODE_OAUTH_TOKEN']).toBeUndefined();
    expect(log.info).toHaveBeenCalledWith(
      expect.objectContaining({ surface: 'session', use: 'work_items', credential: 'api_key' }),
      'claude.credential',
    );

    const crWork = await openOn(CLAUDE_STREAMS['success'] ?? [], {
      ...WORK_ITEM_SESSION,
      apiKeyUse: 'cr_work',
    });
    expect(crWork['CLAUDE_CODE_OAUTH_TOKEN']).toBe('oat-token');
    expect(crWork['ANTHROPIC_API_KEY']).toBeUndefined();
  });

  it('a credit balance too low turns the switch off as system', async () => {
    const log = logger();
    await openOn(SESSION_CREDIT_LOW, WORK_ITEM_SESSION, log);
    await vi.waitFor(async () => {
      expect(await settings.get(CLAUDE_CODE_USE_API_KEY)).toBe(false);
    });
    expect((await settings.history(CLAUDE_CODE_USE_API_KEY.key, 1))[0]?.changedBy).toBe('system');
    expect(await claudeCredential('work_items')).toBe('subscription');
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'credit_balance_low' }),
      'claude.api_key.turned_off',
    );
  });

  it('a refused key turns the switch off too', async () => {
    await openOn(CLAUDE_STREAMS['auth'] ?? []);
    await vi.waitFor(async () => {
      expect(await settings.get(CLAUDE_CODE_USE_API_KEY)).toBe(false);
    });
  });

  it('on the subscription, the same refusal leaves the switch alone', async () => {
    await openOn(SESSION_CREDIT_LOW, { ...WORK_ITEM_SESSION, apiKeyUse: 'cr_work' });
    expect(await settings.get(CLAUDE_CODE_USE_API_KEY)).toBe(true);
  });
});

describe('each caller declares its use', () => {
  beforeEach(async () => {
    await settings.override(CLAUDE_CODE_USE_API_KEY, true);
  });

  it('a target’s chat: a work item’s is work_items, a merge conflict’s cr_work, the plain form none', () => {
    expect(apiKeyUseOfTarget('work_item')).toBe('work_items');
    expect(apiKeyUseOfTarget('merge_conflict')).toBe('cr_work');
    expect(apiKeyUseOfTarget('form')).toBeUndefined();
  });

  it('a step-in or run copy chat is the change request’s work', () => {
    const params = readOnlyChatParams(
      {
        providerSessionId: 'sdk-1',
        harness: 'claude_code',
        model: 'claude-sonnet-5-5',
        cwd: '/data/worktrees/cr-1',
        agentId: 'agent-1',
      },
      { authMode: 'subscription', effort: null },
      'step:conv-1',
      'Why?',
      10,
    );
    expect(params.apiKeyUse).toBe('cr_work');
  });
});
