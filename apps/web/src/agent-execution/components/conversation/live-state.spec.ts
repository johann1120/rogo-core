// `liveStateOf` (02-base-conversation, "Live state", U1): every row of the table, from a real
// projection of a transcript. Pinned: received with nothing after it; starting again; a running
// tool's label; writing; thinking; the silence timer's slow and not responding; your turn after
// `idle` (never "not responding"); waiting for answers, for a permission, for you; a held message;
// parked; stopped; finished; reconnecting. And a Claude-shaped turn — `received`, deltas, a tool,
// no second `thinking` — reads as working, never as "Received".

import type { SessionEvent } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { projectSession } from '../agent-session/projection';
import { type LiveState, liveStateOf, type Pace } from './live-state';

let seq = 0;
function ev(body: Record<string, unknown>): SessionEvent {
  seq += 1;
  return {
    id: `evt-${String(seq)}`,
    seq,
    ticketId: 'target-chat:c1',
    turnId: 't1',
    ts: '2026-10-19T10:00:00.000Z',
    ...body,
  } as SessionEvent;
}

const said = (text: string) => ev({ actor: 'owner', kind: 'owner.text', text });
const status = (value: string, extra: Record<string, unknown> = {}) =>
  ev({ actor: 'system', kind: 'session.status', status: value, ...extra });
// Each message its own refId unless named: one refId folds into one row.
const delta = (text: string, refId = 'm2') =>
  ev({ actor: 'agent', kind: 'agent.text.delta', refId, delta: text });
const reply = (text: string, refId = `m-${text}`) =>
  ev({ actor: 'agent', kind: 'agent.text', refId, text, state: 'done' });
const toolStarted = (label: string) =>
  ev({
    actor: 'agent',
    kind: 'tool.started',
    refId: `tool-${String(seq)}`,
    toolName: 'Read',
    category: 'read',
    label,
  });

function stateOf(
  events: readonly SessionEvent[],
  pace: Pace = 'working',
  connected = true,
  roleName?: string,
): LiveState {
  return liveStateOf(
    projectSession(events),
    pace,
    connected,
    roleName === undefined ? {} : { roleName },
  );
}

