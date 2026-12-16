// @vitest-environment jsdom
// The run's conversation on a step's card (04-join-any-session, "Watching a headless run";
// _plans/run-thread-as-conversation.md): the thread shows what the log holds in the run's bounded
// box, tool calls as headlines under the person's detail level, folds to its header (kept per
// conversation, opened on a park), and its composer follows the step-in's mode — none while
// nothing can be typed; the level's control is the base's, one in its status line while open and
// none while folded, and the run's toggle and pending bubble stay at every level
// (conversation-windows 2.4); the pop-out is the base's ⧉, docked; while the run asks the person,
// the ask's panel is a row of the thread, the composer talks with the asking session, and a folded
// thread opens (conversation-windows 3.4).

import type { SessionEvent } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { projectSession } from '@/agent-execution/components/agent-session/projection';
import { liveStateOf } from '@/agent-execution/components/conversation/live-state';
import type { ConversationApi } from '@/agent-execution/components/conversation/useConversation';

import { RunThread } from './RunThread';
import type { ComposerMode, StepInConversation } from './useStepInConversation';

const KEY = 'step:conv-1';

function event(seq: number, body: Record<string, unknown>): SessionEvent {
  return {
    id: `e-${String(seq)}`,
    seq,
    ticketId: KEY,
    turnId: 'run-rec-1',
    ts: '2026-10-19T00:00:00.000Z',
    ...body,
  } as SessionEvent;
}

// One finished Read with its input and output — a headline that opens to IN and OUT — and a line.
const EVENTS: SessionEvent[] = [
  event(1, {
    kind: 'tool.started',
    actor: 'agent',
    refId: 'toolu_read',
    toolName: 'Read',
    category: 'read',
    label: 'Read src/a.ts',
    input: { file_path: 'src/a.ts' },
  }),
  event(2, {
    kind: 'tool.ended',
    actor: 'agent',
    refId: 'toolu_read',
    outcome: 'ok',
    summary: 'export const a = 1;',
  }),
  event(3, {
    kind: 'agent.text',
    actor: 'agent',
    refId: 'turn-1',
    text: 'Read it.',
    state: 'done',
  }),
];

