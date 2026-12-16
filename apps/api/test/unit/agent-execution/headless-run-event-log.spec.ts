// 04-join-any-session, "Watching a headless run": a headless run's events are logged under the
// step's session key, in the order the run emitted them, and each STORED event is then relayed;
// transient drafts are never logged; a relay or a log that fails costs the run nothing.

import { describe, expect, it, vi } from 'vitest';
import { FakeSessionEventRelay } from '../../../src/agent-execution/core/ports/__fakes__/FakeSessionEventRelay.js';
import type { SessionEventBody } from '../../../src/agent-execution/core/ports/session-tools.js';
import { HeadlessRunEventLog } from '../../../src/agent-execution/infrastructure/agents/sessions/HeadlessRunEventLog.js';
import { FakeAgentSessionLog } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionLog.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const KEY = 'step:6f1d2c9e-4b3c-5a11-9d10-0d1e2f3a4b5c';

const started = (refId: string): SessionEventBody => ({
  kind: 'tool.started',
  actor: 'agent',
  refId,
  toolName: 'Read',
  category: 'read',
  label: `Read ${refId}`,
});
const ended = (refId: string): SessionEventBody => ({
  kind: 'tool.ended',
  actor: 'agent',
  refId,
  outcome: 'ok',
});

function setup() {
  const store = createInMemoryStore();
  const log = new FakeAgentSessionLog(store);
  const relay = new FakeSessionEventRelay();
  const logger = { warn: vi.fn() };
  const events = new HeadlessRunEventLog(KEY, 'run-rec-1', { log, relay, logger });
  return { store, log, relay, logger, events };
}

describe('HeadlessRunEventLog', () => {
  it('logs then relays every event, in the order the run emitted them, under the key', async () => {
    const { log, relay, events } = setup();
    const heard: number[] = [];
    relay.subscribe((event) => heard.push(event.seq));

    events.onEvent(started('a'));
    events.onEvent(ended('a'));
    events.onEvent({
      kind: 'agent.text',
      actor: 'agent',
      refId: 't1',
      text: 'Done.',
      state: 'done',
    });
    await events.flush();

    const stored = await log.readSince(KEY, 0);
    expect(stored.map((e) => [e.seq, e.kind])).toEqual([
      [1, 'tool.started'],
      [2, 'tool.ended'],
      [3, 'agent.text'],
    ]);
    expect(stored.every((e) => e.ticketId === KEY && e.turnId === 'run-rec-1')).toBe(true);
    // What was relayed is what was stored: the seq the log assigned, byte for byte.
    expect(relay.published).toEqual(stored);
    expect(heard).toEqual([1, 2, 3]);
  });

  it('never logs a transient draft', async () => {
    const { log, relay, events } = setup();
    events.onEvent({
      kind: 'agent.text.delta',
      actor: 'agent',
      refId: 't1',
      delta: 'Do',
      transient: true,
    });
    events.onEvent({
      kind: 'tool.progress',
      actor: 'agent',
      refId: 'a',
      elapsedMs: 10,
      transient: true,
    });
    events.onEvent(started('a'));
    await events.flush();
    expect((await log.readSince(KEY, 0)).map((e) => e.kind)).toEqual(['tool.started']);
    expect(relay.published).toHaveLength(1);
  });

  it('a relay that fails is logged; the row is stored and the next event still goes', async () => {
    const { log, relay, logger, events } = setup();
    relay.failNext();
    events.onEvent(started('a'));
    events.onEvent(ended('a'));
    await events.flush();
    expect(await log.readSince(KEY, 0)).toHaveLength(2);
    expect(relay.published.map((e) => e.seq)).toEqual([2]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ key: KEY, kind: 'tool.started' }),
      'headless_run.event.relay_failed',
    );
  });

  it('a log that fails drops that event only: nothing is relayed for it, the run goes on', async () => {
    const { log, relay, logger, events } = setup();
    const append = vi.spyOn(log, 'append').mockRejectedValueOnce(new Error('db down'));
    events.onEvent(started('a'));
    events.onEvent(ended('a'));
    await events.flush();
    expect(append).toHaveBeenCalledTimes(2);
    expect(relay.published.map((e) => e.kind)).toEqual(['tool.ended']);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.objectContaining({ message: 'db down' }) }),
      'headless_run.event.append_failed',
    );
  });
});
