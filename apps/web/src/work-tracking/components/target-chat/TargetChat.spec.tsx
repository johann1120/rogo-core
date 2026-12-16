// @vitest-environment jsdom

// `<TargetChat>` and `<ProposalCard>` (target-chat-and-attachments, 5.1, 5.2, 5.3) over a chat
// the test holds. Pinned: a proposal renders in its place in the thread, from the conversation
// read when it holds it; the card's full list accepts or dismisses one field (Accept hands the
// host the value first); a host's `renderProposal` replaces the card, and the one-line form takes
// the reader to the first open field; a pending proposal the window no longer holds is listed
// after the thread; a file pasted into the composer is uploaded and goes with the next message;
// the words on their way show, by their `localId`, until the transcript echoes them (02 U3, the
// base conversation's row); the status line says the live state; no assistant says so and takes
// no messages; on the base's chrome (conversation-windows 2.4) there is no level control, no tool
// call even at Verbose, and the proposal cards still show. As the purpose's one view (3.4), by
// `placement`: docked, in a dialog and in a window it shows the same pieces (the proposal in its
// place, the earlier proposals, the "no assistant" notice); docked the base's ⧉
// (`conversation-popout`) shows once the conversation exists and none before, opens
// `/conversations/<id>` from the click, and while the window has it the dock is one line with
// Bring back in place of the thread, the earlier proposals and the composer; a window offers none.

import type { AttachmentWire, SessionEvent, TargetProposalWire } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { projectSession } from '@/agent-execution/components/agent-session/projection';
import type { SessionApi } from '@/agent-execution/components/agent-session/useSession';
import { liveStateOf } from '@/agent-execution/components/conversation/live-state';
import type { ConversationApi } from '@/agent-execution/components/conversation/useConversation';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { ProposalCard, type ProposalView } from './ProposalCard';
import { TargetChat, type TargetChatProps } from './TargetChat';
import type { TargetChatApi } from './useTargetChat';

const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const CHAT = '00000000-0000-4000-8000-0000000000c1';
const P1 = '00000000-0000-4000-8000-0000000000e1';
const P_OLD = '00000000-0000-4000-8000-0000000000e0';
const T0 = '2026-10-07T10:00:00.000Z';

let seq = 0;
function event(body: Record<string, unknown>): SessionEvent {
  seq += 1;
  return {
    id: `evt-${String(seq)}`,
    seq,
    ticketId: `target-chat:${CHAT}`,
    turnId: 't1',
    ts: T0,
    ...body,
  } as SessionEvent;
}

function proposalWire(id: string, overrides: Partial<TargetProposalWire> = {}): TargetProposalWire {
  return {
    id,
    conversationId: CHAT,
    changes: { title: 'Switch the fallback', doneWhen: ['It falls back', 'It says so'] },
    rationale: 'The title names the change.',
    descriptorVersion: 3,
    seen: {},
    decisions: [],
    status: 'pending',
    createdAt: T0,
    ...overrides,
  };
}

