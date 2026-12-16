// 04-join-any-session, "Stopping a running run" — the ACP headless runner: Rogo cancels the prompt
// only once no tool call is pending, and ends the run `stepped_in` before any nudge or turn end is
// asked; a note waits for the same boundary and is the next prompt, queued beside a deadline nudge
// so neither drops the other.

import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { RunParams } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { SessionToolServer } from '../../../src/agent-execution/core/ports/session-tools.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { createFakeAcpAgent, type FakeScript } from '../../_helpers/acp/FakeAcpAgent.js';
import { routesThrough } from '../../_helpers/acp/routes.js';
import { TestRunInterventions } from '../../_helpers/store-interventions.js';

const noop = (): undefined => undefined;
const silentLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

const CR = 'cr-1';
const SLOT = 'review--design_review_l2/cycle-1';
const STEP_IN = { stepInId: 'si-1', by: 'ann', at: '2026-10-19T00:00:00.000Z' };
const NOTE = { text: 'look at the old table', by: 'ann', byName: 'Ann', at: 't' };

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
};

// A slow check the model calls: while its handler runs, the call is pending. `during` runs inside
// it — a person stepping in, or sending a note, while a tool is pending.
function tools(during: () => Promise<void>): SessionToolServer {
  return {
    serverName: 'design_review',
    tools: [
      {
        name: 'slow_check',
        description: 'A check that takes a while.',
        inputSchema: { what: z.string() },
        handler: async () => {
          await during();
          await new Promise((r) => setTimeout(r, 30));
          return { content: [{ type: 'text' as const, text: 'checked' }] };
        },
      },
    ],
  };
}

let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost(silentLogger);
  await host.start();
});
afterAll(async () => {
  await host.close();
});

async function run(script: FakeScript, params: Partial<RunParams>) {
  const fake = createFakeAcpAgent({ script });
  const runner = new AcpHeadlessRunner(
    {
      profile,
      routes: routesThrough('ollama'),
      host,
      dataDir: '/data',
      spawn: () => fake.spawn(),
    },
    silentLogger,
  );
  const result = await runner.run({
    prompt: 'review the design',
    cwd: '/data/worktrees/cr-1',
    model: 'ollama/qwen3.8:27b',
    permissionMode: 'bypassPermissions',
    authMode: 'none',
    ...params,
  });
  return { result, fake };
}

describe('the ACP headless runner, stepped into', () => {
  it('cancels only once no tool call is pending, and asks no turn end', async () => {
    const interventions = new TestRunInterventions();
    const watch = interventions.watch(CR, SLOT);
    const onTurnEnd = vi.fn(() => Promise.resolve('keep going'));
    const { result, fake } = await run(
      [
        [
          { kind: 'mcpCall', tool: 'slow_check', args: { what: 'x' } },
          { kind: 'wait', ms: 2000 },
          { kind: 'text', text: 'never said' },
          { kind: 'end', stopReason: 'end_turn' },
        ],
      ],
      {
        sessionTools: tools(() => interventions.request(CR, SLOT, STEP_IN)),
        intervention: watch,
        onTurnEnd,
        maxFollowUps: 2,
      },
    );
    watch.stop();

    expect(result.stopReason).toBe('stepped_in');
    // The pending call finished with its result before the cancel.
    const call = result.turns[0]?.toolCalls[0];
    expect(call?.name).toBe('slow_check');
    expect(call?.resultSummary).toContain('checked');
    expect(call?.isError).toBe(false);
    expect(result.finalText).not.toContain('never said');
    expect(fake.prompts).toHaveLength(1);
    expect(onTurnEnd).not.toHaveBeenCalled();
  });

  it('stepped_in beats a deadline nudge worked out while the prompt was being cancelled', async () => {
    const interventions = new TestRunInterventions();
    const watch = interventions.watch(CR, SLOT);
    const onTurnEnd = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 40));
      return 'submit what you have';
    });
    const running = run([[{ kind: 'hold' }]], {
      intervention: watch,
      onTurnEnd,
      softDeadlineAt: Date.now() + 5,
    });
    await new Promise((r) => setTimeout(r, 15));
    await interventions.request(CR, SLOT, STEP_IN);
    const { result, fake } = await running;
    watch.stop();
    expect(result.stopReason).toBe('stepped_in');
    expect(fake.prompts).toHaveLength(1);
    expect(result.followUps ?? 0).toBe(0);
  });

  it('a note waits for the boundary, then is the next prompt on the same session', async () => {
    const interventions = new TestRunInterventions();
    const watch = interventions.watch(CR, SLOT);
    const { result, fake } = await run(
      [
        [
          { kind: 'mcpCall', tool: 'slow_check', args: { what: 'x' } },
          { kind: 'wait', ms: 2000 },
          { kind: 'end', stopReason: 'end_turn' },
        ],
        [{ kind: 'end', stopReason: 'end_turn' }],
      ],
      {
        sessionTools: tools(() => interventions.pushNote(CR, SLOT, NOTE)),
        intervention: watch,
      },
    );
    watch.stop();
    expect(result.stopReason).toBe('end_turn');
    expect(fake.prompts).toHaveLength(2);
    expect(fake.prompts[1]).toBe(
      'A note from Ann, who has been looking at your run: look at the old table',
    );
    expect(fake.sessions.size).toBe(1);
  });

  it('a note and a deadline nudge that land together are both delivered', async () => {
    const interventions = new TestRunInterventions();
    const watch = interventions.watch(CR, SLOT);
    const asked: string[] = [];
    const onTurnEnd = vi.fn(async (snapshot: { trigger: string }) => {
      asked.push(snapshot.trigger);
      if (snapshot.trigger !== 'deadline') return null;
      // The person's note lands as the deadline nudge is worked out.
      await interventions.pushNote(CR, SLOT, NOTE);
      return 'submit what you have';
    });
    const { result, fake } = await run(
      [[{ kind: 'hold' }], [{ kind: 'end', stopReason: 'end_turn' }]],
      { intervention: watch, onTurnEnd, softDeadlineAt: Date.now() + 5, maxFollowUps: 0 },
    );
    watch.stop();
    expect(result.stopReason).toBe('end_turn');
    expect(fake.prompts).toHaveLength(2);
    expect(fake.prompts[1]).toContain('submit what you have');
    expect(fake.prompts[1]).toContain('look at the old table');
    expect(asked).toEqual(['deadline']);
  });
});
