// @vitest-environment jsdom

// `TargetChatView`, the `target_chat` purpose's registered view (conversation-windows 3.4), from
// its conversation's id alone, over a fake api, the base conversation the test holds and real
// BroadcastChannels for the form bridge (`formBridge.ts`) and the pop-out hints (`popout.ts`).
// Pinned: it is registered for `target_chat` as "Assistant", showing no tool calls; docked and in
// its window (through `ConversationView`, as the window route renders it) it shows the same pieces
// — the proposal in its place from the conversation read, the earlier proposals the read holds; a
// message carries the form's unsaved state, asked of the window that holds the form; a proposal
// accepted here is recorded and handed to the form to apply; with no form answering, the thread
// stays and the composer gives way to "Open the form to keep talking"; in a window it announces
// itself and offers no ⧉, so a dock of the same conversation shows its one line while the window
// keeps its thread and composer (what `PoppedOutTargetChat` did, with the base's pop-out).

import type { ConversationViewWire, SessionEvent, TargetProposalWire } from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { projectSession } from '@/agent-execution/components/agent-session/projection';
import type { SessionApi } from '@/agent-execution/components/agent-session/useSession';
import { ConversationView } from '@/agent-execution/components/conversation/ConversationView';
import {
  type ConversationPlacement,
  conversationTitle,
  conversationViewOf,
} from '@/agent-execution/components/conversation/conversationViews';
import { liveStateOf } from '@/agent-execution/components/conversation/live-state';
import type { ConversationApi } from '@/agent-execution/components/conversation/useConversation';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { answerFormBridge, FORM_ANSWER_MS } from './formBridge';
import { TargetChat } from './TargetChat';
import { TargetChatView } from './TargetChatView';
import './targetChatView.registration';
import type { TargetChatApi } from './useTargetChat';

// The base conversation the view reads by its id: the one the test holds.
const held = vi.hoisted(() => ({ conversation: null as ConversationApi | null }));
vi.mock('@/agent-execution/components/conversation/useConversation', () => ({
  useConversation: () => held.conversation,
}));

const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const AGENT = '00000000-0000-4000-8000-0000000000a1';
const P1 = '00000000-0000-4000-8000-0000000000e1';
const P_OLD = '00000000-0000-4000-8000-0000000000e0';
const T0 = '2026-10-30T10:00:00.000Z';
const ASK = 'Is the title right?';
const PROPOSED = 'Switch the fallback';
const FORM_STATE = { title: 'Typed in the form, not saved' };
const DESCRIPTOR = { version: 3, fields: [{ key: 'title', label: 'Title', kind: 'text' }] };

// A conversation of its own per case, so one case's channel hints never reach the next.
let n = 0;
let chatId = '';

function event(seq: number, body: Record<string, unknown>): SessionEvent {
  return {
    id: `evt-${String(seq)}`,
    seq,
    ticketId: `target-chat:${chatId}`,
    turnId: 't1',
    ts: T0,
    ...body,
  } as SessionEvent;
}

const transcript = (): SessionEvent[] => [
  event(1, { kind: 'owner.text', actor: 'owner', text: ASK }),
  event(2, {
    kind: 'target.proposal',
    actor: 'agent',
    proposalId: P1,
    changes: { title: PROPOSED },
    rationale: 'Says what it does.',
  }),
  event(3, { kind: 'agent.text', actor: 'agent', refId: 'a1', text: 'Try this.', state: 'done' }),
];

function conversationOf(events: readonly SessionEvent[]): ConversationApi {
  const projection = projectSession(events);
  const session = {
    projection,
    events,
    stopped: false,
    reconnecting: false,
    pace: 'idle',
    error: null,
    answerPermission: vi.fn(),
  } as unknown as SessionApi;
  return {
    id: chatId,
    sessionKey: `target-chat:${chatId}`,
    state: 'open',
    session,
    projection,
    liveState: liveStateOf(projection, 'idle', true),
    failed: new Map(),
    error: null,
    send: vi.fn(() => Promise.resolve(true)),
    answer: vi.fn(() => Promise.resolve(true)),
    retry: vi.fn(() => Promise.resolve(true)),
  };
}

function proposalWire(id: string, overrides: Partial<TargetProposalWire> = {}): TargetProposalWire {
  return {
    id,
    conversationId: chatId,
    changes: { title: PROPOSED },
    rationale: 'Says what it does.',
    descriptorVersion: 3,
    seen: {},
    decisions: [],
    status: 'pending',
    createdAt: T0,
    ...overrides,
  };
}

