// C4 — record/replay round-trip for the interactive Agent SDK session. Records
// a (faked) session's exact event stream to a trace file, then replays it back
// verbatim with no SDK — the deterministic-repro contract.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  AgentSessionParams,
  SessionEventBody,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import type { AgentSessionTrace } from '../../../src/agent-execution/infrastructure/agents/harnesses/record-replay/agentSessionTrace.js';
import { RecordedAgentSessionRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/record-replay/RecordedAgentSessionRunner.js';
import { RecordingAgentSessionRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/record-replay/RecordingAgentSessionRunner.js';
import { getLogger } from '../../../src/logger.js';
import { FakeAgentSessionRunner } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionRunner.js';
import { sessionEvent } from '../../_helpers/session-events.js';

const PARAMS: AgentSessionParams = {
  cwd: '/data/wt/cr-1',
  initialPrompt: 'Design the thing.',
  model: 'claude-sonnet-4-5',
  permissionMode: 'default',
  authMode: 'subscription',
  correlationId: 'corr-rec-1',
};

async function drain(events: AsyncIterable<SessionEventBody>): Promise<SessionEventBody[]> {
  const out: SessionEventBody[] = [];
  for await (const e of events) out.push(e);
  return out;
}

describe('agent-session record/replay (C4)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'rogo-trace-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('records the exact event stream and replays it verbatim', async () => {
    const inner = new FakeAgentSessionRunner();
    inner.setScript([
      sessionEvent.started('sdk-1'),
      sessionEvent.text('working'),
      sessionEvent.toolStarted('t1', 'Edit', 'Edit a.ts', 'write'),
      sessionEvent.toolEnded('t1', 'edited'),
      sessionEvent.ended(),
    ]);
    const recorder = new RecordingAgentSessionRunner(inner, dir, getLogger(), () => 'T0');

    const session = await recorder.open(PARAMS);
    const recorded = await drain(session.events());
    // Lifecycle status events the fake adapter owns are part of the recording.
    expect(recorded.map((e) => e.kind)).toEqual([
      'session.status', // started
      'session.status', // thinking
      'agent.text',
      'tool.started',
      'tool.ended',
      'session.status', // idle
      'session.status', // ended
    ]);

    // The trace landed on disk keyed by correlationId.
    const trace = JSON.parse(
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- test tmp dir.
      readFileSync(path.join(dir, 'corr-rec-1.json'), 'utf8'),
    ) as AgentSessionTrace;
    expect(trace.version).toBe(1);
    expect(trace.correlationId).toBe('corr-rec-1');
    expect(trace.params).toEqual({
      cwd: '/data/wt/cr-1',
      model: 'claude-sonnet-4-5',
      permissionMode: 'default',
      authMode: 'subscription',
    });
    expect(trace.events).toEqual(recorded);

    // Replaying the trace reproduces the identical stream — no SDK, no fake.
    const replayer = new RecordedAgentSessionRunner(path.join(dir, 'corr-rec-1.json'));
    const replaySession = await replayer.open(PARAMS);
    const replayed = await drain(replaySession.events());
    expect(replayed).toEqual(recorded);
  });

  it('replay is single-consumer and steering accessors are no-ops', async () => {
    const inner = new FakeAgentSessionRunner();
    inner.setScript([sessionEvent.errored('boom')]);
    const recorder = new RecordingAgentSessionRunner(inner, dir, getLogger(), () => 'T0');
    await drain((await recorder.open(PARAMS)).events());

    const replayer = new RecordedAgentSessionRunner(path.join(dir, 'corr-rec-1.json'));
    const s = await replayer.open(PARAMS);
    await s.sendUserMessage('ignored');
    await s.answerPermission('x', 'allow');
    await s.interrupt();
    const iter = s.events();
    expect(() => s.events()).toThrow(/single-consumer/);
    const events = await drain(iter);
    expect(events.map((e) => e.kind)).toEqual([
      'session.status', // thinking
      'session.status', // idle
      'session.status', // error
    ]);
  });

  it('runs the REAL handler behind a recorded call to a session tool', async () => {
    // A recorded intake session calls submit_assessment by its wire name. The
    // model's choice is the recording; persisting/signalling/emitting is our
    // code and has to happen for real, or the replayed workflow never moves.
    const trace: AgentSessionTrace = {
      version: 1,
      correlationId: 'corr-tools',
      params: { cwd: '/x', model: 'm', permissionMode: 'default', authMode: 'subscription' },
      events: [
        sessionEvent.started('sdk-t'),
        sessionEvent.toolStarted('t1', 'Read', 'Read README.md', 'read'),
        sessionEvent.toolEnded('t1', 'read'),
        { ...sessionEvent.toolStarted('t2', 'mcp__rogo_x__submit_x'), input: { n: 1 } },
        sessionEvent.toolEnded('t2', 'submitted'),
        sessionEvent.ended(),
      ] as AgentSessionTrace['events'],
      recordedAt: 'T0',
    };
    const file = path.join(dir, 'corr-tools.json');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- test tmp dir.
    writeFileSync(file, JSON.stringify(trace));

    const calls: { input: Record<string, unknown>; ctx: SessionToolContext }[] = [];
    const replayer = new RecordedAgentSessionRunner(file);
    const session = await replayer.open({
      ...PARAMS,
      ticketId: 'ticket-t',
      sessionTools: {
        serverName: 'rogo_x',
        tools: [
          {
            name: 'submit_x',
            description: 'x',
            inputSchema: {},
            handler: (input, ctx) => {
              calls.push({ input, ctx });
              ctx.emitEvent(sessionEvent.deliverable('assessment', 1));
              return Promise.resolve({ submitted: true });
            },
          },
        ],
      },
    });
    const events = await drain(session.events());

    // The handler ran once, with the recorded input and the session's ids…
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toEqual({ n: 1 });
    expect(calls[0]?.ctx.ticketId).toBe('ticket-t');
    expect(calls[0]?.ctx.correlationId).toBe('corr-rec-1');
    // …its emitted event plays right after the call, before the recorded
    // result; the built-in `Read` was left to the recording.
    expect(events.map((e) => e.kind)).toEqual([
      'session.status', // started
      'tool.started',
      'tool.ended',
      'tool.started',
      'deliverable.submitted',
      'tool.ended',
      'session.status', // ended
    ]);
  });

  it('a throwing session tool ends the replay with an error, not a silent half-run', async () => {
    const trace: AgentSessionTrace = {
      version: 1,
      correlationId: 'corr-throw',
      params: { cwd: '/x', model: 'm', permissionMode: 'default', authMode: 'subscription' },
      events: [
        sessionEvent.toolStarted('t1', 'submit_x'),
        sessionEvent.toolEnded('t1', 'submitted'),
        sessionEvent.ended(),
      ],
      recordedAt: 'T0',
    };
    const file = path.join(dir, 'corr-throw.json');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- test tmp dir.
    writeFileSync(file, JSON.stringify(trace));
    const replayer = new RecordedAgentSessionRunner(file);
    const session = await replayer.open({
      ...PARAMS,
      sessionTools: {
        serverName: 'rogo_x',
        tools: [
          {
            name: 'submit_x',
            description: 'x',
            inputSchema: {},
            handler: () => Promise.reject(new Error('schema says no')),
          },
        ],
      },
    });
    const events = await drain(session.events());
    expect(events.map((e) => e.kind)).toEqual(['tool.started', 'session.status']);
    expect(events[1]).toMatchObject({
      status: 'error',
      reason: expect.stringContaining('schema says no'),
    });
  });

  it('fails loud on a missing trace file', () => {
    expect(() => new RecordedAgentSessionRunner(path.join(dir, 'nope.json'))).toThrow();
  });
});