// The base conversation the chat sits on, over a transcript.
function baseOf(events: readonly SessionEvent[]): ConversationApi {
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
    id: CHAT,
    sessionKey: `target-chat:${CHAT}`,
    state: null,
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

function chatOf(
  events: readonly SessionEvent[],
  overrides: Partial<TargetChatApi> = {},
): TargetChatApi {
  const base = baseOf(events);
  return {
    targetKey: '["form",{"formId":"new"},null]',
    conversation: null,
    base,
    session: base.session,
    proposals: [],
    customerId: CUSTOMER,
    sending: false,
    unavailable: false,
    unavailableReason: null,
    error: null,
    send: vi.fn(() => Promise.resolve(true)),
    decide: vi.fn(() => Promise.resolve(null)),
    close: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
}

function renderChat(chat: TargetChatApi, props: Partial<TargetChatProps> = {}) {
  return render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <TargetChat chat={chat} placement="dock" {...props} />
    </BrowserApiProvider>,
  );
}

const proposed = (proposalId = P1) =>
  event({
    kind: 'target.proposal',
    actor: 'agent',
    proposalId,
    changes: { title: 'Switch the fallback', doneWhen: ['It falls back', 'It says so'] },
    rationale: 'The title names the change.',
  });

beforeEach(() => {
  seq = 0;
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ProposalCard', () => {
  const view: ProposalView = {
    proposalId: P1,
    changes: { title: 'Switch the fallback', doneWhen: ['It falls back'], severity: null },
    rationale: '',
    decisions: [{ field: 'title', outcome: 'accepted' }],
    status: 'pending',
  };

  it('bound to a form, is one line that takes the reader to the first open field', async () => {
    const user = userEvent.setup();
    const onFocusField = vi.fn();
    render(<ProposalCard proposal={view} onFocusField={onFocusField} />);
    const line = screen.getByTestId('proposal-focus');
    expect(line.textContent).toBe('▸3 fields proposed');
    expect(screen.queryByRole('button', { name: /Accept/ })).toBeNull();
    await user.click(line);
    expect(onFocusField).toHaveBeenCalledWith('doneWhen');
  });

  it('unbound, lists each field and its value, Accept and Dismiss on the open ones', async () => {
    const user = userEvent.setup();
    const onDecide = vi.fn();
    render(
      <ProposalCard
        proposal={view}
        labelOf={(field) => (field === 'doneWhen' ? 'Done when' : field)}
        onDecide={onDecide}
      />,
    );
    const rows = screen.getAllByTestId('proposal-field');
    expect(rows.map((row) => row.textContent)).toEqual([
      'titleSwitch the fallbackaccepted',
      'Done when· It falls backAcceptDismiss',
      'severityemptyAcceptDismiss',
    ]);
    await user.click(screen.getByRole('button', { name: 'Accept Done when' }));
    await user.click(screen.getByRole('button', { name: 'Dismiss severity' }));
    expect(onDecide.mock.calls).toEqual([
      ['doneWhen', 'accepted', ['It falls back']],
      ['severity', 'dismissed', null],
    ]);
  });
});

describe('TargetChat — proposals', () => {
  it('renders a proposal in its place, from the conversation read when it holds it', async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    const stored = proposalWire(P1, {
      decisions: [{ field: 'title', outcome: 'dismissed', decidedBy: 'p', decidedAt: T0 }],
    });
    const chat = chatOf(
      [
        event({ kind: 'owner.text', actor: 'owner', text: 'draft it' }),
        proposed(),
        event({ kind: 'agent.text', actor: 'agent', refId: 'a1', text: 'Done.', state: 'done' }),
      ],
      { proposals: [stored] },
    );
    renderChat(chat, { onApply });

    const thread = screen.getByTestId('session-thread');
    const rows = within(thread)
      .getAllByTestId(/^(owner-message|proposal-card|agent-message)$/)
      .map((row) => row.dataset['testid']);
    expect(rows).toEqual(['owner-message', 'proposal-card', 'agent-message']);
    const card = within(thread).getByTestId('proposal-card');
    // The title was dismissed out of the transcript's sight: the store says so.
    expect(within(card).getAllByTestId('proposal-field')[0]?.textContent).toContain('dismissed');

    await user.click(within(card).getByRole('button', { name: 'Accept doneWhen' }));
    expect(onApply).toHaveBeenCalledWith('doneWhen', ['It falls back', 'It says so']);
    expect(chat.decide).toHaveBeenCalledWith(P1, 'doneWhen', 'accepted', [
      'It falls back',
      'It says so',
    ]);

    await user.click(within(card).getByRole('button', { name: 'Dismiss doneWhen' }));
    expect(chat.decide).toHaveBeenLastCalledWith(P1, 'doneWhen', 'dismissed');
  });

  it("a host's renderProposal replaces the card; its one line focuses the first field", async () => {
    const user = userEvent.setup();
    const onFocusField = vi.fn();
    renderChat(chatOf([proposed()]), {
      renderProposal: (proposal) => (
        <ProposalCard proposal={proposal} onFocusField={onFocusField} />
      ),
    });
    await user.click(screen.getByTestId('proposal-focus'));
    expect(onFocusField).toHaveBeenCalledWith('title');
    expect(screen.queryByTestId('proposal-field')).toBeNull();
  });

  it('a pending proposal the window no longer holds is listed after the thread', () => {
    const chat = chatOf([proposed()], {
      proposals: [
        proposalWire(P_OLD, { changes: { title: 'Older idea' } }),
        proposalWire(P1),
        proposalWire('00000000-0000-4000-8000-0000000000e9', {
          status: 'decided',
          changes: { title: 'Decided long ago' },
        }),
      ],
    });
    renderChat(chat);
    const earlier = screen.getByRole('list', { name: 'Earlier proposals' });
    expect(within(earlier).getAllByTestId('proposal-card')).toHaveLength(1);
    expect(earlier.textContent).toContain('Older idea');
    expect(
      within(screen.getByTestId('session-thread')).getAllByTestId('proposal-card'),
    ).toHaveLength(1);
  });
});

