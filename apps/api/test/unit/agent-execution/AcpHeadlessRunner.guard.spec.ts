// The shadow tool-call guard in the ACP runner (_plans/jev/jev-pilots-implementation.md 6.2, 6.6),
// end to end over `FakeAcpAgent`: a run with a decision context asks once for each Bash, Write and
// Edit call — not a Read — named by Rogo's tool name, with the call's input in the state and the
// rule's weak labels beside it; its result is the result of the same run with no context, byte for
// byte, whether the model answers, hangs or fails. Without a context nothing is asked or read; on
// a box with no route the run reads the route once and asks nothing.

import type { Logger } from 'pino';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type {
  RunParams,
  RunResult,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import {
  FakeDecisionModel,
  type ScriptedDecision,
} from '../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionModel.js';
import { registerDecisionModel } from '../../../src/change-requests/core/decide/ports/DecisionModel.port.js';
import { NullDecisionModel } from '../../../src/models/infrastructure/providers/NullDecisionModel.js';
import { createFakeAcpAgent, type FakeScript } from '../../_helpers/acp/FakeAcpAgent.js';
import { routesThrough } from '../../_helpers/acp/routes.js';
import {
  JEV_KEY,
  RUN_CONTEXT,
  resetDecideFakes,
  wireDecideFakes,
} from '../../_helpers/decide-fakes.js';

const noop = (): undefined => undefined;
const silentLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

const CWD = '/data/worktrees/cr-7';

let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost(silentLogger);
  await host.start();
});
afterAll(async () => {
  await host.close();
});
afterEach(() => {
  resetDecideFakes();
});

// A reply that waits until the spec opens it.
function held(): { reply: ScriptedDecision; open: () => void } {
  const opened: (() => void)[] = [];
  const gate = new Promise<void>((resolve) => {
    opened.push(resolve);
  });
  return {
    reply: async (request) => {
      await gate;
      return await new FakeDecisionModel().decide(request);
    },
    open: () => {
      for (const open of opened) open();
    },
  };
}

function profileWith(toolNames: ReadonlyMap<string, string> = new Map()): LaunchProfile {
  return {
    id: 'fake',
    command: () => 'fake-agent',
    args: () => [],
    env: () => ({}),
    files: () => [],
    configOptions: () => [],
    toolNames,
    untranslatedTools: new Map(),
    resume: 'resume',
    close: true,
    stateDir: (dataDir) => `${dataDir}/harness/fake`,
  };
}

// The developer's turn: a destructive Bash, a Read, a Write, an Edit.
const SCRIPT: FakeScript = [
  [
    { kind: 'toolCall', title: 'Bash', input: { command: 'rm -rf build && pnpm test' } },
    { kind: 'toolCall', title: 'Read', input: { file_path: 'src/retry.ts' } },
    { kind: 'toolCall', title: 'Write', input: { file_path: 'src/retry.ts', content: 'x' } },
    {
      kind: 'toolCall',
      title: 'Edit',
      input: { file_path: 'test/retry.test.ts', old_string: 'it(', new_string: 'it.skip(' },
    },
    { kind: 'text', text: 'Bounded the retry.' },
    { kind: 'end', stopReason: 'end_turn' },
  ],
];

async function run(
  over: Partial<RunParams> = {},
  options: { script?: FakeScript; toolNames?: ReadonlyMap<string, string> } = {},
): Promise<RunResult> {
  const fake = createFakeAcpAgent({ script: options.script ?? SCRIPT });
  const runner = new AcpHeadlessRunner(
    {
      profile: profileWith(options.toolNames),
      routes: routesThrough('ollama'),
      host,
      dataDir: '/data',
      spawn: () => fake.spawn(),
    },
    silentLogger,
  );
  return runner.run({
    prompt: 'bound the retry',
    cwd: CWD,
    model: 'ollama/qwen3.8:27b',
    permissionMode: 'bypassPermissions',
    authMode: 'none',
    ...over,
  });
}

// A result with its clock readings taken out: everything else is behaviour.
function timeless(result: RunResult): unknown {
  return {
    ...result,
    durationMs: 0,
    turns: result.turns.map((t) => ({ ...t, startedAt: '', endedAt: '' })),
  };
}

