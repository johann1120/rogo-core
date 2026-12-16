// A hosted ACP session's runaway stop (_plans/agent-run-caps-as-settings.md 2.4): `maxTurns` is
// counted in tool calls (`turnCapUnit: 'tool_calls'`, the unit `sessions.maxToolCalls` names), per
// prompt as Claude Code's `maxTurns` is per query. At the cap the prompt is cancelled the way the
// headless runner cancels at `max_turns`; the turn ends on an error note and idle, its result reads
// `error_max_turns`, and the session stays open — the next message starts a fresh count.

import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AgentSession,
  AgentSessionParams,
  SessionEventBody,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import { AcpSessionRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpSession.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import {
  createFakeAcpAgent,
  type FakeAcpAgent,
  type FakeScript,
} from '../../_helpers/acp/FakeAcpAgent.js';
import { routesThrough } from '../../_helpers/acp/routes.js';

const noop = (): undefined => undefined;

const CWD = '/data/worktrees/cr-1';

const profile: LaunchProfile = {
  id: 'fake',
  command: () => 'fake-agent',
  args: () => [],
  env: () => ({}),
  files: () => [],
  configOptions: (run) => [{ id: 'model', value: run.model }],
  toolNames: new Map([['bash', 'Bash']]),
  untranslatedTools: new Map(),
  resume: 'resume',
  close: true,
  stateDir: (dataDir) => `${dataDir}/harness/fake`,
};

let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost({ warn: noop, info: noop, error: noop, debug: noop } as never);
  await host.start();
});
afterAll(async () => {
  await host.close();
});

// The fake as a process the spec can kill, and the warn lines the session logged.
function opened(fake: FakeAcpAgent, params: Partial<AgentSessionParams>) {
  const warned: { fields: Record<string, unknown>; msg: string }[] = [];
  const logger = {
    info: noop,
    error: noop,
    debug: noop,
    warn: (fields: Record<string, unknown>, msg: string) => {
      warned.push({ fields, msg });
    },
  } as unknown as Logger;
  let child: { kill: () => boolean } | undefined;
  const config = {
    profile,
    routes: routesThrough('ollama'),
    host,
    dataDir: '/data',
    spawn: () => {
      const spawned = fake.spawn();
      child = spawned;
      return spawned;
    },
  };
  return {
    warned,
    kill: () => child?.kill(),
    open: () =>
      new AcpSessionRunner(config, logger).open({
        cwd: CWD,
        initialPrompt: 'hello',
        model: 'ollama/qwen3-coder:30b',
        permissionMode: 'bypassPermissions',
        authMode: 'none',
        ...params,
      }),
  };
}

async function collect(
  session: AgentSession,
  until: (events: SessionEventBody[]) => boolean,
): Promise<SessionEventBody[]> {
  const events: SessionEventBody[] = [];
  for await (const event of session.events()) {
    events.push(event);
    if (until(events)) break;
  }
  return events;
}

const idle = (events: SessionEventBody[]): boolean =>
  events.some((e) => e.kind === 'session.status' && e.status === 'idle');
const started = (events: SessionEventBody[]): string[] =>
  events.flatMap((e) => (e.kind === 'tool.started' ? [e.toolName] : []));
const notes = (events: SessionEventBody[]) =>
  events.filter(
    (e): e is Extract<SessionEventBody, { kind: 'system.note' }> => e.kind === 'system.note',
  );

// Three tool calls, then a long wait the cap must cut short, then what an uncapped turn says.
const RUNAWAY: FakeScript[number] = [
  { kind: 'toolCall', title: 'Read' },
  { kind: 'toolCall', title: 'Grep' },
  { kind: 'toolCall', title: 'Glob' },
  { kind: 'wait', ms: 5000 },
  { kind: 'text', text: 'never said' },
  { kind: 'end', stopReason: 'end_turn' },
];

describe('AcpSession — the turn cap, in tool calls', () => {
  it('cancels the prompt at the cap: an error note, idle, the session still open, its result error_max_turns', async () => {
    const fake = createFakeAcpAgent({ script: [RUNAWAY] });
    const run = opened(fake, { maxTurns: 2 });
    const session = await run.open();
    const events = await collect(session, idle);

    // The second call reaches the cap; nothing after the cancel is said.
    expect(started(events)).toEqual(['Read', 'Grep']);
    expect(events.some((e) => e.kind === 'agent.text' && e.text === 'never said')).toBe(false);
    const said = notes(events);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ level: 'error' });
    expect(said[0]?.text).toContain('error_max_turns');
    expect(said[0]?.text).toContain('2 tool calls');
    // Said once, as the Claude session says a capped turn.
    expect(run.warned.filter((w) => w.msg === 'interactive.turn.error')).toEqual([
      {
        msg: 'interactive.turn.error',
        fields: expect.objectContaining({
          subtype: 'error_max_turns',
          cap: 'max_turns',
          toolCalls: 2,
          maxTurns: 2,
        }) as unknown,
      },
    ]);
    // The turn ended, not the session: the harness's exit ends it with the capped turn's result.
    run.kill();
    expect(await session.onClosed()).toMatchObject({
      cause: 'terminal',
      result: { resultSubtype: 'error_max_turns', stopReason: 'max_turns' },
    });
  });

  it('counts per prompt: the next message starts a fresh count, and an uncapped turn reads as one', async () => {
    const fake = createFakeAcpAgent({
      script: [
        RUNAWAY,
        [
          { kind: 'toolCall', title: 'Read' },
          { kind: 'text', text: 'carried on' },
          { kind: 'end', stopReason: 'end_turn' },
        ],
      ],
    });
    const run = opened(fake, { maxTurns: 2 });
    const session = await run.open();
    await collect(session, idle);
    await session.sendUserMessage('carry on');
    const next = await collect(session, idle);
    expect(started(next)).toEqual(['Read']);
    expect(next.some((e) => e.kind === 'agent.text' && e.text === 'carried on')).toBe(true);
    expect(notes(next)).toEqual([]);
    run.kill();
    const closed = await session.onClosed();
    expect(closed).toMatchObject({ cause: 'terminal', result: { finalText: 'carried on' } });
    expect(closed.cause === 'terminal' ? closed.result?.resultSubtype : null).toBeUndefined();
  });

  it('a session with no cap is never cancelled for its tool calls', async () => {
    const fake = createFakeAcpAgent({
      script: [
        [
          { kind: 'toolCall', title: 'Read' },
          { kind: 'toolCall', title: 'Grep' },
          { kind: 'toolCall', title: 'Glob' },
          { kind: 'text', text: 'all three' },
          { kind: 'end', stopReason: 'end_turn' },
        ],
      ],
    });
    const run = opened(fake, {});
    const session = await run.open();
    const events = await collect(session, idle);
    expect(started(events)).toEqual(['Read', 'Grep', 'Glob']);
    expect(notes(events)).toEqual([]);
    expect(run.warned.filter((w) => w.msg === 'interactive.turn.error')).toEqual([]);
    await session.close();
  });
});
