// @vitest-environment jsdom

// `ConversationView` (conversation-windows 3.1–3.3) on a real BroadcastChannel: a registered view
// renders in its placement, an unregistered purpose falls back to the base view, and a window
// frames its view under the title. The case the plan names: once the window has announced itself,
// its own thread and composer are still there — never the docked line — while a dock of the same
// conversation, listening on the same channel, shows the docked line.

import type { SessionEvent } from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { projectSession } from '../agent-session/projection';
import type { SessionApi } from '../agent-session/useSession';
import { Conversation } from './Conversation';
import { ConversationView } from './ConversationView';
import { type ConversationViewProps, registerConversationView } from './conversationViews';
import { liveStateOf } from './live-state';
import type { ConversationApi } from './useConversation';

// The base view's own reads: a conversation the test holds.
const held = vi.hoisted(() => ({ conversation: null as ConversationApi | null }));
vi.mock('./useConversation', () => ({
  useConversation: () => held.conversation,
}));

function conversationOf(id: string, events: readonly SessionEvent[]): ConversationApi {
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
    id,
    sessionKey: `spec:${id}`,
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

const hello = {
  id: 'evt-1',
  seq: 1,
  ticketId: 'spec:w1',
  turnId: 't1',
  ts: '2026-10-30T10:00:00.000Z',
  actor: 'owner',
  kind: 'owner.text',
  text: 'hello from the window',
} satisfies SessionEvent;

// A purpose's registered view, on the real base.
function SpecView({ conversationId, placement }: ConversationViewProps) {
  return (
    <div data-testid={`spec-view-${placement}`}>
      <Conversation
        conversation={conversationOf(conversationId, [hello])}
        roleName="assistant"
        draftKey={conversationId}
        placement={placement}
      />
    </div>
  );
}

const undos: (() => void)[] = [];
afterEach(() => {
  for (const undo of undos.splice(0)) undo();
  held.conversation = null;
  cleanup();
});

describe('ConversationView', () => {
  it('renders the registered view in its placement, framed under the title in a window', () => {
    undos.push(
      registerConversationView('spec_view', {
        View: SpecView,
        title: () => 'Spec',
        tools: 'level',
      }),
    );
    render(
      <ConversationView conversationId="w1" purpose="spec_view" placement="window" title="Spec" />,
    );
    const frame = screen.getByTestId('conversation-window');
    expect(within(frame).getByTestId('conversation-window-title').textContent).toBe('Spec');
    expect(within(frame).getByTestId('spec-view-window')).toBeTruthy();
  });

  it('renders an unregistered purpose as the base view', () => {
    held.conversation = conversationOf('b1', [hello]);
    render(<ConversationView conversationId="b1" purpose="spec_none" placement="dock" />);
    expect(screen.queryByTestId('conversation-window')).toBeNull();
    expect(screen.getByText('hello from the window')).toBeTruthy();
    expect(screen.getByTestId('conversation-popout')).toBeTruthy();
  });

  it('a window that announced itself keeps its thread and composer; the dock shows the line', async () => {
    undos.push(
      registerConversationView('spec_view', {
        View: SpecView,
        title: () => 'Spec',
        tools: 'level',
      }),
    );
    render(
      <>
        <ConversationView conversationId="w1" purpose="spec_view" placement="dock" />
        <ConversationView conversationId="w1" purpose="spec_view" placement="window" />
      </>,
    );
    // The dock hears the window's `popped-out` on the conversation's channel…
    const dock = screen.getByTestId('spec-view-dock');
    await waitFor(() => {
      expect(within(dock).getByTestId('conversation-popped-out')).toBeTruthy();
    });
    // …and the window, which never listens as an opener, does not dock itself.
    const window_ = screen.getByTestId('spec-view-window');
    expect(within(window_).queryByTestId('conversation-popped-out')).toBeNull();
    expect(within(window_).getByText('hello from the window')).toBeTruthy();
    expect(within(window_).getByTestId('composer')).toBeTruthy();
    expect(within(window_).queryByTestId('conversation-popout')).toBeNull();
  });
});
