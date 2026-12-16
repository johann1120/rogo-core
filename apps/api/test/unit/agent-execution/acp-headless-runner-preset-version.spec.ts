// The preset version a run started under (llm-provider-design D8, plan 3.3):
// a provider cannot pin a preset version, so a run records the one designated
// when it began — on its session and on every request. A run that failed over
// files each request's own route's version. A read that fails records none
// and never fails the run.

import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { ModelRequest } from '../../../src/agent-execution/core/domain/agent.js';
import type { RunParams } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { SessionToolServer } from '../../../src/agent-execution/core/ports/session-tools.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { dshErrorClass } from '../../../src/agent-execution/infrastructure/agents/harnesses/dsh/error-class.js';
import type { ModelEntryRecord } from '../../../src/models/core/domain/providers/provider.js';
import type { ModelRoute } from '../../../src/models/core/domain/providers/route.js';
import type { IProviderRegistry } from '../../../src/models/core/ports/ProviderRegistry.port.js';
import {
  createFakeAcpAgent,
  type FakeScript,
  type FakeSessionState,
} from '../../_helpers/acp/FakeAcpAgent.js';
import { routeThrough } from '../../_helpers/acp/routes.js';

const SUBMIT = 'submit_code_review';
const noop = (): undefined => undefined;

const OWN: ModelEntryRecord = {
  id: 'e-own',
  providerId: 'openrouter',
  servedName: '@preset/rogo-qwen3-8-flash',
  label: 'qwen3-8-flash',
  family: 'qwen',
  contextWindow: null,
  levels: [],
  wire: null,
  preset: { slug: 'rogo-qwen3-8-flash', models: ['qwen/qwen3.8-flash'], parameters: {} },
  settings: {},
  supportedSettings: null,
  disabled: false,
};
const BACKUP: ModelEntryRecord = {
  ...OWN,
  id: 'e-backup',
  providerId: 'gateway',
  servedName: '@preset/rogo-qwen-backup',
  preset: { slug: 'rogo-qwen-backup', models: ['qwen/qwen3.8-27b'], parameters: {} },
};
const ENTRIES = [OWN, BACKUP];

function request(index: number, provider: string, model: string): ModelRequest {
  return {
    index,
    prompt: 1,
    provider,
    model,
    answeredModel: null,
    responseId: `gen-${String(index)}`,
    stopReason: 'toolUse',
    uncachedInputTokens: 10,
    cachedInputTokens: 0,
    outputTokens: 5,
    toolCalls: [],
    retries: 0,
    startedAt: '2026-10-02T10:00:00.000Z',
    firstTokenAt: null,
    endedAt: '2026-10-02T10:00:01.000Z',
    error: null,
  };
}

function profileRecording(requests: ModelRequest[]): LaunchProfile {
  return {
    id: 'fake',
    command: () => 'fake-agent',
    args: () => [],
    env: () => ({}),
    files: () => [],
    configOptions: () => [],
    toolNames: new Map(),
    untranslatedTools: new Map(),
    resume: 'resume',
    close: true,
    stateDir: (dataDir) => `${dataDir}/harness/fake`,
    errorClass: dshErrorClass,
    upstreamError: (error) => error instanceof Error && error.message.includes('turn failed'),
    recordedSession: () => Promise.resolve({ usage: null, requests }),
  };
}

const routes: Pick<IProviderRegistry, 'route' | 'entryById'> = {
  route: (model) => {
    const route = routeThrough(model.split('/')[0] ?? '', model);
    const entry = ENTRIES.find((e) => `${e.providerId}/${e.servedName}` === model) ?? null;
    return Promise.resolve({ ...route, entry });
  },
  entryById: (id) => {
    const entry = ENTRIES.find((e) => e.id === id);
    return Promise.resolve(
      entry === undefined
        ? null
        : {
            entry,
            provider: {
              id: entry.providerId,
              kind: 'openrouter',
              baseURL: 'https://x',
              wire: 'chat_completions',
              keyed: false,
              account: {},
              settings: {},
              disabled: false,
            },
          },
    );
  },
};

