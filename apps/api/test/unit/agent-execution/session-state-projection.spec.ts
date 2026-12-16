// B4 — the pure session-state fold over the logged event stream. Tested in
// isolation (no app, no bridge) the way the CR-side pure reducers are.

import { describe, expect, it } from 'vitest';

import type {
  SessionEvent,
  SessionEventBody,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import { projectSessionState } from '../../../src/agent-execution/features/interactive-tickets/session-snapshot.js';
import { sessionEvent } from '../../_helpers/session-events.js';

// The projection only reads payload fields, but its input is the stamped wire
// shape — so stamp here rather than weakening the signature.
function log(...bodies: SessionEventBody[]): SessionEvent[] {
  const stamped = bodies.map((body, index) => ({
    ...body,
    id: `evt-${String(index + 1)}`,
    seq: index + 1,
    ticketId: 'ticket-1',
    turnId: 't1',
    ts: '2026-08-26T00:00:00.000Z',
  }));
  return stamped;
}

describe('projectSessionState', () => {
  it('returns an empty/unknown state for no events', () => {
    const s = projectSessionState([]);
    expect(s.status).toBe('unknown');
    expect(s.lastTool).toBeNull();
    expect(s.pendingPermissions).toEqual([]);
    expect(s.error).toBeNull();
    expect(s.done).toBe(false);
    expect(s.counts.events).toBe(0);
  });

  it('folds a happy-path session to ended with the last tool + counts', () => {
    const s = projectSessionState(
      log(
        sessionEvent.started('sdk-1'),
        sessionEvent.status('thinking'),
        sessionEvent.text('thinking'),
        sessionEvent.toolStarted('t1', 'Read'),
        sessionEvent.toolEnded('t1', 'ok'),
        sessionEvent.toolStarted('t2', 'Edit'),
        sessionEvent.status('idle'),
        sessionEvent.ended(),
      ),
    );
    expect(s.status).toBe('ended');
    expect(s.done).toBe(true);
    expect(s.lastTool).toBe('Edit');
    expect(s.error).toBeNull();
    expect(s.counts).toEqual({
      events: 8,
      toolUses: 2,
      assistantMessages: 1,
      permissionRequests: 0,
      ownerTurns: 0,
    });
  });

  it('counts the owner half of the conversation, not just the agent half', () => {
    const s = projectSessionState(
      log(
        { kind: 'owner.text', actor: 'owner', text: 'add a license file' },
        sessionEvent.text('on it'),
        {
          kind: 'owner.answer',
          actor: 'owner',
          questionBatchId: 'q1',
          answers: [{ questionId: 'q-a', optionId: 'b' }],
          partial: false,
        },
      ),
    );
    expect(s.counts.ownerTurns).toBe(2);
    expect(s.counts.assistantMessages).toBe(1);
  });

  it('tracks a pending permission until it is decided', () => {
    const open = projectSessionState(log(sessionEvent.permissionRequested('p1', 'Bash')));
    expect(open.pendingPermissions).toEqual([{ toolUseId: 'p1', name: 'Bash' }]);

    const resolved = projectSessionState(
      log(
        sessionEvent.permissionRequested('p1', 'Bash'),
        sessionEvent.permissionDecided('p1', 'allow'),
      ),
    );
    expect(resolved.pendingPermissions).toEqual([]);
    expect(resolved.counts.permissionRequests).toBe(1);
  });

  it('treats the tool actually running as resolving its permission', () => {
    const s = projectSessionState(
      log(sessionEvent.permissionRequested('p1', 'Bash'), sessionEvent.toolStarted('p1', 'Bash')),
    );
    expect(s.pendingPermissions).toEqual([]);
  });

  it('captures a terminal error reason', () => {
    const s = projectSessionState(
      log(sessionEvent.status('thinking'), sessionEvent.errored('sdk crashed')),
    );
    expect(s.status).toBe('error');
    expect(s.error).toBe('sdk crashed');
    expect(s.done).toBe(false);
  });
});
