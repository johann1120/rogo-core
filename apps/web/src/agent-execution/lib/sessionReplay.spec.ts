// C2 — the differential-replay harness, over the session projection every
// panel runs (`projectSession`). Pure; no network, no React.

import type { SessionEvent } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  checkParity,
  localizeDivergence,
  replayToProjection,
  type ServerSessionState,
} from './sessionReplay';

// One logged event, numbered in the order the stream lists it.
function stream(bodies: readonly Record<string, unknown>[]): SessionEvent[] {
  return bodies.map(
    (body, index) =>
      ({
        id: `evt-${String(index + 1)}`,
        seq: index + 1,
        ticketId: 'ticket-1',
        turnId: 't1',
        ts: `2026-09-28T10:00:${String(index).padStart(2, '0')}.000Z`,
        ...body,
      }) as SessionEvent,
  );
}

const started = { actor: 'system', kind: 'session.status', status: 'started' };
const saying = {
  actor: 'agent',
  kind: 'agent.text',
  refId: 'm1',
  text: 'working',
  state: 'done',
};
function tool(refId: string, toolName: string): Record<string, unknown> {
  return {
    actor: 'agent',
    kind: 'tool.started',
    refId,
    toolName,
    category: 'write',
    label: `${toolName} a file`,
  };
}
const edited = { actor: 'agent', kind: 'tool.ended', refId: 't1', outcome: 'ok' };
const idle = { actor: 'system', kind: 'session.status', status: 'idle' };
const ended = { actor: 'system', kind: 'session.status', status: 'ended' };

const HAPPY = stream([started, saying, tool('t1', 'Edit'), edited, idle, ended]);

describe('sessionReplay (C2)', () => {
  it('folds a stream through the production projection to a terminal state', () => {
    const p = replayToProjection(HAPPY);
    expect(p.phase).toBe('done');
    expect(p.lastTool).toBe('Edit');
    expect(p.errorMessage).toBeNull();
    expect(p.pendingToolUseIds).toEqual([]);
  });

  it('reads an error status as an error, with its reason', () => {
    const p = replayToProjection(
      stream([
        started,
        { actor: 'system', kind: 'session.status', status: 'error', reason: 'boom' },
      ]),
    );
    expect(p.phase).toBe('error');
    expect(p.errorMessage).toBe('boom');
  });

  it('keeps a permission pending until a decision is logged for it', () => {
    const asked = {
      actor: 'agent',
      kind: 'permission.requested',
      refId: 'p1',
      toolName: 'Bash',
      input: {},
      status: 'pending',
    };
    expect(replayToProjection(stream([started, asked])).pendingToolUseIds).toEqual(['p1']);
    const decided = { actor: 'agent', kind: 'permission.decided', refId: 'p1', decision: 'allow' };
    expect(replayToProjection(stream([started, asked, decided])).pendingToolUseIds).toEqual([]);
  });

  it('self-check passes when the client replay matches the server read model', () => {
    // The server read model the API would return for the SAME stream.
    const server: ServerSessionState = {
      status: 'ended',
      lastTool: 'Edit',
      pendingPermissions: [],
      error: null,
      done: true,
    };
    const result = checkParity(HAPPY, server);
    expect(result.ok).toBe(true);
    expect(result.diffs).toEqual([]);
  });

  it('self-check FAILS and reports the divergence when the read model disagrees', () => {
    // A stale/wrong server read model (the incident class: read-model says still
    // active while the client replayed to done).
    const stale: ServerSessionState = {
      status: 'thinking',
      lastTool: null,
      pendingPermissions: [],
      error: null,
      done: false,
    };
    const result = checkParity(HAPPY, stale);
    expect(result.ok).toBe(false);
    expect(result.diffs.some((d) => d.startsWith('phase'))).toBe(true);
    expect(result.diffs.some((d) => d.startsWith('lastTool'))).toBe(true);
  });

  it('localizes the first divergent event index between a good and a bad stream', () => {
    const bad = stream([
      started,
      saying,
      tool('t1', 'Bash'), // diverges at index 2
      { actor: 'system', kind: 'session.status', status: 'error', reason: 'boom' },
    ]);
    const d = localizeDivergence(HAPPY, bad);
    expect(d).not.toBeNull();
    expect(d?.index).toBe(2);
    expect(d?.goodKind).toBe('tool.started');
    expect(d?.diffs.some((x) => x.startsWith('lastTool'))).toBe(true);
  });

  it('returns null when two identical streams never diverge', () => {
    expect(localizeDivergence(HAPPY, [...HAPPY])).toBeNull();
  });
});