function submitTool(): SessionToolServer {
  return {
    serverName: 'code_review',
    tools: [
      {
        name: SUBMIT,
        description: 'Submit.',
        inputSchema: { verdict: z.unknown() },
        handler: () => Promise.resolve({ content: [{ type: 'text' as const, text: 'accepted' }] }),
      },
    ],
  };
}

const submits: FakeScript[number] = [
  { kind: 'mcpCall', tool: SUBMIT, args: { verdict: {} } },
  { kind: 'end', stopReason: 'end_turn' },
];

let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost({
    warn: noop,
    info: noop,
    error: noop,
    debug: noop,
  } as unknown as Logger);
  await host.start();
});
afterAll(async () => {
  await host.close();
});

function setup(options: {
  scripts: FakeScript[];
  requests: ModelRequest[];
  presetVersion: (route: ModelRoute) => Promise<string | null>;
}) {
  const persisted = new Map<string, FakeSessionState>();
  const fakes = options.scripts.map((script) => createFakeAcpAgent({ script }, persisted));
  let spawned = 0;
  const warn = vi.fn();
  const logger = { warn, info: noop, error: noop, debug: noop } as unknown as Logger;
  const runner = new AcpHeadlessRunner(
    {
      profile: profileRecording(options.requests),
      routes,
      presetVersion: options.presetVersion,
      host,
      dataDir: '/data',
      spawn: () => {
        const fake = fakes.at(spawned);
        spawned += 1;
        if (fake === undefined) throw new Error('spawned one process too many');
        return fake.spawn();
      },
    },
    logger,
  );
  const params: RunParams = {
    prompt: 'review phase 2',
    cwd: '/data/worktrees/cr-3',
    model: 'openrouter/@preset/rogo-qwen3-8-flash',
    fallbackEntryIds: ['e-backup'],
    permissionMode: 'bypassPermissions',
    authMode: 'none',
    sessionTools: submitTool(),
    submitTool: SUBMIT,
  };
  return { warn, run: () => runner.run(params) };
}

const versionOf = (route: ModelRoute): Promise<string | null> =>
  Promise.resolve(route.entry?.preset == null ? null : `${route.entry.preset.slug}@v3`);

describe('the preset version a run records', () => {
  it('is the one designated when it started, on the session and every request', async () => {
    const { run } = setup({
      scripts: [[submits]],
      requests: [
        request(1, 'openrouter', '@preset/rogo-qwen3-8-flash'),
        request(2, 'openrouter', '@preset/rogo-qwen3-8-flash'),
      ],
      presetVersion: versionOf,
    });

    const result = await run();

    expect(result.presetVersion).toBe('rogo-qwen3-8-flash@v3');
    expect(result.requests?.map((r) => r.presetVersion)).toEqual([
      'rogo-qwen3-8-flash@v3',
      'rogo-qwen3-8-flash@v3',
    ]);
  });

  it("files each request under its own route's version when the run failed over", async () => {
    const { run } = setup({
      scripts: [[[{ kind: 'fail', message: '429 Too Many Requests' }]], [submits]],
      requests: [
        request(1, 'openrouter', '@preset/rogo-qwen3-8-flash'),
        request(2, 'gateway', '@preset/rogo-qwen-backup'),
      ],
      presetVersion: versionOf,
    });

    const result = await run();

    expect(result.modelEntryId).toBe('e-backup');
    expect(result.presetVersion).toBe('rogo-qwen-backup@v3');
    expect(result.requests?.map((r) => [r.modelEntryId, r.presetVersion])).toEqual([
      ['e-own', 'rogo-qwen3-8-flash@v3'],
      ['e-backup', 'rogo-qwen-backup@v3'],
    ]);
  });

  it('records none when the version cannot be read, and the run still delivers', async () => {
    const { run, warn } = setup({
      scripts: [[submits]],
      requests: [request(1, 'openrouter', '@preset/rogo-qwen3-8-flash')],
      presetVersion: () => Promise.reject(new Error('GET https://x/presets answered 503.')),
    });

    const result = await run();

    expect(result.stopReason).toBe('end_turn');
    expect(result.presetVersion).toBeUndefined();
    expect(result.requests?.[0]?.presetVersion).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'openrouter',
        err: expect.objectContaining({ message: expect.stringContaining('503') }),
      }),
      'harness.run.preset_version_unread',
    );
  });
});
