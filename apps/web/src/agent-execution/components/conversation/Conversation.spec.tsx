// @vitest-environment jsdom

// `<Conversation>` (02-base-conversation U2) over a conversation the test holds. Pinned: the status
// line says the live state; the base owns its chrome (conversation-windows 2): the status line keeps
// the base's controls with or without a purpose's line in its slot, and the person's one detail
// level filters and lengthens tool rows unless the purpose hides them (`tools: 'hidden'`); the
// thread renders the projection, a purpose's registered event in its place, a purpose's own row
// through `renderItem`, and its own rows `hide` leaves out — never a tool call; the pop-out by
// placement (3.2) — ⧉ docked and in a dialog, opened from the click, none in a window, the docked
// line with Bring back while the window has it, the blocked strip; the slots — `aside`
// beside the thread, `below` under it, `composer` replacing the composer (null: none); a question
// batch is a `QuestionSet` whose answers and skip go to the base's `answer`; a held message says
// why it waits, and the placeholder says the rule while questions are open; a message not sent says
// so with Retry; ⌥/Alt+Enter sends with priority `next` (the server queues it); reconnecting and an
// error are strips.

import type { SessionEvent } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';
import '../pictures/pictureEvents.registration';
import { projectSession } from '../agent-session/projection';
import type { SessionApi } from '../agent-session/useSession';
import { Conversation, type ConversationProps } from './Conversation';
import { HELD_PLACEHOLDER, HELD_ROW_NOTE, liveStateOf } from './live-state';
import { registerPurposeEvent } from './purposeEvents';
import type { ConversationApi } from './useConversation';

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

function conversationOf(
  events: readonly SessionEvent[],
  overrides: Partial<ConversationApi> & { readonly connected?: boolean } = {},
): ConversationApi {
  const projection = projectSession(events);
  const session = {
    projection,
    events,
    stopped: false,
    reconnecting: overrides.connected === false,
    pace: 'idle',
    error: null,
    answerPermission: vi.fn(),
  } as unknown as SessionApi;
  return {
    id: 'c1',
    sessionKey: 'target-chat:c1',
    state: null,
    session,
    projection,
    liveState: liveStateOf(projection, 'idle', overrides.connected !== false),
    failed: new Map(),
    error: null,
    send: vi.fn(() => Promise.resolve(true)),
    answer: vi.fn(() => Promise.resolve(true)),
    retry: vi.fn(() => Promise.resolve(true)),
    ...overrides,
  };
}

function renderView(conversation: ConversationApi, props: Partial<ConversationProps> = {}) {
  return render(
    <Conversation
      conversation={conversation}
      roleName="assistant"
      draftKey="c1"
      placement="dock"
      {...props}
    />,
  );
}

const asked = () =>
  ev({
    actor: 'agent',
    kind: 'agent.questions',
    refId: 'b1',
    status: 'asked',
    questions: [
      {
        id: 'q1',
        question: 'Which customer?',
        options: [
          { id: 'o1', label: 'Acme' },
          { id: 'o2', label: 'Globex' },
        ],
      },
    ],
  });

beforeEach(() => {
  seq = 0;
  localStorage.clear();
});
afterEach(() => {
  cleanup();
});

const region = (label: string) => [
  {
    label: 'Header',
    layout: 'row',
    change: 'changed',
    items: [{ label, type: 'button', change: 'changed' }],
  },
];

