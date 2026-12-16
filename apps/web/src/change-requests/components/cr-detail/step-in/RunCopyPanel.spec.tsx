// @vitest-environment jsdom
// 04-join-any-session, "Ask a copy": the copy's own conversation (followed under `run-copy:<id>`),
// "Send it a note" while the run runs — sent, then cleared — none once it has ended, and Close; on
// the base itself the copy's chat has the base's level control, and the note and Close still show
// (conversation-windows 2.4). The body of the copy's view (`RunCopyView`, conversation-windows 3.4):
// given the copy's conversation and its placement — ⧉ docked, the window's full height in one; a
// closed copy keeps its thread, read-only, with nothing to send; a failed Close says why.

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { projectSession } from '@/agent-execution/components/agent-session/projection';
import type { SessionApi } from '@/agent-execution/components/agent-session/useSession';
import type { ConversationProps } from '@/agent-execution/components/conversation/Conversation';
import { liveStateOf } from '@/agent-execution/components/conversation/live-state';
import type { ConversationApi } from '@/agent-execution/components/conversation/useConversation';

const followed = vi.hoisted(() => ({ args: [] as unknown[] }));
// The base itself, over a conversation the test holds, for the cases that read its chrome
// (conversation-windows 2.4); a stub that names the role otherwise.
const base = vi.hoisted(() => ({ conversation: null as ConversationApi | null }));
vi.mock('@/agent-execution/components/conversation/useConversation', () => ({
  useConversation: (args: unknown) => {
    followed.args.push(args);
    return base.conversation ?? {};
  },
}));
vi.mock('@/agent-execution/components/conversation/Conversation', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/agent-execution/components/conversation/Conversation')>();
  return {
    Conversation: (props: ConversationProps) =>
      base.conversation === null ? (
        <div data-testid="conversation">{props.roleName}</div>
      ) : (
        <actual.Conversation {...props} />
      ),
  };
});

import { RunCopyPanel } from './RunCopyPanel';

const COPY = 'conv-copy';

// The copy's conversation, quiet: nothing in its thread yet.
function quietCopy(): ConversationApi {
  const projection = projectSession([]);
  const session = {
    projection,
    events: [],
    stopped: false,
    reconnecting: false,
    connected: true,
    pace: 'idle',
    error: null,
    answerPermission: vi.fn(),
  } as unknown as SessionApi;
  return {
    id: 'conv-copy',
    sessionKey: 'run-copy:conv-copy',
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

afterEach(() => {
  cleanup();
  followed.args.length = 0;
  base.conversation = null;
  localStorage.clear();
});

describe('RunCopyPanel', () => {
  it('follows the copy’s own conversation, named as a copy of the run', () => {
    render(
      <RunCopyPanel
        conversationId={COPY}
        placement="dock"
        roleName="Solution architect"
        runRunning
        onNote={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(followed.args[0]).toMatchObject({ id: 'conv-copy', sessionKey: 'run-copy:conv-copy' });
    expect(screen.getByTestId('conversation').textContent).toBe('Copy of the solution architect');
  });

  it('sends a note while the run runs, then clears the box; a failed note says why', async () => {
    const onNote = vi
      .fn<(text: string) => Promise<void>>()
      .mockResolvedValueOnce()
      .mockRejectedValueOnce(new Error('The run has ended: the note has nowhere to go'));
    render(
      <RunCopyPanel
        conversationId={COPY}
        placement="dock"
        roleName="Solution architect"
        runRunning
        onNote={onNote}
        onClose={vi.fn()}
      />,
    );
    const box = screen.getByLabelText('Send the run a note');
    fireEvent.change(box, { target: { value: '  The table already exists.  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send it a note' }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe('Sent.');
    });
    expect(onNote).toHaveBeenCalledWith('The table already exists.');
    expect((box as HTMLTextAreaElement).value).toBe('');

    fireEvent.change(box, { target: { value: 'again' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send it a note' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('nowhere to go');
    });
  });

  it('offers no note once the run has ended; Close closes the copy', () => {
    const onClose = vi.fn(() => Promise.resolve());
    render(
      <RunCopyPanel
        conversationId={COPY}
        placement="dock"
        roleName="Solution architect"
        runRunning={false}
        onNote={vi.fn()}
        onClose={onClose}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Send it a note' })).toBeNull();
    expect(screen.getByTestId('run-copy-ended').textContent).toContain('notes have nowhere to go');
    fireEvent.click(screen.getByRole('button', { name: 'Close the copy' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('on the base, the copy’s chat has the level control; the note and Close still show', () => {
    base.conversation = quietCopy();
    const onClose = vi.fn(() => Promise.resolve());
    render(
      <RunCopyPanel
        conversationId={COPY}
        placement="dock"
        roleName="Solution architect"
        runRunning
        onNote={vi.fn()}
        onClose={onClose}
      />,
    );
    const [control, ...more] = screen.getAllByTestId('detail-level');
    expect(more).toHaveLength(0);
    expect(within(screen.getByTestId('conversation-status')).getByTestId('detail-level')).toBe(
      control,
    );
    expect(screen.getByLabelText('Send the run a note')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send it a note' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close the copy' }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('RunCopyPanel by placement, and closed', () => {
  it('offers ⧉ docked, none in a window, where it fills the window’s height', () => {
    base.conversation = quietCopy();
    const { unmount } = render(
      <RunCopyPanel
        conversationId={COPY}
        roleName="Solution architect"
        runRunning
        placement="dock"
        onNote={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('conversation-popout')).toBeTruthy();
    expect(screen.getByTestId('run-copy-panel').className).not.toContain('flex-1');
    unmount();

    render(
      <RunCopyPanel
        conversationId={COPY}
        roleName="Solution architect"
        runRunning
        placement="window"
        onNote={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('conversation-popout')).toBeNull();
    expect(screen.getByTestId('run-copy-panel').className).toContain('flex-1');
    expect(screen.getByLabelText('Send the run a note')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close the copy' })).toBeTruthy();
  });

  it('a closed copy keeps its thread, read-only, with nothing to send', () => {
    base.conversation = quietCopy();
    render(
      <RunCopyPanel
        conversationId={COPY}
        roleName="Solution architect"
        runRunning
        closed
        placement="window"
        onNote={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('run-copy-panel').textContent).toContain('closed');
    expect(screen.getByTestId('session-thread')).toBeTruthy();
    expect(screen.queryByTestId('composer')).toBeNull();
    expect(screen.queryByLabelText('Send the run a note')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close the copy' })).toBeNull();
  });

  it('a failed Close says why, and the copy stays', async () => {
    render(
      <RunCopyPanel
        conversationId={COPY}
        roleName="Solution architect"
        runRunning
        placement="dock"
        onNote={vi.fn()}
        onClose={() => Promise.reject(new Error('The copy is already closed'))}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Close the copy' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('already closed');
    });
    expect(screen.getByRole('button', { name: 'Close the copy' })).toBeTruthy();
  });
});
