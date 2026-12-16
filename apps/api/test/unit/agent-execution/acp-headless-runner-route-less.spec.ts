// A harness that owns its model access runs with no route
// (_plans/subscription-fallback/design.md, D3): its declaration says
// `modelApis: []` — Codex and Grok reach their vendor themselves on the
// operator's login — so the runner resolves no route, probes no provider,
// walks no entry chain, and hands the launch profile `route: null`. The result
// names no provider, as a Claude run's does.

import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { RunParams } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { SessionToolServer } from '../../../src/agent-execution/core/ports/session-tools.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type {
  LaunchProfile,
  LaunchRun,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import type { IProviderRegistry } from '../../../src/models/core/ports/ProviderRegistry.port.js';
import { createFakeAcpAgent } from '../../_helpers/acp/FakeAcpAgent.js';

const SUBMIT = 'submit_code_review';
const noop = (): undefined => undefined;
const quiet = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost(quiet);
  await host.start();
});
afterAll(async () => {
  await host.close();
});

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

describe('a run on a harness that owns its model access', () => {
  it('resolves no route, probes nothing, and the profile is handed route: null', async () => {
    const asked: string[] = [];
    const launched: LaunchRun[] = [];
    const profile: LaunchProfile = {
      id: 'owned',
      command: () => 'owned-agent',
      args: (run) => {
        launched.push(run);
        return [];
      },
      env: () => ({}),
      files: () => [],
      configOptions: () => [],
      toolNames: new Map(),
      untranslatedTools: new Map(),
      resume: 'none',
      close: true,
      stateDir: (dataDir) => `${dataDir}/harness/owned`,
    };
    const routes: Pick<IProviderRegistry, 'route' | 'entryById'> = {
      route: (model) => {
        asked.push(`route ${model}`);
        return Promise.reject(new Error('a route-less run asked for a route'));
      },
      entryById: (id) => {
        asked.push(`entry ${id}`);
        return Promise.resolve(null);
      },
    };
    const fake = createFakeAcpAgent({
      script: [
        [
          { kind: 'toolCall', title: 'read' },
          { kind: 'mcpCall', tool: SUBMIT, args: { verdict: {} } },
          { kind: 'end', stopReason: 'end_turn' },
        ],
      ],
    });
    const runner = new AcpHeadlessRunner(
      {
        profile,
        ownsModelAccess: true,
        routes,
        probe: {
          probe: (target) => {
            asked.push(`probe ${target.id}`);
            return Promise.resolve({ ok: true as const });
          },
        },
        host,
        dataDir: '/data',
        spawn: () => fake.spawn(),
      },
      quiet,
    );
    const params: RunParams = {
      prompt: 'review phase 2',
      cwd: '/data/worktrees/cr-2',
      model: 'gpt-5.5-codex',
      // A chain on an owned model has nothing to fail over to: never walked.
      fallbackEntryIds: ['e-backup'],
      permissionMode: 'bypassPermissions',
      authMode: 'subscription',
      sessionTools: submitTool(),
      submitTool: SUBMIT,
    };

    const result = await runner.run(params);

    expect(asked).toEqual([]);
    expect(launched.map((run) => [run.model, run.route])).toEqual([['gpt-5.5-codex', null]]);
    expect(result.stopReason).toBe('end_turn');
    expect(result.model).toBe('gpt-5.5-codex');
    expect(result).not.toHaveProperty('provider');
    expect(result).not.toHaveProperty('modelEntryId');
  });
});