describe('Conversation — the status line and the thread', () => {
  it.each(['assist', 'target_chat'])('shows diagrams and comparisons in %s', (purpose) => {
    const picture = (name: string, payload: unknown) =>
      ev({ actor: 'agent', kind: 'purpose.event', purpose, name, payload });
    renderView(
      conversationOf([
        picture('site.diagram', {
          title: 'Intake architecture',
          kind: 'flowchart',
          source: 'flowchart LR\nA --> B',
        }),
        picture('site.comparison', {
          kind: 'wireframe',
          title: 'List controls',
          why: 'Make searching easier',
          surface: 'Work items',
          before: region('Find'),
          after: region('Filter'),
        }),
        picture('site.diagram', {}),
        picture('site.unknown', {}),
      ]),
    );
    expect(screen.getAllByTestId('purpose-event')).toHaveLength(2);
    expect(screen.getByText('Intake architecture')).toBeDefined();
    expect(screen.getByText('Find')).toBeDefined();
    expect(screen.getByText('Filter')).toBeDefined();
  });

  it('loads both Ask pictures for the conversation customer', async () => {
    const customerId = '00000000-0000-4000-8000-000000000001';
    const image = '00000000-0000-4000-8000-000000000002';
    const mockup = '00000000-0000-4000-8000-000000000003';
    const fetch = vi.fn((url: string) =>
      Promise.resolve(
        url.includes(mockup)
          ? new Response('<p>Preview</p>', { headers: { 'content-type': 'text/html' } })
          : new Response('image', { headers: { 'content-type': 'image/png' } }),
      ),
    );
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL() {
          return 'blob:picture';
        }
        static override readonly revokeObjectURL = vi.fn();
      },
    );
    try {
      const conversation = conversationOf(
        [
          ev({
            actor: 'agent',
            kind: 'purpose.event',
            purpose: 'assist',
            name: 'site.image',
            payload: { fileId: image, label: 'Original' },
          }),
          ev({
            actor: 'agent',
            kind: 'purpose.event',
            purpose: 'assist',
            name: 'site.mockup',
            payload: { fileId: mockup, title: 'Proposed' },
          }),
        ],
        { customerId },
      );
      render(
        <BrowserApiProvider apiUrl="http://api.test" accessToken="token">
          <Conversation
            conversation={conversation}
            roleName="assistant"
            draftKey="ask"
            placement="dock"
          />
        </BrowserApiProvider>,
      );
      expect((await screen.findByRole('img', { name: 'Original' })).getAttribute('src')).toBe(
        'blob:picture',
      );
      expect((await screen.findByTitle('Proposed')).getAttribute('sandbox')).toBe('allow-scripts');
      expect(fetch.mock.calls.map(([url]) => url)).toEqual(
        [image, mockup].map(
          (id) => `http://api.test/api/attachments/${id}?customerId=${customerId}`,
        ),
      );
    } finally {
      cleanup();
      vi.unstubAllGlobals();
    }
  });

  it('shows activity totals and lets a reader inspect a change in Ask', async () => {
    const user = userEvent.setup();
    const payload = {
      title: 'Delivery this week',
      since: '2026-12-16T00:00:00Z',
      until: '2026-12-18T00:00:00Z',
      rows: [
        {
          person: 'Rogo',
          at: '2026-12-17T14:00:00Z',
          what: 'Added search',
          size: 'M',
          request: 'REQ-3',
          requestedBy: 'Ada',
        },
      ],
      totals: [{ person: 'Rogo', changes: 2, S: 1, M: 1, L: 0 }],
      cut: 1,
    };
    const event = {
      actor: 'agent',
      kind: 'purpose.event',
      purpose: 'assist',
      name: 'site.activity',
      payload,
    };
    renderView(
      conversationOf([ev(event), ev({ ...event, payload: { ...payload, since: payload.until } })]),
    );
    expect(screen.getAllByTestId('purpose-event')).toHaveLength(1);
    expect(screen.getByText('Delivery this week')).toBeDefined();
    expect(screen.getByRole('rowheader', { name: 'Rogo, 2 changes' })).toBeDefined();
    expect(screen.getByText(/earlier change included/)).toBeDefined();
    const change = screen.getByRole('button', { name: /Added search/ });
    await user.click(change);
    expect(change.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText(/REQ-3 · Requested by Ada/)).toBeDefined();
  });

  it('says the live state', () => {
    renderView(
      conversationOf([
        ev({ actor: 'owner', kind: 'owner.text', text: 'hi' }),
        ev({ actor: 'system', kind: 'session.status', status: 'received' }),
      ]),
    );
    const line = screen.getByTestId('conversation-status');
    expect(line.dataset['state']).toBe('received');
    expect(within(line).getByRole('status').textContent).toBe('Received');
  });

  it("renders a purpose's registered event in its place, and its own rows", () => {
    const undo = registerPurposeEvent<string>('target_chat', 'note', {
      fold: (payload) => (payload as { text: string }).text,
      render: (value, ctx) => <span data-testid="note">{`${ctx.roleName}: ${value}`}</span>,
    });
    try {
      renderView(
        conversationOf([
          ev({ actor: 'owner', kind: 'owner.text', text: 'hi' }),
          ev({
            actor: 'agent',
            kind: 'purpose.event',
            purpose: 'target_chat',
            name: 'note',
            payload: { text: 'saved the draft' },
          }),
          ev({ actor: 'agent', kind: 'agent.text', refId: 'a1', text: 'Done.', state: 'done' }),
          ev({
            actor: 'agent',
            kind: 'tool.started',
            refId: 't1',
            toolName: 'Read',
            category: 'read',
            label: 'Read a.ts',
          }),
        ]),
        {
          tools: 'hidden',
          renderItem: (item) =>
            item.kind === 'agent.text' ? <p data-testid="own-row">{item.text}</p> : undefined,
        },
      );
      expect(screen.getByTestId('note').textContent).toBe('assistant: saved the draft');
      expect(screen.getByTestId('own-row').textContent).toBe('Done.');
      expect(screen.queryByTestId('tool-call')).toBeNull();
    } finally {
      undo();
    }
  });
});

