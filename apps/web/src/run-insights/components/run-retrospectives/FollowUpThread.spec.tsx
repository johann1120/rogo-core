// @vitest-environment jsdom
// A retrospective's follow-ups as they stream (_plans/mvp-rework/02-base-conversation.md, B3
// baseline, flipped by S3; 03 4.2): a person's follow-ups in one conversation each follow its
// session (`run-analysis:<conversationId>`) through their own `useConversation`, over the tab's one
// socket. The subscriptions are counted (S3): when the first is answered its follower unmounts,
// but the tab stays in the room for the second, which keeps streaming. Since 03 4.2 each answer
// shows under its own follow-up only, by the turn owner the server says (`turn.owner`): the
// opening turn's text under none, a queued second question's under the second once its turn
// starts, after a reload too, and two questions asked during one re-open each under its own.

import type { RetrospectiveFollowUpWire, SessionEvent } from '@rogo/api-schemas';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetSessionSubscriptions } from '@/agent-execution/components/agent-session/sessionSubscriptions';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { followUp } from './__fixtures__/page';
import { FollowUpThread } from './FollowUpThread';

type Handler = (...args: unknown[]) => void;
const socket = vi.hoisted(() => ({
  connected: true,
  handlers: new Map<string, Set<(...args: unknown[]) => void>>(),
  // The rooms this tab is in, as the server keeps them.
  rooms: new Set<string>(),
  connect: vi.fn(),
  emit: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
}));
vi.mock('@/shared/lib/socketClient', () => ({ getSocket: () => socket }));

// The transcript's REST tail: empty unless a case says (a reload reads it).
const tail = vi.hoisted(() => ({ events: [] as unknown[] }));
vi.mock('@/agent-execution/components/conversation/conversationClient', () => ({
  conversationSessionSource: (
    _api: unknown,
    conversation: { readonly id: string; readonly sessionKey: string },
  ) => ({
    key: conversation.sessionKey,
    loadEvents: () => Promise.resolve({ events: tail.events }),
  }),
  fetchConversation: vi.fn(),
  // 12 A4: what the person may do; a never-settling read leaves the composer as it is.
  fetchConversationAccess: vi.fn(
    () =>
      new Promise(() => {
        // never settles
      }),
  ),
  postConversationMessage: vi.fn(),
  postConversationAnswers: vi.fn(),
}));

const KEY = 'run-analysis:conv-1';
const T0 = '2026-10-05T10:00:00.000Z';
const T1 = '2026-10-05T10:05:00.000Z';

function installSocket(): void {
  resetSessionSubscriptions();
  socket.handlers.clear();
  socket.rooms.clear();
  socket.connect.mockReset();
  socket.emit.mockReset();
  socket.emit.mockImplementation((event: string, payload: { ticketId: string }) => {
    if (event === 'agent-session:join') socket.rooms.add(payload.ticketId);
    if (event === 'agent-session:leave') socket.rooms.delete(payload.ticketId);
  });
  socket.on.mockReset();
  socket.on.mockImplementation((event: string, fn: Handler) => {
    const set = socket.handlers.get(event) ?? new Set();
    set.add(fn);
    socket.handlers.set(event, set);
  });
  socket.off.mockReset();
  socket.off.mockImplementation((event: string, fn: Handler) => {
    socket.handlers.get(event)?.delete(fn);
  });
}

let seq = 0;
function stamped(body: Record<string, unknown>, ts = T1): SessionEvent {
  seq += 1;
  return {
    id: `evt-${String(seq)}`,
    seq,
    ticketId: KEY,
    turnId: `t${String(seq)}`,
    ts,
    ...body,
  } as SessionEvent;
}

// The server relays an event to the room: it reaches the tab only while the tab is in it.
function relay(event: SessionEvent): void {
  if (!socket.rooms.has(KEY)) return;
  act(() => {
    for (const handler of socket.handlers.get('agent-session:event') ?? new Set<Handler>()) {
      handler(event);
    }
  });
}

const textOf = (text: string, ts?: string): SessionEvent =>
  stamped(
    { kind: 'agent.text', actor: 'agent', refId: `r-${String(seq + 1)}`, text, state: 'done' },
    ts,
  );
// Whose answer the turn starting now is, as the run conversation says it (03 4.2).
const ownerIs = (analysisId: string | null): SessionEvent =>
  stamped({
    kind: 'purpose.event',
    actor: 'agent',
    purpose: 'run_conversation',
    name: 'turn.owner',
    payload: { analysisId },
  });
const turnEnds = (): SessionEvent =>
  stamped({ kind: 'session.status', actor: 'system', status: 'idle' });

// A turn of the session: its owner said, its text, its end.
function answerStreams(text: string, ts: string, owner: string | null = 'an-q1'): void {
  relay(ownerIs(owner));
  relay(textOf(text, ts));
  relay(turnEnds());
}

function wrapper({ children }: { readonly children: ReactNode }) {
  return (
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      {children}
    </BrowserApiProvider>
  );
}

const first = (over: Partial<RetrospectiveFollowUpWire> = {}) =>
  followUp({
    seq: 1,
    analysisId: 'an-q1',
    question: 'Why did it run out?',
    state: 'running',
    answer: null,
    createdAt: T0,
    endedAt: null,
    ...over,
  });
const second = followUp({
  seq: 2,
  analysisId: 'an-q2',
  question: 'Was it the same last run?',
  state: 'running',
  answer: null,
  createdAt: T1,
  endedAt: null,
});

