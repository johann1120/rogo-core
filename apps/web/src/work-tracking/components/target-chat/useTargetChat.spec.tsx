// @vitest-environment jsdom

// `useTargetChat` (target-chat-and-attachments, 5.1, 5.3) over a fake api and a fake socket, on the
// base conversation (02-base-conversation U3). Pinned: nothing is asked of the api until the first
// message, which opens the conversation and then tells it through the base's route
// (`/api/conversations/:id/messages`, with its `localId`, the target in `context`); the words show
// at once, keyed by that `localId`, until the transcript echoes them; each message carries the
// latest state, and the descriptor only when it changed since the last one sent; a decision is posted for one field and the proposal as decided replaces
// the one held; a proposal or a decision landing in the transcript reads the conversation again,
// so a proposal older than the transcript's 200-event window is still listed; another target
// closes the conversation held and starts over under its own session key; `NO_AGENT` makes the
// chat unavailable and nothing more is sent; a conversation closed under it is opened again and
// told once more.

import type { SessionEvent, TargetChatWire, TargetProposalWire } from '@rogo/api-schemas';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetSessionSubscriptions } from '@/agent-execution/components/agent-session/sessionSubscriptions';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { type TargetChatApi, type TargetChatOptions, useTargetChat } from './useTargetChat';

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

const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const AGENT = '00000000-0000-4000-8000-0000000000a1';
const CHATS = [
  '00000000-0000-4000-8000-0000000000c1',
  '00000000-0000-4000-8000-0000000000c2',
  '00000000-0000-4000-8000-0000000000c3',
];
const P_OLD = '00000000-0000-4000-8000-0000000000e1';
const P_NEW = '00000000-0000-4000-8000-0000000000e2';
const FILE = '00000000-0000-4000-8000-0000000000f1';
const T0 = '2026-10-07T10:00:00.000Z';

const DESCRIPTOR = {
  version: 3,
  purpose: 'A Request.',
  fields: [{ key: 'title', label: 'Title', kind: 'text' }],
};

function chatWire(id: string, proposals: TargetProposalWire[] = []): TargetChatWire {
  return {
    id,
    type: 'form',
    customerId: CUSTOMER,
    activityType: 'target_chat',
    agentId: AGENT,
    state: 'open',
    sessionKey: `target-chat:${id}`,
    openedBy: 'person-1',
    createdAt: T0,
    lastActivityAt: T0,
    proposals,
  };
}

function proposalWire(
  id: string,
  conversationId: string,
  overrides: Partial<TargetProposalWire> = {},
): TargetProposalWire {
  return {
    id,
    conversationId,
    changes: { title: 'Switch the fallback' },
    rationale: '',
    descriptorVersion: 3,
    seen: { title: '' },
    decisions: [],
    status: 'pending',
    createdAt: T0,
    ...overrides,
  };
}

let seq = 0;
function event(chatId: string, body: Record<string, unknown>): SessionEvent {
  seq += 1;
  return {
    id: `evt-${String(seq)}`,
    seq,
    ticketId: `target-chat:${chatId}`,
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

// A fake target chat api: conversations opened in `CHATS` order, each with the proposals and the
// transcript the test gives it; `refuse` answers a route with an error envelope instead.
function fakeApi() {
  const calls: Call[] = [];
  const proposals = new Map<string, TargetProposalWire[]>();
  const events = new Map<string, SessionEvent[]>();
  const refuse = new Map<string, { status: number; code: string }>();
  let opened = 0;

  const fetch = vi.fn((input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const body =
      typeof init.body === 'string'
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;
    calls.push({ method, path: `${url.pathname}${url.search}`, body });
    const [id, tail, proposalId] = url.pathname.split('/').slice(3);
    const route = `${method} ${tail ?? (id === undefined ? '' : ':id')}`;
    const refusal = refuse.get(route);
    if (refusal !== undefined) {
      return Promise.resolve(
        Response.json(
          { error: { code: refusal.code, message: `refused: ${refusal.code}` } },
          { status: refusal.status },
        ),
      );
    }
    if (method === 'POST' && id === undefined) {
      const chatId = CHATS.at(opened) ?? 'none';
      opened += 1;
      return Promise.resolve(Response.json({ data: chatWire(chatId) }, { status: 201 }));
    }
    const chatId = id ?? '';
    const held = () => chatWire(chatId, proposals.get(chatId) ?? []);
    if (method === 'GET' && tail === undefined)
      return Promise.resolve(Response.json({ data: held() }));
    if (method === 'POST' && tail === 'messages') {
      return Promise.resolve(Response.json({ data: { outcome: 'sent' } }, { status: 202 }));
    }
    if (method === 'GET' && (tail === 'session' || tail === 'events')) {
      const list = events.get(chatId) ?? [];
      return Promise.resolve(
        Response.json({ data: { ticketId: `target-chat:${chatId}`, events: list, cursor: 0 } }),
      );
    }
    if (method === 'POST' && tail === 'proposals') {
      const decided = (proposals.get(chatId) ?? []).find((p) => p.id === proposalId);
      const next = proposalWire(proposalId ?? '', chatId, {
        ...decided,
        decisions: [
          {
            field: String(body?.['field']),
            outcome: body?.['outcome'] as 'accepted',
            decidedBy: 'person-1',
            decidedAt: T0,
          },
        ],
        status: 'decided',
      });
      return Promise.resolve(Response.json({ data: next }));
    }
    if (method === 'DELETE') return Promise.resolve(Response.json({ data: { closed: true } }));
    return Promise.resolve(Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 }));
  });
  vi.stubGlobal('fetch', fetch);
  return { calls, proposals, events, refuse, fetch };
}