// conversation-windows 2: the base owns the chat's chrome.
const toolRun = () => [
  ev({ actor: 'owner', kind: 'owner.text', text: 'hi' }),
  ev({
    actor: 'agent',
    kind: 'tool.started',
    refId: 't1',
    toolName: 'Read',
    category: 'read',
    label: 'Read a.ts',
    input: { path: 'a.ts' },
  }),
  ev({ actor: 'agent', kind: 'agent.text', refId: 'a1', text: 'Done.', state: 'done' }),
];
const levelButton = (name: string, scope: HTMLElement = document.body) =>
  within(scope).getByRole('button', { name });

describe("Conversation — the base's status line and detail level", () => {
  it("always shows the base's controls, with or without a purpose's line in the slot", () => {
    const { unmount } = renderView(conversationOf(toolRun()));
    expect(
      within(screen.getByTestId('conversation-controls')).getByTestId('detail-level'),
    ).toBeTruthy();
    unmount();

    renderView(conversationOf(toolRun()), {
      statusLine: <div data-testid="own-line">Reading the code</div>,
      actions: <span data-testid="own-action">⧉</span>,
    });
    const line = screen.getByTestId('conversation-status');
    // The purpose's line shows in place of the live-state label; the base's controls stay beside.
    expect(within(line).getByTestId('own-line').textContent).toBe('Reading the code');
    expect(within(line).queryByRole('status')).toBeNull();
    const controls = within(line).getByTestId('conversation-controls');
    expect(within(controls).getByTestId('own-action')).toBeTruthy();
    expect(within(controls).getByTestId('detail-level')).toBeTruthy();
  });

  it("shows the level control with tools 'level' and not with 'hidden'", () => {
    const { unmount } = renderView(conversationOf(toolRun()), { tools: 'level' });
    expect(screen.getByTestId('detail-level')).toBeTruthy();
    unmount();
    renderView(conversationOf(toolRun()), {
      tools: 'hidden',
      statusLine: <div data-testid="own-line">Working</div>,
    });
    expect(screen.queryByTestId('detail-level')).toBeNull();
    expect(screen.getByTestId('own-line')).toBeTruthy();
  });

  it('Focus hides tool rows, Normal shows them as headlines, Verbose at full length', async () => {
    const user = userEvent.setup();
    renderView(conversationOf(toolRun()));
    // Normal by default: one closed line.
    expect(screen.getByTestId('tool-call').querySelector('button')?.ariaExpanded).toBe('false');
    expect(screen.queryByText('IN')).toBeNull();

    await user.click(levelButton('Verbose'));
    expect(screen.getByTestId('tool-call').querySelector('button')?.ariaExpanded).toBe('true');
    expect(screen.getByText('IN')).toBeTruthy();

    await user.click(levelButton('Focus'));
    expect(screen.queryByTestId('tool-call')).toBeNull();
    expect(screen.getByText('Done.')).toBeTruthy();
  });

  it("'hidden' hides tool rows at every level", async () => {
    const user = userEvent.setup();
    // Another chat holds the control; this one hides its tool calls whatever is chosen.
    render(
      <>
        <div data-testid="leveled">
          <Conversation
            conversation={conversationOf([])}
            roleName="assistant"
            draftKey="a"
            placement="dock"
          />
        </div>
        <div data-testid="hidden">
          <Conversation
            conversation={conversationOf(toolRun())}
            roleName="analyst"
            draftKey="b"
            placement="dock"
            tools="hidden"
          />
        </div>
      </>,
    );
    const hidden = screen.getByTestId('hidden');
    for (const level of ['Verbose', 'Normal', 'Focus']) {
      await user.click(levelButton(level, screen.getByTestId('leveled')));
      expect(within(hidden).queryByTestId('tool-call')).toBeNull();
      expect(within(hidden).getByText('Done.')).toBeTruthy();
    }
  });

  it('a choice made in one chat shows in another mounted at the same time', async () => {
    const user = userEvent.setup();
    render(
      <>
        <div data-testid="one">
          <Conversation
            conversation={conversationOf(toolRun())}
            roleName="run"
            draftKey="a"
            placement="dock"
          />
        </div>
        <div data-testid="two">
          <Conversation
            conversation={conversationOf(toolRun())}
            roleName="assistant"
            draftKey="b"
            placement="dock"
          />
        </div>
      </>,
    );
    const one = screen.getByTestId('one');
    const two = screen.getByTestId('two');
    await user.click(levelButton('Focus', one));
    expect(levelButton('Focus', two).getAttribute('aria-pressed')).toBe('true');
    expect(within(two).queryByTestId('tool-call')).toBeNull();
    await user.click(levelButton('Verbose', two));
    expect(levelButton('Verbose', one).getAttribute('aria-pressed')).toBe('true');
    expect(within(one).getByTestId('tool-call')).toBeTruthy();
  });

  it('hide leaves out the purpose’s own rows, never a tool call', () => {
    renderView(conversationOf(toolRun()), {
      hide: (item) => item.kind === 'tool' || item.kind === 'agent.text',
    });
    expect(screen.getByTestId('tool-call')).toBeTruthy();
    expect(screen.queryByText('Done.')).toBeNull();
  });
});

