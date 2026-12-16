// @vitest-environment jsdom

// The CR page's session bar (conversation-windows-and-detail-level 3.4): collapsed it mounts
// nothing — no read, no socket; expanded it docks the step session's one view by the ticket's id
// (the conversation's), whose ⧉ is the base's — the bar has none of its own. A `user_session` is
// the developer's own editor: the bar names it and offers VS Code, never a session.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The real view reads its context and joins a socket on mount; what it is given is under test.
vi.mock('@/agent-execution/components/interactive-session/StepSessionView', () => ({
  StepSessionView: ({
    conversationId,
    placement,
  }: {
    readonly conversationId: string;
    readonly placement: string;
  }) => (
    <div
      data-testid="interactive-session-panel"
      data-conversation-id={conversationId}
      data-placement={placement}
    />
  ),
}));

import { SessionPeek } from './SessionPeek';

afterEach(cleanup);

const common = {
  apiUrl: 'https://api.test',
  accessToken: 't',
  crId: 'cr-1',
  roleName: 'solution architect',
};

describe('SessionPeek', () => {
  it('collapsed, mounts no session; expanded, docks the step’s view by the ticket’s id', () => {
    render(<SessionPeek {...common} ticketId="ticket-1" kind="auto_session" />);
    expect(screen.queryByTestId('interactive-session-panel')).toBeNull();
    // The way out is the view's own ⧉ (the base's), not the bar's.
    expect(screen.queryByTestId('session-peek-popout')).toBeNull();

    fireEvent.click(screen.getByTestId('session-peek-toggle'));
    const view = screen.getByTestId('interactive-session-panel');
    expect(view.dataset['conversationId']).toBe('ticket-1');
    expect(view.dataset['placement']).toBe('dock');

    fireEvent.click(screen.getByTestId('session-peek-toggle'));
    expect(screen.queryByTestId('interactive-session-panel')).toBeNull();
  });

  it('a user-session ticket names the editor and opens no session', () => {
    render(<SessionPeek {...common} ticketId="ticket-1" kind="user_session" />);
    expect(screen.getByTestId('session-peek-user-session').textContent).toContain(
      'Worked in your own editor',
    );
    expect(screen.queryByTestId('session-peek-toggle')).toBeNull();
  });

  it('shows nothing without a ticket', () => {
    render(<SessionPeek {...common} ticketId={null} kind={undefined} />);
    expect(screen.queryByTestId('session-peek')).toBeNull();
  });
});