const liveAnswers = (): string[] =>
  screen.queryAllByTestId('live-answer').map((node) => node.textContent);

beforeEach(() => {
  installSocket();
  seq = 0;
  tail.events = [];
  localStorage.clear();
});

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
}

function thread(followUps: readonly RetrospectiveFollowUpWire[]) {
  return (
    <FollowUpThread
      retrospectiveId="r-1"
      followUps={followUps}
      ask={vi.fn(() => Promise.resolve())}
    />
  );
}

afterEach(() => {
  cleanup();
});

describe('FollowUpThread, two follow-ups in one conversation (02 S3)', () => {
  it('the second keeps streaming once the first is answered and its follower unmounts', async () => {
    const ask = vi.fn(() => Promise.resolve());
    const view = render(
      <FollowUpThread retrospectiveId="r-1" followUps={[first(), second]} ask={ask} />,
      { wrapper },
    );
    await act(async () => {
      await Promise.resolve();
    });
    // Both followers joined the one room.
    expect(socket.rooms.has(KEY)).toBe(true);

    answerStreams('It read the same files again.', '2026-10-05T10:06:00.000Z');
    expect(liveAnswers()).toHaveLength(2);
    // 03 4.2 (intended change): the first's answer is under the first only — no longer under the
    // second as well because it came after the second was asked.
    expect(liveAnswers()[0]).toBe('It read the same files again.');
    expect(liveAnswers()[1]).toBe('Answering…');

    // The first is stored: its live answer gives way to the stored one, and its follower leaves.
    view.rerender(
      <FollowUpThread
        retrospectiveId="r-1"
        followUps={[first({ state: 'answered', answer: 'It read the same files again.' }), second]}
        ask={ask}
      />,
    );
    // Counted: one follower is still on the key, so the tab does not leave the room.
    expect(socket.emit).not.toHaveBeenCalledWith('agent-session:leave', { ticketId: KEY });
    expect(liveAnswers()).toHaveLength(1);

    answerStreams('Yes: the same three files.', '2026-10-05T10:07:00.000Z', 'an-q2');
    expect(liveAnswers()[0]).toContain('Yes: the same three files.');

    // The second stored too: the last follower out leaves.
    view.rerender(
      <FollowUpThread
        retrospectiveId="r-1"
        followUps={[
          first({ state: 'answered', answer: 'It read the same files again.' }),
          { ...second, state: 'answered', answer: 'Yes: the same three files.' },
        ]}
        ask={ask}
      />,
    );
    expect(socket.emit).toHaveBeenCalledWith('agent-session:leave', { ticketId: KEY });
  });
});

describe('FollowUpThread, each answer under its own follow-up (03 4.2)', () => {
  it('the opening turn’s output is under no follow-up', async () => {
    render(thread([first()]), { wrapper });
    await settled();
    relay(ownerIs(null));
    relay(textOf('Read the overview. Ask away.'));
    relay(turnEnds());
    expect(liveAnswers()).toEqual(['Answering…']);
  });

  it('two queued: the first completes, then the second streams under the second only', async () => {
    render(thread([first(), second]), { wrapper });
    await settled();
    relay(ownerIs('an-q1'));
    relay(textOf('It read the same files again.'));
    // The first's turn ends and the second's starts; its owner said before it writes.
    relay(turnEnds());
    relay(ownerIs('an-q2'));
    relay(
      stamped({
        kind: 'agent.text.delta',
        actor: 'agent',
        refId: 'r-live',
        delta: 'Yes: ',
        transient: true,
      }),
    );
    expect(liveAnswers()).toEqual(['It read the same files again.', 'Yes: ']);
    relay(
      stamped({
        kind: 'agent.text',
        actor: 'agent',
        refId: 'r-live',
        text: 'Yes: the same three.',
        state: 'done',
      }),
    );
    expect(liveAnswers()).toEqual(['It read the same files again.', 'Yes: the same three.']);
  });

  it('a turn’s end and the next owner in either order: the next text is still the next one’s', async () => {
    render(thread([first(), second]), { wrapper });
    await settled();
    relay(ownerIs('an-q1'));
    relay(textOf('First.'));
    relay(ownerIs('an-q2'));
    relay(turnEnds());
    relay(textOf('Second.'));
    expect(liveAnswers()).toEqual(['First.', 'Second.']);
  });

  it('a reload folds the boundary back from the transcript', async () => {
    tail.events = [
      ownerIs(null),
      textOf('Ready.'),
      turnEnds(),
      ownerIs('an-q1'),
      textOf('It read the same files again.'),
      turnEnds(),
      ownerIs('an-q2'),
      textOf('Yes: the same three.'),
    ];
    render(thread([first(), second]), { wrapper });
    await settled();
    expect(liveAnswers()).toEqual(['It read the same files again.', 'Yes: the same three.']);
  });

  it('two questions asked during one re-open: each answered under its own', async () => {
    render(thread([first(), second]), { wrapper });
    await settled();
    // The re-open says its first turn is the first question's; its end hands over to the second.
    relay(stamped({ kind: 'session.status', actor: 'system', status: 'reopening' }));
    relay(ownerIs('an-q1'));
    relay(textOf('Answer one.'));
    relay(turnEnds());
    relay(ownerIs('an-q2'));
    relay(textOf('Answer two.'));
    relay(turnEnds());
    expect(liveAnswers()).toEqual(['Answer one.', 'Answer two.']);
  });
});