function runOf(
  over: Partial<StepInConversation> & { readonly mode?: ComposerMode } = {},
): StepInConversation & { readonly conversationId: string } {
  const projection = projectSession(EVENTS);
  const conversation = {
    id: 'conv-1',
    sessionKey: KEY,
    state: null,
    access: null,
    session: {
      projection,
      events: EVENTS,
      stopped: false,
      reconnecting: false,
      connected: true,
      pace: 'idle',
      error: null,
      answerPermission: vi.fn(),
    },
    projection,
    liveState: liveStateOf(projection, 'idle', true),
    failed: new Map(),
    error: null,
    send: vi.fn(() => Promise.resolve(true)),
    answer: vi.fn(() => Promise.resolve(true)),
    retry: vi.fn(() => Promise.resolve(true)),
  } as unknown as ConversationApi;
  return {
    state: { kind: 'offer' },
    offer: null,
    conversationId: 'conv-1',
    conversation,
    mode: 'read_only',
    outbox: null,
    pending: false,
    copies: [],
    busy: false,
    error: null,
    send: vi.fn(() => true),
    askCopy: vi.fn(),
    withdraw: vi.fn(),
    carryOn: vi.fn(),
    note: vi.fn(() => Promise.resolve()),
    closeCopy: vi.fn(() => Promise.resolve()),
    ...over,
  } as StepInConversation & { readonly conversationId: string };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('RunThread', () => {
  it('shows the logged steps, live, with no composer while nothing can be typed', () => {
    render(<RunThread run={runOf()} roleName="Solution architect" placement="dock" />);
    expect(screen.getByText('Read')).toBeDefined();
    expect(screen.getByText('Read it.')).toBeDefined();
    expect(screen.getByTestId('run-thread').textContent).toContain('Live');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('has a composer that sends through the step-in while the run can be messaged', () => {
    const run = runOf({ mode: 'step_in' });
    render(<RunThread run={run} roleName="Solution architect" placement="dock" />);
    expect(screen.getByTestId('composer-note').textContent).toContain(
      'it stops at its next step and answers',
    );
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'Why?' } });
    fireEvent.click(screen.getByTestId('composer-send'));
    expect(run.send).toHaveBeenCalledWith('Why?');
  });

  // 1.4: the box is bounded, so the thread scrolls inside it (following the bottom is `Thread`'s
  // own, unchanged; jsdom has no layout to assert it on).
  it('sits in the run’s bounded box', () => {
    render(<RunThread run={runOf()} roleName="Solution architect" placement="dock" />);
    const box = screen.getByTestId('run-thread');
    expect(box.className).toContain('max-h-[calc(100cqh-14rem)]');
    expect(box.className).toContain('min-h-64');
  });

  it('shows a tool call as a headline under Normal, opened on click', () => {
    render(<RunThread run={runOf()} roleName="Solution architect" placement="dock" />);
    const headline = screen.getByRole('button', { name: /Read src\/a\.ts/ });
    expect(headline.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('export const a = 1;')).toBeNull();
    fireEvent.click(headline);
    expect(headline.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('export const a = 1;')).toBeDefined();
  });

  // conversation-windows 2.4 (ported): the control moved from the run's header to the base's
  // status line; what each level does to the run's tool calls is unchanged.
  it('opens every tool call under Verbose and leaves them out under Focus, from the base’s status line', () => {
    render(<RunThread run={runOf()} roleName="Solution architect" placement="dock" />);
    const levels = within(
      within(screen.getByTestId('conversation-status')).getByTestId('detail-level'),
    );
    fireEvent.click(levels.getByRole('button', { name: 'Verbose' }));
    expect(screen.getByText('export const a = 1;')).toBeDefined();
    expect(localStorage.getItem('rogo.session.detail')).toBe('verbose');
    fireEvent.click(levels.getByRole('button', { name: 'Focus' }));
    expect(screen.queryByTestId('tool-call')).toBeNull();
    expect(screen.getByText('Read it.')).toBeDefined();
  });

  it('shows the outbox’s message as a pending bubble', () => {
    const projection = projectSession([
      ...EVENTS,
      event(0, {
        kind: 'owner.text',
        actor: 'owner',
        id: 'l-1',
        turnId: 'pending',
        text: 'Why the new table?',
        clientId: 'l-1',
      }),
    ]);
    const run = runOf({
      state: { kind: 'stopping', stepIn: { id: 'si-1' } as never },
      outbox: { text: 'Why the new table?', localId: 'l-1', ts: '2026-10-19T00:00:00.000Z' },
      pending: true,
    });
    render(
      <RunThread
        run={{ ...run, conversation: { ...run.conversation, projection } }}
        roleName="Solution architect"
        placement="dock"
      />,
    );
    const bubble = screen.getByTestId('step-in-outbox');
    expect(bubble.textContent).toContain('Why the new table?');
    expect(bubble.textContent).toContain('Sent when the run stops…');
  });
});

