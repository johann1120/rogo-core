// @vitest-environment jsdom

// `useConversation` (02-base-conversation U2) over a fake api and a fake socket. Pinned: a known
// session key asks nothing more and follows the conversation's room and transcript through
// `/api/conversations/:id/events`; an unknown key is read once from the conversation; `send` shows
// the words at once (unconfirmed, keyed by `localId`), posts them with that `localId`, and the
// echo replaces the row (one row, confirmed); a message the api did not take stays, marked, and
// `retry` sends it again under the same `localId`; a purpose's own `deliver` replaces the post, and
// answering false takes the row away; answers and a skip go to `/answers`; the live state reads
// the transcript.

import type { SessionEvent } from '@rogo/api-schemas';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetSessionSubscriptions } from '@/agent-execution/components/agent-session/sessionSubscriptions';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { type ConversationApi, type UseConversationArgs, useConversation } from './useConversation';

const socket = vi.hoisted(() => ({
  handlers: new Map<string, Set<(payload: unknown) => void>>(),
  emitted: [] as unknown[][],
}));

vi.mock('@/shared/lib/socketClient', () => ({
  getSocket: () => ({
    connected: true,
    connect: vi.fn(),
    emit: (...args: unknown[]) => {
      socket.emitted.push(args);
      const ack = args.at(-1);
      if (args[0] === 'agent-session:join' && typeof ack === 'function') ack({ ok: true });
    },
    on: (name: string, fn: (payload: unknown) => void) => {
      const set = socket.handlers.get(name) ?? new Set();
      set.add(fn);
      socket.handlers.set(name, set);
    },
    off: (name: string, fn: (payload: unknown) => void) => {
      socket.handlers.get(name)?.delete(fn);
    },
  }),
}));

const ID = '00000000-0000-4000-8000-0000000000c1';
const KEY = `target-chat:${ID}`;
const T0 = '2026-10-19T10:00:00.000Z';

let seq = 0;
function event(body: Record<string, unknown>): SessionEvent {
  seq += 1;
  return {
    id: `evt-${String(seq)}`,
    seq,
    ticketId: KEY,
    turnId: 't1',
    ts: T0,
    ...body,
  } as SessionEvent;
}

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown> | undefined;
}

function fakeApi() {
  const calls: Call[] = [];
  const events: SessionEvent[] = [];
  const refuse = { messages: 0 };
  // What `/access` answers (12 A4).
  const access = { read: true, write: true, stepIn: false, tools: {} };
  const fetch = vi.fn((input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const body =
      typeof init.body === 'string'
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;
    calls.push({ method, path: `${url.pathname}${url.search}`, body });
    const tail = url.pathname.split('/').slice(4)[0];
    if (method === 'GET' && tail === undefined) {
      return Promise.resolve(
        Response.json({
          data: {
            id: ID,
            purpose: 'target_chat',
            type: 'form',
            ref: {},
            customerId: '00000000-0000-4000-8000-000000000002',
            openedBy: 'p1',
            state: 'open',
            sessionKey: KEY,
            live: true,
          },
        }),
      );
    }
    if (method === 'GET' && tail === 'access') {
      return Promise.resolve(Response.json({ data: access }));
    }
    if (method === 'GET' && tail === 'events') {
      return Promise.resolve(Response.json({ data: { ticketId: KEY, events, cursor: 0 } }));
    }
    if (method === 'POST' && tail === 'messages') {
      if (refuse.messages > 0) {
        refuse.messages -= 1;
        return Promise.resolve(
          Response.json(
            { error: { code: 'ECHO_FAILED', message: 'echo failed' } },
            { status: 503 },
          ),
        );
      }
      return Promise.resolve(Response.json({ data: { outcome: 'sent' } }, { status: 202 }));
    }
    if (method === 'POST' && tail === 'answers') {
      return Promise.resolve(Response.json({ data: { outcome: 'delivered' } }, { status: 202 }));
    }
    return Promise.resolve(Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 }));
  });
  vi.stubGlobal('fetch', fetch);
  return { calls, events, refuse, fetch, access };
}

const wrapper = ({ children }: { readonly children: ReactNode }) => (
  <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
    {children}
  </BrowserApiProvider>
);

function renderConversation(args?: UseConversationArgs) {
  return renderHook<ConversationApi, UseConversationArgs>((props) => useConversation(props), {
    wrapper,
    initialProps: args ?? { id: ID, sessionKey: KEY },
  });
}

function deliver(payload: SessionEvent): void {
  act(() => {
    for (const fn of socket.handlers.get('agent-session:event') ?? []) fn(payload);
  });
}

const posted = (calls: readonly Call[], tail: string) =>
  calls.filter((c) => c.method === 'POST' && c.path.endsWith(tail));