describe('liveStateOf — the table', () => {
  it('received: the base took the message and nothing has happened since', () => {
    seq = 0;
    expect(stateOf([said('hi'), status('received')])).toEqual({
      state: 'received',
      label: 'Received',
    });
  });

  it('starting again: the base is re-opening a parked session, named by its role', () => {
    seq = 0;
    expect(stateOf([said('hi'), status('received'), status('reopening')])).toEqual({
      state: 'reopening',
      label: 'Starting the assistant again',
    });
    expect(stateOf([said('hi'), status('reopening')], 'working', true, 'analyst').label).toBe(
      'Starting the analyst again',
    );
  });

  it("working: a running tool's label", () => {
    seq = 0;
    expect(
      stateOf([said('hi'), status('received'), status('thinking'), toolStarted('Read a.ts')]),
    ).toEqual({ state: 'working', label: 'Read a.ts' });
  });

  it('working: writing while the reply streams', () => {
    seq = 0;
    expect(stateOf([said('hi'), status('thinking'), delta('Look')]).label).toBe('Writing');
    seq = 0;
    expect(stateOf([said('hi'), status('streaming')]).label).toBe('Writing');
  });

  it('working: thinking on `thinking`, `started` or `resumed`', () => {
    for (const value of ['thinking', 'started', 'resumed']) {
      seq = 0;
      expect(stateOf([said('hi'), status(value)])).toEqual({ state: 'working', label: 'Thinking' });
    }
  });

  it("slow and not responding are the web's silence timer", () => {
    seq = 0;
    const turn = [said('hi'), status('received'), status('thinking')];
    expect(stateOf(turn, 'slow')).toEqual({ state: 'slow', label: 'Still thinking' });
    expect(stateOf(turn, 'stalled')).toEqual({ state: 'stalled', label: 'Not responding' });
  });

  it('your turn after `idle` — never "not responding", whatever the timer says', () => {
    seq = 0;
    const done = [
      said('hi'),
      status('received'),
      status('thinking'),
      reply('Hello.'),
      status('idle'),
    ];
    expect(stateOf(done, 'idle')).toEqual({ state: 'replied', label: 'Your turn' });
    expect(stateOf(done, 'stalled')).toEqual({ state: 'replied', label: 'Your turn' });
  });

  it('waiting for your answers, for a permission, for you', () => {
    seq = 0;
    const asked = [
      ev({
        actor: 'agent',
        kind: 'agent.questions',
        refId: 'b1',
        status: 'asked',
        questions: [{ id: 'q1', question: 'Which?' }],
      }),
      status('waiting_owner', { waitingOn: [{ kind: 'question', refId: 'b1' }] }),
    ];
    expect(stateOf(asked)).toEqual({ state: 'waiting', label: 'Waiting for your answers' });

    seq = 0;
    const permission = [
      ev({
        actor: 'agent',
        kind: 'permission.requested',
        refId: 'p1',
        toolName: 'Bash',
        input: { command: 'ls' },
      }),
      status('waiting_owner', { waitingOn: [{ kind: 'permission', refId: 'p1' }] }),
    ];
    expect(stateOf(permission)).toEqual({ state: 'waiting', label: 'Asks to run Bash' });

    seq = 0;
    expect(stateOf([status('waiting_owner')])).toEqual({
      state: 'waiting',
      label: 'Waiting for you',
    });
  });

  it('held: a message typed while the questions are open waits for them', () => {
    seq = 0;
    const events = [
      ev({
        actor: 'agent',
        kind: 'agent.questions',
        refId: 'b1',
        status: 'asked',
        questions: [{ id: 'q1', question: 'Which?' }],
      }),
      status('waiting_owner', { waitingOn: [{ kind: 'question', refId: 'b1' }] }),
      ev({
        actor: 'owner',
        kind: 'owner.text',
        text: 'also this',
        held: { reason: 'questions', batchRefId: 'b1' },
      }),
    ];
    expect(stateOf(events)).toEqual({
      state: 'held',
      label: 'Your message waits for your answers',
    });
  });

  it('parked, stopped, finished', () => {
    seq = 0;
    expect(stateOf([said('hi'), reply('Hello.'), status('paused')])).toEqual({
      state: 'parked',
      label: 'Parked',
    });
    seq = 0;
    expect(stateOf([said('hi'), status('error', { reason: 'model gone' })])).toEqual({
      state: 'failed',
      label: 'Stopped: model gone',
    });
    seq = 0;
    expect(stateOf([said('hi'), reply('Bye.'), status('ended')])).toEqual({
      state: 'ended',
      label: 'Finished',
    });
  });

  it('reconnecting is the socket, over anything the transcript says', () => {
    seq = 0;
    expect(stateOf([said('hi'), status('received')], 'working', false)).toEqual({
      state: 'reconnecting',
      label: 'Reconnecting…',
    });
  });

  it('nothing to say before the first status', () => {
    seq = 0;
    expect(stateOf([], 'idle')).toEqual({ state: 'none', label: '' });
  });
});

const firstTurn = () => [
  said('first'),
  status('received'),
  status('thinking'),
  reply('One.'),
  status('idle'),
];

describe('liveStateOf — a Claude-shaped turn', () => {
  // Claude writes `thinking` once per drain and never `streaming`: from its second turn the latest
  // status stays `received` until `idle`.

  it('received, then deltas, then a tool — working throughout, never "Received"', () => {
    seq = 0;
    const turn = [...firstTurn(), said('second'), status('received')];
    expect(stateOf(turn).state).toBe('received');
    const writing = [...turn, delta('Two')];
    expect(stateOf(writing)).toEqual({ state: 'working', label: 'Writing' });
    const reading = [...writing, reply('Two.', 'm2'), toolStarted('Read b.ts')];
    expect(stateOf(reading)).toEqual({ state: 'working', label: 'Read b.ts' });
  });

  it('a finished message after `received`, no tool running: still working, until `idle`', () => {
    seq = 0;
    const turn = [...firstTurn(), said('second'), status('received'), reply('Two.')];
    expect(stateOf(turn)).toEqual({ state: 'working', label: 'Thinking' });
    expect(stateOf([...turn, status('idle')])).toEqual({ state: 'replied', label: 'Your turn' });
  });
});