const PROPOSALS = (): TargetProposalWire[] => [
  proposalWire(P_OLD, { changes: { title: 'Older idea' } }),
  proposalWire(P1),
];

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

// The target chat's read and its decisions; anything else fails loudly.
function stubApi(proposals: TargetProposalWire[] = PROPOSALS()) {
  const calls: Call[] = [];
  const fetch = vi.fn((input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: url.pathname, body });
    if (method === 'GET' && url.pathname === `/api/target-chats/${chatId}`) {
      return Promise.resolve(
        Response.json({
          data: {
            id: chatId,
            type: 'work_item',
            customerId: CUSTOMER,
            activityType: 'target_chat',
            agentId: AGENT,
            state: 'open',
            sessionKey: `target-chat:${chatId}`,
            openedBy: 'person-1',
            createdAt: T0,
            lastActivityAt: T0,
            proposals,
          },
        }),
      );
    }
    if (method === 'POST' && url.pathname.endsWith('/decisions')) {
      return Promise.resolve(Response.json({ data: proposalWire(P1, { status: 'decided' }) }));
    }
    return Promise.resolve(
      Response.json({ error: { code: 'NOT_STUBBED', message: url.pathname } }, { status: 500 }),
    );
  });
  vi.stubGlobal('fetch', fetch);
  return calls;
}

// The window that holds the form: answers the view's requests, takes what it accepted.
const stops: (() => void)[] = [];
function formWindow() {
  const apply = vi.fn();
  stops.push(
    answerFormBridge(chatId, {
      context: () => ({ state: FORM_STATE, descriptor: DESCRIPTOR }),
      apply,
    }),
  );
  return { apply };
}

function renderView(placement: ConversationPlacement) {
  return render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      {placement === 'window' ? (
        // As the window route renders it: through the registry, framed under its title.
        <ConversationView
          conversationId={chatId}
          purpose="target_chat"
          placement="window"
          title="Assistant"
        />
      ) : (
        <TargetChatView conversationId={chatId} placement={placement} />
      )}
    </BrowserApiProvider>,
  );
}

// The proposal, read: the card shows its field from the conversation read.
async function proposalShown(): Promise<HTMLElement> {
  const thread = screen.getByTestId('session-thread');
  await waitFor(() => {
    expect(screen.getByRole('list', { name: 'Earlier proposals' })).toBeTruthy();
  });
  return within(thread).getByTestId('proposal-card');
}

beforeEach(() => {
  n += 1;
  chatId = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  held.conversation = conversationOf(transcript());
  localStorage.clear();
});

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  cleanup();
  vi.unstubAllGlobals();
  held.conversation = null;
});

describe('TargetChatView — registered', () => {
  it('is the view of `target_chat`, titled "Assistant", showing no tool calls', () => {
    const registered = conversationViewOf('target_chat');
    expect(registered?.View).toBe(TargetChatView);
    expect(registered?.tools).toBe('hidden');
    const wire: ConversationViewWire = {
      id: 'c1',
      purpose: 'target_chat',
      type: 'work_item',
      ref: { customerId: CUSTOMER, formId: 'new:bug' },
      customerId: CUSTOMER,
      openedBy: null,
      state: 'open',
      sessionKey: 'target-chat:c1',
      live: true,
    };
    expect(conversationTitle(wire)).toBe('Assistant');
  });
});

describe('TargetChatView — from the id alone, docked and in a window', () => {
  it('shows the same pieces: the proposal in its place, the earlier proposals the read holds', async () => {
    for (const placement of ['dock', 'window'] as const) {
      stubApi();
      const view = renderView(placement);
      const card = await proposalShown();
      expect(card.textContent, placement).toContain(PROPOSED);
      const earlier = screen.getByRole('list', { name: 'Earlier proposals' });
      expect(within(earlier).getAllByTestId('proposal-card'), placement).toHaveLength(1);
      expect(earlier.textContent, placement).toContain('Older idea');
      expect(screen.getByTestId('target-chat'), placement).toBeTruthy();
      view.unmount();
    }
  });

  it('in a window: framed under "Assistant", no ⧉; docked: ⧉, the conversation exists', async () => {
    stubApi();
    const window_ = renderView('window');
    await proposalShown();
    expect(screen.getByTestId('conversation-window-title').textContent).toBe('Assistant');
    expect(screen.queryByTestId('conversation-popout')).toBeNull();
    window_.unmount();

    stubApi();
    renderView('dock');
    await proposalShown();
    expect(screen.getByTestId('conversation-popout')).toBeTruthy();
  });
});