// conversation-windows 3.2: the base owns the pop-out, by placement.
describe('Conversation — the pop-out by placement', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('offers ⧉ docked and in a dialog, and none in a window', () => {
    for (const placement of ['dock', 'dialog'] as const) {
      const { unmount } = renderView(conversationOf([]), { placement });
      expect(screen.getByTestId('conversation-popout')).toBeTruthy();
      unmount();
    }
    renderView(conversationOf([]), { placement: 'window' });
    expect(screen.queryByTestId('conversation-popout')).toBeNull();
    expect(screen.getByTestId('composer')).toBeTruthy();
  });

  it('opens the window from the click, named by the conversation', async () => {
    const user = userEvent.setup();
    const child = { focus: vi.fn(), addEventListener: vi.fn() };
    const open = vi.fn(() => child);
    vi.stubGlobal('open', open);
    renderView(conversationOf([ev({ actor: 'owner', kind: 'owner.text', text: 'hi' })]), {
      placement: 'dock',
      below: <div data-testid="below">earlier</div>,
    });
    await user.click(screen.getByTestId('conversation-popout'));
    expect(open).toHaveBeenCalledWith(
      '/conversations/c1',
      'rogo-conversation-c1',
      expect.stringContaining('popup'),
    );
    // While out: one line with Bring back, in place of the thread, the composer and `below`; the
    // box a view sized for its thread gives way to it.
    const line = screen.getByTestId('conversation-popped-out');
    expect(screen.getByTestId('conversation').dataset['poppedOut']).toBe('true');
    expect(line.textContent).toContain('Open in another window');
    expect(screen.queryByTestId('composer')).toBeNull();
    expect(screen.queryByTestId('below')).toBeNull();
    expect(screen.queryByText('hi')).toBeNull();

    await user.click(within(line).getByRole('button', { name: 'Bring back' }));
    expect(screen.queryByTestId('conversation-popped-out')).toBeNull();
    expect(screen.getByTestId('composer')).toBeTruthy();
    expect(screen.getByTestId('below')).toBeTruthy();
  });

  it('says so when the browser blocks the window, and stays docked', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'open',
      vi.fn(() => null),
    );
    renderView(conversationOf([]), { placement: 'dialog' });
    await user.click(screen.getByTestId('conversation-popout'));
    expect(screen.getByTestId('popout-blocked').textContent).toContain('blocked');
    expect(screen.queryByTestId('conversation-popped-out')).toBeNull();
    expect(screen.getByTestId('composer')).toBeTruthy();
  });

  it('a chat with no conversation yet offers no ⧉', () => {
    renderView(conversationOf([], { id: null }), { placement: 'dock' });
    expect(screen.queryByTestId('conversation-popout')).toBeNull();
  });
});

describe('Conversation — slots', () => {
  it('puts aside beside the thread, below under it', () => {
    renderView(conversationOf([]), {
      aside: <aside data-testid="aside">panel</aside>,
      below: <div data-testid="below">earlier</div>,
    });
    expect(screen.getByTestId('aside').textContent).toBe('panel');
    expect(screen.getByTestId('below').textContent).toBe('earlier');
    expect(screen.getByTestId('composer')).toBeTruthy();
  });

  it('a composer slot replaces the composer; null shows none', () => {
    const { unmount } = renderView(conversationOf([]), {
      composer: <p data-testid="closed-form">Open the form to keep talking.</p>,
    });
    expect(screen.getByTestId('closed-form')).toBeTruthy();
    expect(screen.queryByTestId('composer')).toBeNull();
    unmount();
    renderView(conversationOf([]), { composer: null });
    expect(screen.queryByTestId('composer')).toBeNull();
  });
});