// 2.2: the thread folds to its header, the choice kept per conversation; a park opens it.
describe('RunThread folding', () => {
  it('folds to the header and the latest line, and stays folded across a remount', () => {
    render(<RunThread run={runOf()} roleName="Solution architect" placement="dock" />);
    const toggle = screen.getByTestId('run-thread-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle);
    expect(screen.queryByTestId('session-thread')).toBeNull();
    expect(screen.getByTestId('run-thread-latest').textContent).toBe('Read it.');
    expect(screen.getByTestId('run-thread').className).not.toContain('min-h-64');
    expect(localStorage.getItem('rogo.run.collapsed.conv-1')).toBe('1');

    cleanup();
    render(<RunThread run={runOf()} roleName="Solution architect" placement="dock" />);
    expect(screen.getByTestId('run-thread-latest')).toBeDefined();
    expect(screen.queryByTestId('session-thread')).toBeNull();
    fireEvent.click(screen.getByTestId('run-thread-toggle'));
    expect(screen.getByTestId('session-thread')).toBeDefined();
    expect(localStorage.getItem('rogo.run.collapsed.conv-1')).toBeNull();
  });

  it('opens on its own when the run parks', () => {
    localStorage.setItem('rogo.run.collapsed.conv-1', '1');
    const view = render(<RunThread run={runOf()} roleName="Solution architect" placement="dock" />);
    expect(screen.queryByTestId('session-thread')).toBeNull();
    view.rerender(
      <RunThread
        run={runOf({ state: { kind: 'parked', stepIn: { id: 'si-1' } as never }, mode: 'chat' })}
        roleName="Solution architect"
        placement="dock"
      />,
    );
    expect(screen.getByTestId('session-thread')).toBeDefined();
    expect(localStorage.getItem('rogo.run.collapsed.conv-1')).toBeNull();
  });
});

// conversation-windows 2.4: the level is the base's; the run keeps only what is its own.
function headerOf(): HTMLElement {
  const header = screen.getByTestId('run-thread').querySelector('header');
  if (header === null) throw new Error('no header');
  return header;
}

describe('RunThread on the base’s detail level', () => {
  // conversation-windows 3.4 (ported): the run's header had the host's ⧉ in its actions; the ⧉ is
  // the base's now, in its status line beside the level, and the header keeps only the toggle.
  it('has one level control while open, the base’s in its status line, and none while folded', () => {
    render(<RunThread run={runOf()} roleName="Solution architect" placement="dock" />);
    const [control, ...more] = screen.getAllByTestId('detail-level');
    expect(more).toHaveLength(0);
    const status = within(screen.getByTestId('conversation-status'));
    expect(status.getByTestId('detail-level')).toBe(control);
    expect(status.getByTestId('conversation-popout')).toBeDefined();
    // The run's header keeps its own: the toggle, no second control and no ⧉ of its own.
    expect(within(headerOf()).queryByTestId('detail-level')).toBeNull();
    expect(within(headerOf()).getByTestId('run-thread-toggle')).toBeDefined();
    expect(within(headerOf()).queryByRole('button', { name: 'Open in another window' })).toBeNull();

    fireEvent.click(screen.getByTestId('run-thread-toggle'));
    expect(screen.queryByTestId('detail-level')).toBeNull();
    expect(within(headerOf()).getByTestId('run-thread-toggle')).toBeDefined();
  });

  it('keeps its pending bubble and its toggle at every level', () => {
    const projection = projectSession([
      ...EVENTS,
      event(0, {
        kind: 'owner.text',
        actor: 'owner',
        id: 'l-1',
        turnId: 'pending',
        text: 'Why the new table?',
        clientId: 'l-1',
      }),
    ]);
    const run = runOf({
      state: { kind: 'stopping', stepIn: { id: 'si-1' } as never },
      outbox: { text: 'Why the new table?', localId: 'l-1', ts: '2026-10-19T00:00:00.000Z' },
      pending: true,
    });
    render(
      <RunThread
        run={{ ...run, conversation: { ...run.conversation, projection } }}
        roleName="Solution architect"
        placement="dock"
      />,
    );
    const levels = within(screen.getByTestId('detail-level'));
    for (const level of ['Focus', 'Verbose', 'Normal']) {
      fireEvent.click(levels.getByRole('button', { name: level }));
      expect(screen.getByTestId('step-in-outbox').textContent).toContain(
        'Sent when the run stops…',
      );
      expect(screen.getByTestId('run-thread-toggle').getAttribute('aria-expanded')).toBe('true');
      // Only a tool call is the level's: under Focus the run's Read is gone, the rest stays.
      expect(screen.queryAllByTestId('tool-call')).toHaveLength(level === 'Focus' ? 0 : 1);
    }
  });
});

// conversation-windows 3.4: the run's ask of the person in its thread (05-asking-the-person).
describe('RunThread while the run asks the person', () => {
  it('puts the ask’s panel in the thread, and the composer talks with the asking session', async () => {
    const run = runOf({ mode: 'read_only' });
    render(
      <RunThread
        run={run}
        roleName="Solution architect"
        placement="dock"
        ask={{
          id: 'ask-1',
          at: '2026-01-01T00:00:00.000Z',
          waiting: 'Which retry policy?',
          panel: <div data-testid="person-ask-panel">Which retry policy?</div>,
        }}
      />,
    );
    // A row of the thread, the one scroller — not a panel stacked beside it.
    expect(
      screen.getByTestId('session-thread').contains(screen.getByTestId('person-ask-panel')),
    ).toBe(true);
    // The base's own send, not the step-in's: the server decides whether the ask's chat takes it.
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'Why?' } });
    fireEvent.click(screen.getByTestId('composer-send'));
    await waitFor(() => {
      expect(run.conversation.send).toHaveBeenCalled();
    });
    expect(run.send).not.toHaveBeenCalled();
  });

  it('opens a folded thread, so the ask is never hidden', () => {
    localStorage.setItem('rogo.run.collapsed.conv-1', '1');
    render(
      <RunThread
        run={runOf()}
        roleName="Solution architect"
        placement="dock"
        ask={{
          id: 'ask-1',
          at: '2026-01-01T00:00:00.000Z',
          waiting: 'Which retry policy?',
          panel: <div data-testid="person-ask-panel">Which retry policy?</div>,
        }}
      />,
    );
    expect(screen.getByTestId('run-thread-toggle').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('person-ask-panel')).toBeDefined();
    expect(localStorage.getItem('rogo.run.collapsed.conv-1')).toBeNull();
  });
});