describe('TargetChatView — the form, in another window', () => {
  it("a message carries the form's unsaved state, asked of the window that holds it", async () => {
    stubApi();
    formWindow();
    const user = userEvent.setup();
    renderView('window');
    await proposalShown();
    await user.type(screen.getByTestId('composer-input'), 'and now?{Enter}');
    await waitFor(() => {
      expect(held.conversation?.send).toHaveBeenCalledWith('and now?', {
        attachmentIds: [],
        context: { state: FORM_STATE, descriptor: DESCRIPTOR },
      });
    });
    expect(screen.queryByTestId('form-closed')).toBeNull();
  });

  it('a proposal accepted here is recorded, and handed to the form to apply', async () => {
    const calls = stubApi();
    const form = formWindow();
    const user = userEvent.setup();
    renderView('window');
    const card = await proposalShown();
    await user.click(within(card).getByRole('button', { name: 'Accept title' }));
    await waitFor(() => {
      expect(form.apply).toHaveBeenCalledWith({ title: PROPOSED });
    });
    expect(calls.filter((c) => c.method === 'POST')).toEqual([
      {
        method: 'POST',
        path: `/api/target-chats/${chatId}/proposals/${P1}/decisions`,
        body: { field: 'title', outcome: 'accepted', value: PROPOSED },
      },
    ]);
  });

  it('does not record acceptance when the page refuses its asynchronous apply', async () => {
    const calls = stubApi();
    stops.push(
      answerFormBridge(chatId, {
        context: () => ({ state: FORM_STATE, descriptor: DESCRIPTOR }),
        apply: () => Promise.reject(new Error('Upload unavailable')),
      }),
    );
    const user = userEvent.setup();
    renderView('window');
    const card = await proposalShown();
    await user.click(within(card).getByRole('button', { name: 'Accept title' }));
    await screen.findByText('Upload unavailable');
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  it('no form answering: the thread stays, and the composer says to open the form', async () => {
    stubApi();
    renderView('window');
    await proposalShown();
    expect(
      await screen.findByTestId('form-closed', {}, { timeout: FORM_ANSWER_MS * 3 }),
    ).toBeTruthy();
    expect(screen.getByTestId('form-closed').textContent).toBe('Open the form to keep talking.');
    expect(screen.queryByTestId('composer')).toBeNull();
    expect(screen.getByText(ASK)).toBeTruthy();
  });
});

describe('TargetChatView — the window and its dock', () => {
  it('the window announces itself and keeps its thread and composer; the dock shows its line', async () => {
    stubApi();
    formWindow();
    // The form's page docks the same conversation over the chat its host holds.
    const base = conversationOf(transcript());
    const docked: TargetChatApi = {
      targetKey: '["work_item",{"formId":"new:bug"},null]',
      conversation: null,
      base,
      session: base.session,
      proposals: PROPOSALS(),
      customerId: CUSTOMER,
      sending: false,
      unavailable: false,
      unavailableReason: null,
      error: null,
      send: vi.fn(() => Promise.resolve(true)),
      decide: vi.fn(() => Promise.resolve(null)),
      close: vi.fn(() => Promise.resolve()),
    };
    render(
      <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
        <div data-testid="dock">
          <TargetChat chat={docked} placement="dock" />
        </div>
        <div data-testid="window">
          <TargetChatView conversationId={chatId} placement="window" />
        </div>
      </BrowserApiProvider>,
    );
    const dock = screen.getByTestId('dock');
    await waitFor(() => {
      expect(within(dock).getByTestId('conversation-popped-out')).toBeTruthy();
    });
    expect(within(dock).queryByTestId('composer')).toBeNull();
    const window_ = screen.getByTestId('window');
    expect(within(window_).queryByTestId('conversation-popped-out')).toBeNull();
    expect(within(window_).queryByTestId('conversation-popout')).toBeNull();
    expect(within(window_).getByText(ASK)).toBeTruthy();
    expect(within(window_).getByTestId('composer')).toBeTruthy();
  });
});