// 12 A4: a person who may only read sees the thread, a line saying so, and no way to write.
describe('Conversation — a reader', () => {
  it('shows "You can read this conversation." in place of the composer; questions locked', () => {
    renderView(
      conversationOf([asked()], {
        access: { read: true, write: false, stepIn: false, tools: {} },
      }),
    );
    expect(screen.getByTestId('conversation-read-only').textContent).toBe(
      'You can read this conversation.',
    );
    expect(screen.queryByTestId('composer')).toBeNull();
    expect(screen.getByTestId('question-set-send')).toHaveProperty('disabled', true);
  });

  it('a writer, or access not read yet, keeps the composer', () => {
    const { unmount } = renderView(
      conversationOf([], { access: { read: true, write: true, stepIn: false, tools: {} } }),
    );
    expect(screen.getByTestId('composer')).toBeTruthy();
    expect(screen.queryByTestId('conversation-read-only')).toBeNull();
    unmount();
    renderView(conversationOf([], { access: null }));
    expect(screen.getByTestId('composer')).toBeTruthy();
  });
});

describe('Conversation — questions, held messages, sending', () => {
  it("a batch is a QuestionSet; its answers go to the base's answer", async () => {
    const user = userEvent.setup();
    const conversation = conversationOf([
      asked(),
      ev({
        actor: 'system',
        kind: 'session.status',
        status: 'waiting_owner',
        waitingOn: [{ kind: 'question', refId: 'b1' }],
      }),
    ]);
    renderView(conversation);
    await user.click(screen.getByText('Globex'));
    await user.click(screen.getByTestId('question-set-send'));
    expect(conversation.answer).toHaveBeenCalledWith('b1', [{ questionId: 'q1', optionId: 'o2' }]);
  });

  it('skipping the batch answers it with nothing, and why', async () => {
    const user = userEvent.setup();
    const conversation = conversationOf([asked()]);
    renderView(conversation);
    await user.click(screen.getByRole('button', { name: 'Skip these questions' }));
    await user.type(screen.getByTestId('question-set-skip-text'), 'not now');
    await user.click(screen.getByTestId('question-set-skip-send'));
    expect(conversation.answer).toHaveBeenCalledWith('b1', [], 'not now');
  });

  it('a held message says why it waits; the placeholder says the rule', () => {
    renderView(
      conversationOf([
        asked(),
        ev({
          actor: 'system',
          kind: 'session.status',
          status: 'waiting_owner',
          waitingOn: [{ kind: 'question', refId: 'b1' }],
        }),
        ev({
          actor: 'owner',
          kind: 'owner.text',
          text: 'also the credit notes',
          held: { reason: 'questions', batchRefId: 'b1' },
        }),
      ]),
    );
    expect(screen.getByTestId('owner-held').textContent).toBe(HELD_ROW_NOTE);
    expect(screen.getByTestId('composer-input').getAttribute('placeholder')).toBe(HELD_PLACEHOLDER);
    expect(screen.getByTestId('conversation-status').dataset['state']).toBe('held');
  });

  it('a message not sent says so, with Retry', async () => {
    const user = userEvent.setup();
    const conversation = conversationOf(
      [
        {
          kind: 'owner.text',
          actor: 'owner',
          id: 'l-1',
          seq: 0,
          ticketId: 'target-chat:c1',
          turnId: 'pending',
          ts: '',
          text: 'hello',
          clientId: 'l-1',
        },
      ],
      { failed: new Map([['l-1', 'echo failed']]) },
    );
    renderView(conversation);
    expect(screen.getByTestId('owner-failed').textContent).toContain('Not sent: echo failed');
    await user.click(screen.getByTestId('owner-retry'));
    expect(conversation.retry).toHaveBeenCalledWith('l-1');
  });

  it('Enter sends now; ⌥/Alt+Enter sends with priority next, no chip', async () => {
    const user = userEvent.setup();
    const conversation = conversationOf([]);
    renderView(conversation);
    await user.type(screen.getByTestId('composer-input'), 'now{Enter}');
    await user.type(screen.getByTestId('composer-input'), 'later');
    await user.keyboard('{Alt>}{Enter}{/Alt}');
    expect(vi.mocked(conversation.send).mock.calls).toEqual([
      ['now', { priority: 'now' }],
      ['later', { priority: 'next' }],
    ]);
    expect(screen.queryByTestId('composer-queue')).toBeNull();
  });

  it('reconnecting and an error are strips', () => {
    renderView(conversationOf([], { connected: false, error: 'Answers not sent: gone' }));
    expect(screen.getByTestId('conversation-reconnecting').dataset['variant']).toBe('strip');
    expect(screen.getByRole('alert').textContent).toBe('Answers not sent: gone');
  });
});