describe('TargetChat — the composer', () => {
  const STORED: AttachmentWire = {
    id: '00000000-0000-4000-8000-0000000000d1',
    customerId: CUSTOMER,
    filename: 'trace.log',
    contentType: 'text/plain',
    bytes: 9,
    createdAt: T0,
  };

  it('a file pasted into the composer is uploaded and goes with the next message', async () => {
    const user = userEvent.setup();
    const fetch = vi.fn((_input: string | URL, _init: RequestInit = {}) =>
      Promise.resolve(Response.json({ data: STORED }, { status: 201 })),
    );
    vi.stubGlobal('fetch', fetch);
    const chat = chatOf([]);
    renderChat(chat);
    const input = screen.getByTestId('composer-input');
    fireEvent.paste(input, {
      clipboardData: {
        files: [new File(['log-bytes'], 'trace.log', { type: 'text/plain' })],
        types: ['Files'],
        getData: () => '',
      },
    });
    await waitFor(() => {
      expect(screen.getByRole('list', { name: 'Attachments' }).textContent).toContain('trace.log');
    });
    expect(new URL(String(fetch.mock.calls[0]?.[0])).searchParams.get('customerId')).toBe(CUSTOMER);

    await user.type(input, 'see the log{Enter}');
    expect(chat.send).toHaveBeenCalledWith('see the log', [STORED.id]);
    await waitFor(() => {
      expect(screen.queryByRole('list', { name: 'Attachments' })).toBeNull();
    });
  });

  it('keeps the draft while a message is on its way, and shows those words until echoed', async () => {
    const user = userEvent.setup();
    const onItsWay = {
      ...event({ kind: 'owner.text', actor: 'owner', text: 'the picker repeats', clientId: 'l-1' }),
      id: 'l-1',
      seq: 0,
    };
    const chat = chatOf([onItsWay], { sending: true });
    const view = renderChat(chat);
    const pending = screen.getByTestId('owner-message');
    expect(pending.textContent).toContain('the picker repeats');
    expect(pending.querySelector('[data-unconfirmed="true"]')).not.toBeNull();

    await user.type(screen.getByTestId('composer-input'), 'more{Enter}');
    expect(chat.send).not.toHaveBeenCalled();
    expect(screen.getByTestId<HTMLTextAreaElement>('composer-input').value).toBe('more');

    // Echoed: the transcript's row, under the same localId, is the only one.
    view.rerender(
      <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
        <TargetChat
          chat={chatOf([
            event({
              kind: 'owner.text',
              actor: 'owner',
              text: 'the picker repeats',
              clientId: 'l-1',
            }),
          ])}
          placement="dock"
        />
      </BrowserApiProvider>,
    );
    const rows = screen.getAllByTestId('owner-message');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.querySelector('[data-unconfirmed="true"]')).toBeNull();
  });

  it('a message not sent stays, with Retry', async () => {
    const user = userEvent.setup();
    const onItsWay = {
      ...event({ kind: 'owner.text', actor: 'owner', text: 'hello', clientId: 'l-9' }),
      id: 'l-9',
      seq: 0,
    };
    const chat = chatOf([onItsWay]);
    const base = { ...chat.base, failed: new Map([['l-9', 'refused: INVALID_TARGET']]) };
    renderChat({ ...chat, base });
    expect(screen.getByTestId('owner-failed').textContent).toContain('refused: INVALID_TARGET');
    await user.click(screen.getByTestId('owner-retry'));
    expect(base.retry).toHaveBeenCalledWith('l-9');
  });

  it('the status line says what the assistant is doing (02 U3)', () => {
    renderChat(
      chatOf([
        event({ kind: 'owner.text', actor: 'owner', text: 'what is empty?' }),
        event({ kind: 'session.status', actor: 'system', status: 'received' }),
      ]),
    );
    expect(screen.getByTestId('conversation-status').textContent).toContain('Received');
  });

  it('no assistant: says why as the api did, links to Activities, and takes no messages', () => {
    const reason =
      'claude-headless is assigned to target_chat, but it runs headless. A chat needs an agent that runs as a session (auto_session).';
    renderChat(chatOf([], { unavailable: true, unavailableReason: reason }));
    const none = screen.getByTestId('target-chat-none');
    expect(none.textContent).toBe(`${reason} Change it in Activities.`);
    expect(within(none).getByRole('link').getAttribute('href')).toBe('/activities');
    expect(screen.queryByTestId('composer')).toBeNull();
  });

  it('an error shows above the composer', () => {
    renderChat(chatOf([], { error: 'The message was not sent.' }));
    expect(screen.getByRole('alert').textContent).toBe('The message was not sent.');
  });
});