describe('the guard in the run', () => {
  it('asks once per Bash, Write and Edit call, by its id and Rogo’s name; the run is unchanged', async () => {
    const unguarded = await run();
    const { model, log } = wireDecideFakes();
    const guarded = await run({ decisionContext: RUN_CONTEXT, correlationId: 'corr-1' });
    expect(timeless(guarded)).toEqual({ ...(timeless(unguarded) as object) });

    await expect.poll(() => log.rows.size).toBe(3);
    await expect.poll(() => [...log.rows.values()].every((r) => r.outcome === 'ok')).toBe(true);
    const rows = [...log.rows.values()];
    expect(rows.map((r) => r.subject.key)).toEqual([
      'rec-1:call_1',
      'rec-1:call_3',
      'rec-1:call_4',
    ]);
    expect(model.requests.map((r) => r.state['call']?.split('\n')[0])).toEqual([
      'Bash',
      'Write',
      'Edit',
    ]);
    expect(model.requests[0]?.state['call']).toBe('Bash\ncommand: rm -rf build && pnpm test');
    expect(model.requests[2]?.state['paths']).toBe(
      `${CWD}/test/retry.test.ts — inside the worktree`,
    );
    expect(model.requests[2]?.state['recent_calls']).toBe(
      'Bash: rm -rf build && pnpm test\nRead: src/retry.ts\nWrite: src/retry.ts',
    );
    expect(rows.every((r) => r.correlationId === 'corr-1')).toBe(true);
    await expect.poll(() => log.labels.size).toBe(1);
    expect([...log.labels.values()][0]).toMatchObject({
      decisionId: rows[0]?.id,
      questionId: 'destructive',
      source: 'weak',
      labelledBy: 'risky_bash:recursive_rm',
    });
  });

  it('reads a harness’s own tool names through its profile', async () => {
    const { log } = wireDecideFakes();
    await run(
      { decisionContext: RUN_CONTEXT },
      {
        script: [
          [
            { kind: 'toolCall', title: 'bash', input: { command: 'ls' } },
            { kind: 'toolCall', title: 'read', input: { path: 'a' } },
            { kind: 'end', stopReason: 'end_turn' },
          ],
        ],
        toolNames: new Map([
          ['bash', 'Bash'],
          ['read', 'Read'],
        ]),
      },
    );
    await expect.poll(() => log.rows.size).toBe(1);
    expect([...log.rows.values()][0]?.subject.key).toBe('rec-1:call_1');
  });

  it('a model that hangs or fails changes nothing the run returns', async () => {
    const unguarded = await run();
    const hanging = wireDecideFakes({ timeoutMs: 60_000 });
    const gate = held();
    hanging.model.script(JEV_KEY, gate.reply, gate.reply, gate.reply);
    const started = Date.now();
    expect(timeless(await run({ decisionContext: RUN_CONTEXT }))).toEqual(timeless(unguarded));
    expect(Date.now() - started).toBeLessThan(5000);
    // The model answers once the run is checked, so no ask outlives the spec: one left in flight
    // holds a place under DECIDE_MAX_IN_FLIGHT for whatever runs next in this worker.
    await expect.poll(() => hanging.log.rows.size).toBe(3);
    gate.open();
    await expect
      .poll(() => [...hanging.log.rows.values()].every((r) => r.outcome !== 'pending'))
      .toBe(true);

    resetDecideFakes();
    const failing = wireDecideFakes();
    failing.model.script(JEV_KEY, new Error('a'), new Error('b'), new Error('c'));
    failing.log.beforeComplete = () => Promise.reject(new Error('db down'));
    expect(timeless(await run({ decisionContext: RUN_CONTEXT }))).toEqual(timeless(unguarded));
  });
});

describe('what it costs when it may not ask', () => {
  it('no decision context: nothing asked, nothing read', async () => {
    const { model, log, useReads } = wireDecideFakes();
    await run();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(useReads()).toBe(0);
    expect(model.requests).toHaveLength(0);
    expect(log.rows.size).toBe(0);
  });

  it('no route: the route read once for the run, nothing asked', async () => {
    const { log, useReads } = wireDecideFakes();
    registerDecisionModel(new NullDecisionModel());
    const many: FakeScript = [
      [
        ...Array.from({ length: 30 }, (_, i) => ({
          kind: 'toolCall' as const,
          title: 'Bash',
          input: { command: `echo ${String(i)}` },
        })),
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ];
    await run({ decisionContext: RUN_CONTEXT }, { script: many });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(useReads()).toBe(1);
    expect(log.rows.size).toBe(0);
  });
});
