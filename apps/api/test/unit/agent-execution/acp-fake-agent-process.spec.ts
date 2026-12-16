// The process fake's self-spec (_plans/mvp-rework/01-session-resume.md, step 2): the fake ACP
// agent as a real child process, driven through the shared `AcpSession` with the default spawner.
// The session-resume specs stand on what is pinned here:
//
//   - it speaks ACP over a real child's stdio, and its session log is on disk
//   - a SECOND process resumes the session the first one wrote: same id, the turns carried, the
//     record holding both drives' requests
//   - a held prompt stays in flight until the session is closed; with ticks the child appends to
//     its log while it holds
//   - a child told to ignore SIGTERM outlives its TERM and dies only by SIGKILL
//   - every child names its pid

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { Logger } from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  AgentSession,
  AgentSessionParams,
  SessionEventBody,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import { AcpSessionRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpSession.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import type { FakeScript } from '../../_helpers/acp/FakeAcpAgent.js';
import {
  childPids,
  type FakeAgentProcessOptions,
  fakeAgentProcessProfile,
  isAlive,
  readSessionLog,
} from '../../_helpers/acp/fake-acp-agent-process.js';
import { routesThrough } from '../../_helpers/acp/routes.js';

const noop = (): undefined => undefined;
const silentLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost(silentLogger);
  await host.start();
});
afterAll(async () => {
  await host.close();
});

let stateDir: string;
let cwd: string;
beforeEach(async () => {
  stateDir = await mkdtemp(path.join(tmpdir(), 'fake-acp-state-'));
  cwd = await mkdtemp(path.join(tmpdir(), 'fake-acp-cwd-'));
});
afterEach(async () => {
  // A child a spec left behind (a TERM-ignoring one) never outlives the spec.
  for (const pid of childPids(stateDir)) {
    if (isAlive(pid)) process.kill(pid, 'SIGKILL');
  }
  await rm(stateDir, { recursive: true, force: true });
  await rm(cwd, { recursive: true, force: true });
});

function runner(options: Omit<FakeAgentProcessOptions, 'stateDir'>): AcpSessionRunner {
  return new AcpSessionRunner(
    {
      profile: fakeAgentProcessProfile({ stateDir, ...options }),
      routes: routesThrough('ollama'),
      host,
      dataDir: stateDir,
    },
    silentLogger,
  );
}

function params(overrides: Partial<AgentSessionParams> = {}): AgentSessionParams {
  return {
    cwd,
    initialPrompt: 'hello',
    model: 'ollama/qwen3-coder:30b',
    permissionMode: 'default',
    authMode: 'api_key',
    ...overrides,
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

const saidText = (events: SessionEventBody[]): boolean =>
  events.some((e) => e.kind === 'agent.text');

async function until(pred: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error('condition never held');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const SAY = (text: string): FakeScript[number] => [
  { kind: 'text', text },
  { kind: 'end', stopReason: 'end_turn' },
];

describe('the fake ACP agent as a real process', () => {
  it('speaks ACP over a child’s stdio and keeps its session log on disk', async () => {
    const session = await runner({ script: [SAY('first')] }).open(params());
    const id = await session.initialized();
    expect(id).toEqual(expect.stringMatching(/^fake-/u));
    const events = await collect(session, saidText);
    expect(events.find((e) => e.kind === 'agent.text')).toMatchObject({ text: 'first' });
    await session.close();

    const log = readSessionLog(stateDir, String(id));
    expect(log.map((line) => line.type)).toEqual(['state', 'prompt', 'request']);
    expect(log[1]).toMatchObject({ type: 'prompt', turn: 1, text: 'hello' });
    const [pid] = childPids(stateDir);
    expect(pid).toBeGreaterThan(0);
    expect(log.every((line) => line.pid === pid)).toBe(true);
    expect(pid).not.toBe(process.pid);
  });

  it('a second process resumes the session the first wrote: same id, turns and requests carried', async () => {
    const one = await runner({ script: [SAY('first')] }).open(params());
    const id = String(await one.initialized());
    await collect(one, saidText);
    await one.close();

    const back = await runner({ script: [SAY('again')] }).open(
      params({ resume: id, initialPrompt: 'back?' }),
    );
    expect(await back.initialized()).toBe(id);
    const events = await collect(back, saidText);
    expect(events.find((e) => e.kind === 'agent.text')).toMatchObject({ text: 'again' });
    await back.close();

    const pids = childPids(stateDir);
    expect(pids).toHaveLength(2);
    expect(pids[0]).not.toBe(pids[1]);
    const log = readSessionLog(stateDir, id);
    expect(log.filter((line) => line.type === 'prompt')).toMatchObject([
      { turn: 1, text: 'hello', pid: pids[0] },
      { turn: 2, text: 'back?', pid: pids[1] },
    ]);
    // The log on disk keeps the whole session, both drives' requests, as dsh's log does; the
    // resumed session records only its own (01-session-resume, intended change 2).
    expect(log.filter((line) => line.type === 'request').map((line) => line.index)).toEqual([1, 2]);
    const recorded = await back.recordedRequests?.();
    expect(recorded?.requests.map((r) => r.index)).toEqual([2]);
  });

  it('refuses a resume at another cwd, from the log on disk', async () => {
    const one = await runner({ script: [SAY('first')] }).open(params());
    const id = String(await one.initialized());
    await collect(one, saidText);
    await one.close();

    const elsewhere = await mkdtemp(path.join(tmpdir(), 'fake-acp-cwd-'));
    try {
      const moved = await runner({ script: [SAY('again')] }).open(
        params({ resume: id, cwd: elsewhere, initialPrompt: 'back?' }),
      );
      const ended = await collect(moved, (evs) =>
        evs.some((e) => e.kind === 'session.status' && e.status === 'error'),
      );
      expect(ended.at(-1)).toMatchObject({
        status: 'error',
        reason: expect.stringContaining('cwd does not match'),
      });
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  it('holds a prompt until the session closes, appending ticks to its log while it holds', async () => {
    const session = await runner({ script: [[{ kind: 'hold', tickMs: 20 }]] }).open(params());
    const id = String(await session.initialized());
    await until(() => readSessionLog(stateDir, id).filter((l) => l.type === 'tick').length >= 3);
    // Still in flight: no end of turn reached the log or the stream.
    const [pid] = childPids(stateDir);
    expect(isAlive(Number(pid))).toBe(true);
    const ticks = readSessionLog(stateDir, id).filter((l) => l.type === 'tick').length;
    await until(() => readSessionLog(stateDir, id).filter((l) => l.type === 'tick').length > ticks);

    await session.close();
    expect(await session.onClosed()).toEqual({ cause: 'cancelled' });
    await until(() => !isAlive(Number(pid)));
  });

  it('a child that ignores SIGTERM outlives it, and dies only by SIGKILL', async () => {
    const session = await runner({ script: [[{ kind: 'hold' }]], ignoreTerm: true }).open(params());
    await session.initialized();
    const [pid] = childPids(stateDir);
    const child = Number(pid);

    process.kill(child, 'SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    expect(isAlive(child)).toBe(true);

    process.kill(child, 'SIGKILL');
    await until(() => !isAlive(child));
    await session.close();
  });
});