// conversation-windows 2.4: the chat hides its tool calls (`tools: 'hidden'`), so the base shows no
// level control for it.
describe('TargetChat — on the base’s chrome', () => {
  it('has no level control and no tool call even at Verbose; its proposal cards still show', () => {
    localStorage.setItem('rogo.session.detail', 'verbose');
    renderChat(
      chatOf(
        [
          event({ kind: 'owner.text', actor: 'owner', text: 'draft it' }),
          event({
            kind: 'tool.started',
            actor: 'agent',
            refId: 'tool-1',
            toolName: 'Read',
            category: 'read',
            label: 'Read the form',
            input: { formId: 'new' },
          }),
          event({
            kind: 'tool.ended',
            actor: 'agent',
            refId: 'tool-1',
            outcome: 'ok',
            summary: 'ok',
          }),
          proposed(),
          event({ kind: 'agent.text', actor: 'agent', refId: 'a1', text: 'Done.', state: 'done' }),
        ],
        { proposals: [proposalWire(P_OLD, { changes: { title: 'Older idea' } })] },
      ),
    );
    expect(screen.queryByTestId('detail-level')).toBeNull();
    expect(screen.queryByTestId('tool-call')).toBeNull();
    const thread = screen.getByTestId('session-thread');
    const rows = within(thread)
      .getAllByTestId(/^(owner-message|proposal-card|agent-message)$/)
      .map((row) => row.dataset['testid']);
    expect(rows).toEqual(['owner-message', 'proposal-card', 'agent-message']);
    const earlier = screen.getByRole('list', { name: 'Earlier proposals' });
    expect(within(earlier).getAllByTestId('proposal-card')).toHaveLength(1);
  });
});

// conversation-windows 3.4: the purpose's one view, wherever it shows; the pop-out is the base's,
// by `placement`.
describe('TargetChat — by placement', () => {
  const PLACEMENTS = ['dock', 'dialog', 'window'] as const;

  it('docked, in a dialog and in a window shows the same pieces: the proposal, the earlier ones', () => {
    for (const placement of PLACEMENTS) {
      const view = renderChat(
        chatOf([proposed()], {
          proposals: [proposalWire(P_OLD, { changes: { title: 'Older idea' } }), proposalWire(P1)],
        }),
        { placement },
      );
      const thread = screen.getByTestId('session-thread');
      expect(within(thread).getAllByTestId('proposal-card'), placement).toHaveLength(1);
      const earlier = screen.getByRole('list', { name: 'Earlier proposals' });
      expect(earlier.textContent, placement).toContain('Older idea');
      expect(screen.getByTestId('composer'), placement).toBeTruthy();
      view.unmount();
    }
  });

  it('no assistant says so docked, in a dialog and in a window', () => {
    for (const placement of PLACEMENTS) {
      const view = renderChat(chatOf([], { unavailable: true, unavailableReason: null }), {
        placement,
      });
      expect(screen.getByTestId('target-chat-none').textContent, placement).toContain(
        'No assistant is assigned.',
      );
      expect(screen.queryByTestId('composer'), placement).toBeNull();
      view.unmount();
    }
  });

  it('docked, offers ⧉ once the conversation exists and none before; a window offers none', () => {
    const before = chatOf([]);
    const view = renderChat({ ...before, base: { ...before.base, id: null } });
    expect(screen.queryByTestId('conversation-popout')).toBeNull();
    view.unmount();

    for (const placement of ['dock', 'dialog'] as const) {
      const docked = renderChat(chatOf([]), { placement });
      expect(screen.getByTestId('conversation-popout'), placement).toBeTruthy();
      docked.unmount();
    }
    renderChat(chatOf([]), { placement: 'window' });
    expect(screen.queryByTestId('conversation-popout')).toBeNull();
  });

  it('⧉ opens the window from the click; the dock is one line with Bring back while it is out', async () => {
    const user = userEvent.setup();
    const child = { focus: vi.fn(), addEventListener: vi.fn() };
    const open = vi.fn(() => child);
    vi.stubGlobal('open', open);
    renderChat(
      chatOf([event({ kind: 'owner.text', actor: 'owner', text: 'draft it' }), proposed()], {
        proposals: [proposalWire(P_OLD, { changes: { title: 'Older idea' } }), proposalWire(P1)],
      }),
    );
    await user.click(screen.getByTestId('conversation-popout'));
    expect(open).toHaveBeenCalledWith(
      `/conversations/${CHAT}`,
      `rogo-conversation-${CHAT}`,
      expect.stringContaining('popup'),
    );
    const line = screen.getByTestId('conversation-popped-out');
    expect(screen.queryByTestId('session-thread')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Earlier proposals' })).toBeNull();
    expect(screen.queryByTestId('composer')).toBeNull();

    await user.click(within(line).getByRole('button', { name: 'Bring back' }));
    expect(screen.queryByTestId('conversation-popped-out')).toBeNull();
    expect(within(screen.getByTestId('session-thread')).getByTestId('proposal-card')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Earlier proposals' })).toBeTruthy();
    expect(screen.getByTestId('composer')).toBeTruthy();
  });
});
