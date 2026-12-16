// Fallback (llm-provider-design D7, R41; implementation plan 4b): a failed
// model call another provider could answer — rate-limited, unreachable, a
// failing or silent server — closes dsh, starts it on the chain's next entry
// and resumes the same session there. A bad request or a refused key never
// moves; the run's counts carry across; the entry that answered is recorded.

import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  HeadlessRunError,
  type RunParams,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { SessionToolServer } from '../../../src/agent-execution/core/ports/session-tools.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { dshErrorClass } from '../../../src/agent-execution/infrastructure/agents/harnesses/dsh/error-class.js';
import type { ModelEntryRecord } from '../../../src/models/core/domain/providers/provider.js';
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
  providerId: 'splash',
  servedName: 'qwen',
  label: 'qwen',
  family: 'qwen',
  contextWindow: 200_000,
  levels: [],
  wire: null,
  preset: null,
  settings: {},
  supportedSettings: null,
  disabled: false,
};
const BACKUP: ModelEntryRecord = {
  ...OWN,
  id: 'e-backup',
  providerId: 'gateway',
  servedName: 'qwen-flash',
};

const profile: LaunchProfile = {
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
};

// Every model key routes to its own provider; the chain's one fallback is BACKUP.
const routes: Pick<IProviderRegistry, 'route' | 'entryById'> = {
  route: (model) => {
    const route = routeThrough(model.split('/')[0] ?? '', model);
    const entry = [OWN, BACKUP].find((e) => `${e.providerId}/${e.servedName}` === model) ?? null;
    return Promise.resolve({ ...route, entry });
  },
  entryById: (id) => {
    const entry = [OWN, BACKUP].find((e) => e.id === id);
    return Promise.resolve(
      entry === undefined
        ? null
        : {
            entry,
            provider: {
              id: entry.providerId,
              kind: 'openai_compatible',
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

function setup(first: FakeScript, second: FakeScript, down: readonly string[] = []) {
  const persisted = new Map<string, FakeSessionState>();
  const own = createFakeAcpAgent({ script: first }, persisted);
  const backup = createFakeAcpAgent({ script: second }, persisted);
  const spawns = [own, backup];
  let spawned = 0;
  const warn = vi.fn();
  const logger = { warn, info: noop, error: noop, debug: noop } as unknown as Logger;
  const runner = new AcpHeadlessRunner(
    {
      profile,
      routes,
      probe: {
        probe: (target) =>
          Promise.resolve(
            down.includes(target.id)
              ? { ok: false, reason: 'fetch failed', errorClass: 'unreachable' as const }
              : { ok: true as const },
          ),
      },
      host,
      dataDir: '/data',
      spawn: () => {
        const fake = spawns.at(spawned);
        spawned += 1;
        if (fake === undefined) throw new Error('spawned a third process');
        return fake.spawn();
      },
    },
    logger,
  );
  const params: RunParams = {
    prompt: 'review phase 2',
    cwd: '/data/worktrees/cr-2',
    model: 'splash/qwen',
    fallbackEntryIds: ['e-backup'],
    permissionMode: 'bypassPermissions',
    authMode: 'none',
    sessionTools: submitTool(),
    submitTool: SUBMIT,
  };
  return { own, backup, warn, run: () => runner.run(params), spawns: () => spawned };
}

const submits: FakeScript[number] = [
  { kind: 'toolCall', title: 'read' },
  { kind: 'mcpCall', tool: SUBMIT, args: { verdict: {} } },
  { kind: 'end', stopReason: 'end_turn' },
];

describe('a run with a fallback chain', () => {
  it('moves to the next entry on a rate limit, resumes the same session, and records it', async () => {
    const { own, backup, warn, run } = setup(
      [
        [
          { kind: 'toolCall', title: 'read' },
          { kind: 'fail', message: '429 Too Many Requests' },
        ],
      ],
      [submits],
    );

    const result = await run();

    // One session, resumed on the second process.
    expect([...own.sessions.keys()]).toEqual([...backup.sessions.keys()]);
    expect(backup.prompts[0]).toContain('moved to another model of the same family');
    expect(result.stopReason).toBe('end_turn');
    expect(result.provider).toBe('gateway');
    expect(result.modelEntryId).toBe('e-backup');
    // The first process's tool call still counts: the counts are the run's.
    expect(result.numTurns).toBeGreaterThanOrEqual(3);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'splash/qwen',
        to: 'gateway/qwen-flash',
        errorClass: 'rate_limited',
      }),
      'harness.run.failover',
    );
  });

  it('starts on the first entry that answers when its own provider is down', async () => {
    const { run, spawns } = setup([submits], [submits], ['splash']);

    const result = await run();

    // One process, started on the fallback's route, and no failover after.
    expect(spawns()).toBe(1);
    expect(result.provider).toBe('gateway');
  });

  it('does not move on a bad request: another provider would refuse it too', async () => {
    const failsBadly: FakeScript[number] = [
      {
        kind: 'fail',
        message: "Internal error: turn failed: 400 This model's maximum context length is 1",
      },
    ];
    const { run, spawns } = setup([failsBadly, failsBadly, failsBadly], [submits]);

    const error = await run().then(
      () => null,
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(HeadlessRunError);
    expect(spawns()).toBe(1);
  });
});
