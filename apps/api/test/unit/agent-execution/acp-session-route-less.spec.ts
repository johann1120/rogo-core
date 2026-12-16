// A hosted ACP session on a harness that owns its model access (04-join-any-session, step 8):
// Codex and Grok declare `auto_session` only so a person can talk to a headless run they stepped
// into. Such a session resolves no route and probes no provider — the launch profile is handed
// `route: null`, as the headless runner's route-less run is — and a fork asked of any ACP harness
// fails loud (none declares `forks`).

import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { harnessCapabilities } from '../../../src/agent-execution/core/domain/execution-profile.js';
import type {
  AgentSession,
  AgentSessionParams,
  SessionEventBody,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import { AcpSessionRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpSession.js';
import type {
  LaunchProfile,
  LaunchRun,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import type { IProviderRegistry } from '../../../src/models/core/ports/ProviderRegistry.port.js';
import { createFakeAcpAgent } from '../../_helpers/acp/FakeAcpAgent.js';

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

function ownedProfile(launched: LaunchRun[]): LaunchProfile {
  return {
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
    resume: 'resume',
    close: true,
    stateDir: (dataDir) => `${dataDir}/harness/owned`,
  };
}

function refusingRoutes(asked: string[]): Pick<IProviderRegistry, 'route'> {
  return {
    route: (model) => {
      asked.push(`route ${model}`);
      return Promise.reject(new Error('a route-less session asked for a route'));
    },
  };
}

function params(overrides: Partial<AgentSessionParams> = {}): AgentSessionParams {
  return {
    cwd: '/data/worktrees/cr-8',
    initialPrompt: 'What are you unsure about?',
    model: 'gpt-5.5-codex',
    permissionMode: 'default',
    authMode: 'subscription',
    tools: ['Read', 'Grep', 'Glob'],
    ...overrides,
  };
}

async function until(
  session: AgentSession,
  done: (events: SessionEventBody[]) => boolean,
): Promise<SessionEventBody[]> {
  const events: SessionEventBody[] = [];
  for await (const event of session.events()) {
    events.push(event);
    if (done(events)) break;
  }
  return events;
}

function isErrorStatus(event: SessionEventBody): boolean {
  return event.kind === 'session.status' && event.status === 'error';
}

describe('Codex and Grok declare a hosted session for a step-in chat', () => {
  it.each(['codex', 'grok'] as const)('%s lists auto_session beside headless', (id) => {
    expect(harnessCapabilities(id).modes).toEqual(['headless', 'auto_session']);
  });
});

describe('AcpSessionRunner on a harness that owns its model access', () => {
  it('resolves no route, probes nothing, and the profile is handed route: null', async () => {
    const asked: string[] = [];
    const launched: LaunchRun[] = [];
    const fake = createFakeAcpAgent({
      script: [
        [
          { kind: 'text', text: 'the schema, mostly' },
          { kind: 'end', stopReason: 'end_turn' },
        ],
      ],
    });
    const runner = new AcpSessionRunner(
      {
        profile: ownedProfile(launched),
        ownsModelAccess: true,
        routes: refusingRoutes(asked),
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

    const session = await runner.open(params());
    const events = await until(session, (evs) =>
      evs.some((e) => e.kind === 'session.status' && e.status === 'idle'),
    );

    expect(asked).toEqual([]);
    expect(launched.map((run) => [run.model, run.route])).toEqual([['gpt-5.5-codex', null]]);
    expect(events.find((e) => e.kind === 'agent.text')).toMatchObject({
      text: 'the schema, mostly',
    });
    await session.close();
  });

  it('a fork asked of an ACP harness ends the session with a named reason, never resuming the original', async () => {
    const launched: LaunchRun[] = [];
    const fake = createFakeAcpAgent({ script: [[{ kind: 'end', stopReason: 'end_turn' }]] });
    const runner = new AcpSessionRunner(
      {
        profile: ownedProfile(launched),
        ownsModelAccess: true,
        routes: refusingRoutes([]),
        host,
        dataDir: '/data',
        spawn: () => fake.spawn(),
      },
      quiet,
    );

    const session = await runner.open(params({ resume: 'run-session-1', forkSession: true }));
    const events = await until(session, (evs) => evs.some((e) => isErrorStatus(e)));

    expect(events.find((e) => isErrorStatus(e))).toMatchObject({
      reason: "harness 'owned' cannot fork a session",
    });
    // Nothing was spawned: the refusal comes before the harness starts.
    expect(launched).toEqual([]);
    expect(await session.onClosed()).toEqual({ cause: 'terminal' });
  });
});