const wrapper = ({ children }: { readonly children: ReactNode }) => (
  <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
    {children}
  </BrowserApiProvider>
);

const REF = { customerId: CUSTOMER, formId: 'pane:new-request' };

function renderChat(initial: Partial<TargetChatOptions> = {}) {
  return renderHook<TargetChatApi, TargetChatOptions>((props) => useTargetChat(props), {
    wrapper,
    initialProps: {
      type: 'form',
      ref: REF,
      state: { title: '' },
      descriptor: DESCRIPTOR,
      customerId: CUSTOMER,
      ...initial,
    },
  });
}

function deliver(payload: SessionEvent): void {
  act(() => {
    for (const fn of socket.handlers.get('agent-session:event') ?? []) fn(payload);
  });
}

const sent = (calls: readonly Call[], suffix: string) =>
  calls.filter((c) => c.method === 'POST' && c.path.endsWith(suffix));

const ownerRows = (chat: TargetChatApi) =>
  chat.base.projection.items.filter((item) => item.kind === 'owner.text');

beforeEach(() => {
  seq = 0;
  socket.handlers.clear();
  socket.emitted.length = 0;
  resetSessionSubscriptions();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('useTargetChat — opening and telling', () => {
  it('asks nothing until the first message, which opens the conversation and then tells it', async () => {
    const api = fakeApi();
    const { result } = renderChat();
    expect(result.current.conversation).toBeNull();
    expect(result.current.customerId).toBe(CUSTOMER);
    expect(api.fetch).not.toHaveBeenCalled();

    let ok = false;
    await act(async () => {
      ok = await result.current.send('  the picker repeats the customer  ', [FILE]);
    });
    expect(ok).toBe(true);
    expect(api.calls.slice(0, 2)).toEqual([
      {
        method: 'POST',
        path: '/api/target-chats',
        body: { type: 'form', ref: REF, state: { title: '' }, descriptor: DESCRIPTOR },
      },
      {
        method: 'POST',
        path: `/api/conversations/${CHATS[0] ?? ''}/messages`,
        // The descriptor went with the open; it has not changed since.
        body: {
          text: 'the picker repeats the customer',
          localId: expect.stringMatching(/^l-/),
          context: { state: { title: '' } },
          attachmentIds: [FILE],
        },
      },
    ]);
    expect(result.current.conversation?.id).toBe(CHATS[0]);
    expect(result.current.sending).toBe(false);
    // On its way until the transcript echoes it: one row, keyed by the localId it was sent with.
    const localId = sent(api.calls, '/messages')[0]?.body?.['localId'];
    expect(ownerRows(result.current)).toEqual([
      expect.objectContaining({
        text: 'the picker repeats the customer',
        unconfirmed: true,
        localId,
      }),
    ]);

    // The transcript is followed under the conversation's session key, through the base's route.
    await waitFor(() => {
      expect(
        api.calls.some((c) => c.path === `/api/conversations/${CHATS[0] ?? ''}/events?limit=200`),
      ).toBe(true);
    });
    // The join asks for an ack (02 S3): it steers only once it is in the room.
    expect(socket.emitted).toContainEqual([
      'agent-session:join',
      expect.objectContaining({ ticketId: `target-chat:${CHATS[0] ?? ''}` }),
      expect.any(Function),
    ]);
    deliver(
      event(CHATS[0] ?? '', {
        kind: 'agent.text',
        actor: 'agent',
        refId: 'a1',
        text: 'Drafted the title.',
        state: 'done',
      }),
    );
    deliver(
      event(CHATS[0] ?? '', {
        kind: 'owner.text',
        actor: 'owner',
        text: 'the picker repeats the customer',
        clientId: localId,
      }),
    );
    expect(result.current.base.projection.items.map((i) => i.kind)).toEqual([
      'agent.text',
      'owner.text',
    ]);
    expect(ownerRows(result.current)).toEqual([
      expect.objectContaining({ unconfirmed: false, localId }),
    ]);
  });

  it('a blank message sends nothing', async () => {
    const api = fakeApi();
    const { result } = renderChat();
    let ok = true;
    await act(async () => {
      ok = await result.current.send('   ');
    });
    expect(ok).toBe(false);
    expect(api.fetch).not.toHaveBeenCalled();
  });

  it('each message carries the latest state, and the descriptor only when it changed', async () => {
    const api = fakeApi();
    const { result, rerender } = renderChat();
    await act(async () => {
      await result.current.send('first');
    });

    rerender({ type: 'form', ref: REF, state: { title: 'Typed' }, descriptor: DESCRIPTOR });
    await act(async () => {
      await result.current.send('second');
    });
    const kindChanged = { ...DESCRIPTOR, version: 4 };
    rerender({ type: 'form', ref: REF, state: { title: 'Typed' }, descriptor: kindChanged });
    await act(async () => {
      await result.current.send('third');
    });
    await act(async () => {
      await result.current.send('fourth');
    });

    const local = expect.stringMatching(/^l-/);
    expect(sent(api.calls, '/messages').map((c) => c.body)).toEqual([
      { text: 'first', localId: local, context: { state: { title: '' } } },
      { text: 'second', localId: local, context: { state: { title: 'Typed' } } },
      {
        text: 'third',
        localId: local,
        context: { state: { title: 'Typed' }, descriptor: kindChanged },
      },
      { text: 'fourth', localId: local, context: { state: { title: 'Typed' } } },
    ]);
    // One conversation throughout.
    expect(sent(api.calls, '/api/target-chats')).toHaveLength(1);
  });

  it('a conversation closed under it is opened again and told once more', async () => {
    const api = fakeApi();
    const { result } = renderChat();
    await act(async () => {
      await result.current.send('first');
    });
    // The idle sweep closed it: the next message is refused once.
    const tell = api.fetch.getMockImplementation();
    let refusedOnce = false;
    let refusedBody: Record<string, unknown> = {};
    api.fetch.mockImplementation((input, init) => {
      if (!refusedOnce && String(input).endsWith('/messages')) {
        refusedOnce = true;
        refusedBody = JSON.parse(init?.body as string) as Record<string, unknown>;
        return Promise.resolve(
          Response.json({ error: { code: 'CLOSED', message: 'closed' } }, { status: 409 }),
        );
      }
      return tell?.(input, init) ?? Promise.reject(new Error('no fetch'));
    });

    let ok = false;
    await act(async () => {
      ok = await result.current.send('second');
    });
    expect(ok).toBe(true);
    expect(result.current.conversation?.id).toBe(CHATS[1]);
    expect(result.current.error).toBeNull();
    // Refused by the closed one, told once more to the new one, under the same localId.
    const again = sent(api.calls, '/messages').at(-1);
    expect(refusedBody['text']).toBe('second');
    expect(again?.path).toBe(`/api/conversations/${CHATS[1] ?? ''}/messages`);
    expect(again?.body).toMatchObject({ text: 'second', localId: refusedBody['localId'] });
  });
});

describe('useTargetChat — proposals', () => {
  it('decides one field, and the proposal as decided replaces the one held', async () => {
    const api = fakeApi();
    const chatId = CHATS[0] ?? '';
    api.proposals.set(chatId, [proposalWire(P_NEW, chatId)]);
    const { result } = renderChat();
    await act(async () => {
      await result.current.send('draft the title');
    });
    // The proposal lands in the transcript, and the conversation is read for it.
    deliver(
      event(chatId, {
        kind: 'target.proposal',
        actor: 'agent',
        proposalId: P_NEW,
        changes: { title: 'Switch the fallback' },
        rationale: '',
      }),
    );
    await waitFor(() => {
      expect(result.current.proposals.map((p) => p.status)).toEqual(['pending']);
    });

    await act(async () => {
      await result.current.decide(P_NEW, 'title', 'accepted', 'Switch the fallback');
    });
    expect(sent(api.calls, '/decisions')).toEqual([
      {
        method: 'POST',
        path: `/api/target-chats/${chatId}/proposals/${P_NEW}/decisions`,
        body: { field: 'title', outcome: 'accepted', value: 'Switch the fallback' },
      },
    ]);
    expect(result.current.proposals).toHaveLength(1);
    expect(result.current.proposals[0]).toMatchObject({
      id: P_NEW,
      status: 'decided',
      decisions: [{ field: 'title', outcome: 'accepted' }],
    });
  });

  it('a proposal older than the 200-event window is still listed, from the conversation read', async () => {
    const api = fakeApi();
    const chatId = CHATS[0] ?? '';
    const { result } = renderChat();
    await act(async () => {
      await result.current.send('hello');
    });
    expect(result.current.proposals).toEqual([]);

    // The model proposes; the store holds the old proposal too, long out of the window.
    api.proposals.set(chatId, [proposalWire(P_OLD, chatId), proposalWire(P_NEW, chatId)]);
    deliver(
      event(chatId, {
        kind: 'target.proposal',
        actor: 'agent',
        proposalId: P_NEW,
        changes: { title: 'Switch the fallback' },
        rationale: '',
      }),
    );
    await waitFor(() => {
      expect(result.current.proposals.map((p) => p.id)).toEqual([P_OLD, P_NEW]);
    });
    expect(
      result.current.session.projection.items.flatMap((i) =>
        i.kind === 'proposal' ? [i.proposalId] : [],
      ),
    ).toEqual([P_NEW]);
    expect(
      api.calls.filter((c) => c.method === 'GET' && c.path === `/api/target-chats/${chatId}`),
    ).toHaveLength(1);

    // A decision made elsewhere on the old one reads it again.
    api.proposals.set(chatId, [
      proposalWire(P_OLD, chatId, {
        decisions: [{ field: 'title', outcome: 'dismissed', decidedBy: 'p2', decidedAt: T0 }],
        status: 'decided',
      }),
      proposalWire(P_NEW, chatId),
    ]);
    deliver(
      event(chatId, {
        kind: 'target.proposal.decided',
        actor: 'owner',
        proposalId: P_OLD,
        field: 'title',
        outcome: 'dismissed',
      }),
    );
    await waitFor(() => {
      expect(result.current.proposals[0]?.status).toBe('decided');
    });
  });
});

describe('useTargetChat — another target, and no assistant', () => {
  it('another target closes the conversation held and starts over under its own key', async () => {
    const api = fakeApi();
    const first = CHATS[0] ?? '';
    const second = CHATS[1] ?? '';
    api.events.set(first, [
      event(first, { kind: 'agent.text', actor: 'agent', refId: 'a1', text: 'A', state: 'done' }),
    ]);
    api.proposals.set(first, [proposalWire(P_OLD, first)]);
    const { result, rerender } = renderChat();
    await act(async () => {
      await result.current.send('about A');
    });
    await waitFor(() => {
      expect(result.current.session.projection.items).toHaveLength(1);
    });

    const otherRef = { customerId: CUSTOMER, formId: 'pane:item-2' };
    rerender({ type: 'form', ref: otherRef, state: { title: 'B' }, descriptor: DESCRIPTOR });
    expect(result.current.conversation).toBeNull();
    expect(result.current.proposals).toEqual([]);
    expect(result.current.session.projection.items).toEqual([]);
    await waitFor(() => {
      expect(api.calls).toContainEqual({
        method: 'DELETE',
        path: `/api/target-chats/${first}`,
        body: undefined,
      });
    });

    await act(async () => {
      await result.current.send('about B');
    });
    expect(sent(api.calls, '/api/target-chats').at(-1)?.body).toMatchObject({ ref: otherRef });
    expect(result.current.conversation?.sessionKey).toBe(`target-chat:${second}`);
    await waitFor(() => {
      expect(socket.emitted).toContainEqual([
        'agent-session:join',
        expect.objectContaining({ ticketId: `target-chat:${second}` }),
        expect.any(Function),
      ]);
    });
    // A's transcript is not B's.
    expect(result.current.session.projection.items).toEqual([]);
  });

  it('NO_AGENT makes it unavailable, and nothing more is sent', async () => {
    const api = fakeApi();
    api.refuse.set('POST ', { status: 422, code: 'NO_AGENT' });
    const { result } = renderChat();
    let ok = true;
    await act(async () => {
      ok = await result.current.send('help');
    });
    expect(ok).toBe(false);
    expect(result.current.unavailable).toBe(true);
    expect(result.current.error).toBeNull();
    expect(result.current.conversation).toBeNull();
    expect(api.calls.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /api/target-chats']);
    // Nothing was sent: the words do not stay in the thread.
    expect(ownerRows(result.current)).toEqual([]);

    await act(async () => {
      ok = await result.current.send('again');
    });
    expect(ok).toBe(false);
    expect(api.fetch).toHaveBeenCalledTimes(1);
  });

  it('another refusal is an error, and the next message may try again', async () => {
    const api = fakeApi();
    api.refuse.set('POST ', { status: 422, code: 'INVALID_TARGET' });
    const { result } = renderChat();
    await act(async () => {
      await result.current.send('help');
    });
    expect(result.current.unavailable).toBe(false);
    expect(result.current.error).toBe('refused: INVALID_TARGET');
    // The message stays in the thread, marked not sent, with Retry.
    expect([...result.current.base.failed.values()]).toEqual(['refused: INVALID_TARGET']);

    api.refuse.clear();
    await act(async () => {
      await result.current.send('help');
    });
    expect(result.current.error).toBeNull();
    expect(result.current.conversation?.id).toBe(CHATS[0]);
  });
});