function ownerRows(api: ConversationApi) {
  return api.projection.items.flatMap((item) => (item.kind === 'owner.text' ? [item] : []));
}

beforeEach(() => {
  seq = 0;
  socket.handlers.clear();
  socket.emitted.length = 0;
  resetSessionSubscriptions();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

describe('useConversation — following', () => {
  it('a known key asks nothing more: it reads the transcript and joins the room', async () => {
    const api = fakeApi();
    api.events.push(
      event({ kind: 'agent.text', actor: 'agent', refId: 'a1', text: 'Hi.', state: 'done' }),
    );
    const { result } = renderConversation();
    await waitFor(() => {
      expect(result.current.projection.items.map((i) => i.kind)).toEqual(['agent.text']);
    });
    expect(api.calls.some((c) => c.path === `/api/conversations/${ID}`)).toBe(false);
    // Beside 12 A4's read of what the person may do, the transcript is the first read.
    expect(api.calls.find((c) => !c.path.endsWith('/access'))?.path).toBe(
      `/api/conversations/${ID}/events?limit=200`,
    );
    expect(socket.emitted).toContainEqual([
      'agent-session:join',
      expect.objectContaining({ ticketId: KEY }),
      expect.any(Function),
    ]);
  });

  // 12 A4: what the person may do, read from `/access`; a reader's `write` is false.
  it('reads what the person may do: a reader may not write', async () => {
    const api = fakeApi();
    api.access.write = false;
    const { result } = renderConversation();
    await waitFor(() => {
      expect(result.current.access).toEqual({
        read: true,
        write: false,
        stepIn: false,
        tools: {},
      });
    });
    expect(api.calls.filter((c) => c.path === `/api/conversations/${ID}/access`)).toHaveLength(1);
  });

  it('an unknown key is read from the conversation once, then followed', async () => {
    const api = fakeApi();
    const { result } = renderConversation({ id: ID });
    await waitFor(() => {
      expect(result.current.sessionKey).toBe(KEY);
      expect(result.current.customerId).toBe('00000000-0000-4000-8000-000000000002');
    });
    expect(api.calls.filter((c) => c.path === `/api/conversations/${ID}`)).toHaveLength(1);
    await waitFor(() => {
      expect(socket.emitted.some((e) => e[0] === 'agent-session:join')).toBe(true);
    });
  });

  it('the live state reads the transcript', () => {
    fakeApi();
    const { result } = renderConversation();
    deliver(event({ kind: 'owner.text', actor: 'owner', text: 'hi' }));
    deliver(event({ kind: 'session.status', actor: 'system', status: 'received' }));
    expect(result.current.liveState).toEqual({ state: 'received', label: 'Received' });
    deliver(event({ kind: 'session.status', actor: 'system', status: 'idle' }));
    expect(result.current.liveState).toEqual({ state: 'replied', label: 'Your turn' });
  });
});

describe('useConversation — sending', () => {
  it('shows the words at once, posts them with their localId, and the echo replaces the row', async () => {
    const api = fakeApi();
    const { result } = renderConversation();
    let sent: Promise<boolean> = Promise.resolve(false);
    act(() => {
      sent = result.current.send('  what is empty?  ', {
        priority: 'next',
        context: { state: { title: '' } },
        attachmentIds: ['f1'],
      });
    });
    const [pending] = ownerRows(result.current);
    expect(pending).toMatchObject({ text: 'what is empty?', unconfirmed: true });
    const localId = pending?.localId ?? '';
    expect(localId).toMatch(/^l-/);
    await act(async () => {
      expect(await sent).toBe(true);
    });
    expect(posted(api.calls, '/messages')).toEqual([
      {
        method: 'POST',
        path: `/api/conversations/${ID}/messages`,
        body: {
          text: 'what is empty?',
          localId,
          attachmentIds: ['f1'],
          priority: 'next',
          context: { state: { title: '' } },
        },
      },
    ]);
    // Taken, not yet echoed: still the row on its way.
    expect(ownerRows(result.current)).toHaveLength(1);
    deliver(
      event({ kind: 'owner.text', actor: 'owner', text: 'what is empty?', clientId: localId }),
    );
    const rows = ownerRows(result.current);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ unconfirmed: false, localId });
  });

  it('recovers a parked chat when a connected socket misses the entire turn', async () => {
    vi.useFakeTimers();
    const api = fakeApi();
    api.events.push(event({ kind: 'session.status', actor: 'system', status: 'paused' }));
    const { result } = renderConversation();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(result.current.liveState.state).toBe('parked');
    await act(async () => {
      expect(await result.current.send('hello', { localId: 'l-test' })).toBe(true);
    });
    api.events.push(
      event({ kind: 'owner.text', actor: 'owner', clientId: 'l-test', text: 'hello' }),
      event({ kind: 'session.status', actor: 'system', status: 'reopening' }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(result.current.liveState.state).toBe('reopening');
    expect(ownerRows(result.current)).toMatchObject([{ unconfirmed: false }]);
    expect(socket.emitted.filter(([name]) => name === 'agent-session:join')).toHaveLength(2);
    api.events.push(
      event({ kind: 'agent.text', actor: 'agent', refId: 'a1', text: 'Hi.', state: 'done' }),
      event({ kind: 'session.status', actor: 'system', status: 'idle' }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(result.current.liveState.state).toBe('replied');
    expect(result.current.projection.items.map((item) => item.kind)).toEqual([
      'owner.text',
      'agent.text',
    ]);
    const reads = api.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(api.calls).toHaveLength(reads);
    expect(posted(api.calls, '/messages')).toHaveLength(1);
  });

  it('a blank message sends nothing', async () => {
    const api = fakeApi();
    const { result } = renderConversation();
    await act(async () => {
      expect(await result.current.send('   ')).toBe(false);
    });
    expect(posted(api.calls, '/messages')).toEqual([]);
  });

  it('a message the api did not take stays, marked; retry sends it again under its localId', async () => {
    const api = fakeApi();
    api.refuse.messages = 1;
    const { result } = renderConversation();
    await act(async () => {
      expect(await result.current.send('hello')).toBe(false);
    });
    const [row] = ownerRows(result.current);
    const localId = row?.localId ?? '';
    expect(result.current.failed.get(localId)).toBe('echo failed');

    await act(async () => {
      expect(await result.current.retry(localId)).toBe(true);
    });
    expect(result.current.failed.size).toBe(0);
    const bodies = posted(api.calls, '/messages').map((c) => c.body?.['localId']);
    expect(bodies).toEqual([localId, localId]);
    expect(ownerRows(result.current)).toHaveLength(1);
  });

  it('a given localId is posted as given, and sent again it replaces its row', async () => {
    const api = fakeApi();
    api.refuse.messages = 1;
    const { result } = renderConversation();
    await act(async () => {
      expect(await result.current.send('kept', { localId: 'l-kept' })).toBe(false);
    });
    expect(result.current.failed.get('l-kept')).toBe('echo failed');
    await act(async () => {
      expect(await result.current.send('kept', { localId: 'l-kept' })).toBe(true);
    });
    const bodies = posted(api.calls, '/messages').map((c) => c.body?.['localId']);
    expect(bodies).toEqual(['l-kept', 'l-kept']);
    expect(ownerRows(result.current)).toHaveLength(1);
    expect(result.current.failed.size).toBe(0);
  });

  it("a purpose's own delivery replaces the post; nothing sent takes the row away", async () => {
    const api = fakeApi();
    const { result } = renderConversation({ id: null });
    const deliverOwn = vi.fn(() => Promise.resolve(false));
    await act(async () => {
      expect(await result.current.send('first', { deliver: deliverOwn })).toBe(false);
    });
    expect(deliverOwn).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'first', localId: expect.stringMatching(/^l-/) }),
    );
    expect(ownerRows(result.current)).toEqual([]);
    expect(posted(api.calls, '/messages')).toEqual([]);
  });

  it('the row on its way survives the conversation getting its first id', async () => {
    fakeApi();
    const { result, rerender } = renderConversation({ id: null });
    const gate: { open?: (taken: boolean) => void } = {};
    act(() => {
      void result.current.send('first', {
        deliver: () =>
          new Promise<boolean>((resolve) => {
            gate.open = resolve;
          }),
      });
    });
    rerender({ id: ID, sessionKey: KEY });
    expect(ownerRows(result.current).map((r) => r.text)).toEqual(['first']);
    await act(async () => {
      gate.open?.(true);
      await Promise.resolve();
    });
    expect(ownerRows(result.current).map((r) => r.text)).toEqual(['first']);
  });
});

describe('useConversation — answers', () => {
  it('posts a batch’s answers, and a skip as no answers with its reason', async () => {
    const api = fakeApi();
    const { result } = renderConversation();
    await act(async () => {
      await result.current.answer('b1', [{ questionId: 'q1', optionId: 'o2' }]);
      await result.current.answer('b1', [], 'not now');
    });
    expect(posted(api.calls, '/answers').map((c) => c.body)).toEqual([
      { batchRefId: 'b1', answers: [{ questionId: 'q1', optionId: 'o2' }] },
      { batchRefId: 'b1', answers: [], skipReason: 'not now' },
    ]);
  });
});
