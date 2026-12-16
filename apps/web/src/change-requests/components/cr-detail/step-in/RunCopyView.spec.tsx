// @vitest-environment jsdom
// The `run_copy` purpose's one view (conversation-windows 3.4, 3.5): from its conversation alone —
// the ref names the change request, the record it copies and its step-in — docked (under the CR
// page's live snapshot) and in its own window (the CR read every few seconds), the same pieces in
// both: the copy's thread, the note and Close. ⧉ docked, the window announced by the base. A note
// and Close go to the copy's step-in; a closed copy leaves the card, and its window keeps the
// thread, read-only.

import type { StepInWire } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { projectSession } from '@/agent-execution/components/agent-session/projection';
import { liveStateOf } from '@/agent-execution/components/conversation/live-state';
import type { ConversationApi } from '@/agent-execution/components/conversation/useConversation';
import { LiveCrSnapshotProvider } from '@/change-requests/hooks/useCrRead';
import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import { changeRequest, record, snapshot } from '@/shared/lib/__fixtures__/snapshot';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

const server = vi.hoisted(() => ({
  snapshot: null as unknown as CrSnapshot,
  ref: null as Record<string, string> | null,
  stepIns: [] as StepInWire[],
  notes: [] as { id: string; text: string }[],
  closed: [] as string[],
  followed: [] as unknown[],
  announced: new Set<string>(),
}));

vi.mock('@/change-requests/lib/crClient', () => ({
  fetchCrSnapshot: () => Promise.resolve(server.snapshot),
}));
vi.mock('@/change-requests/lib/stepInClient', () => ({
  listStepIns: () => Promise.resolve(server.stepIns),
  sendNote: (_api: unknown, id: string, text: string) => {
    server.notes.push({ id, text });
    return Promise.resolve({});
  },
  closeCopy: (_api: unknown, id: string) => {
    server.closed.push(id);
    server.stepIns = server.stepIns.map((s) => (s.id === id ? { ...s, outcome: 'closed' } : s));
    return Promise.resolve({});
  },
  runCopyKey: (id: string) => `run-copy:${id}`,
}));
vi.mock('@/agent-execution/components/conversation/conversationClient', () => ({
  fetchConversation: (_api: unknown, id: string) =>
    Promise.resolve({
      id,
      purpose: 'run_copy',
      type: null,
      ref: server.ref,
      customerId: null,
      openedBy: null,
      state: 'open',
      sessionKey: `run-copy:${id}`,
      live: true,
    }),
}));
// The window's announcement, as the base makes it.
vi.mock('@/agent-execution/components/agent-session/popout', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/agent-execution/components/agent-session/popout')>();
  return {
    ...actual,
    usePopOutWindow: (id: string | null) => {
      if (id !== null) server.announced.add(id);
    },
  };
});
vi.mock('@/agent-execution/components/conversation/useConversation', () => ({
  useConversation: (args: { id: string | null; sessionKey?: string | null }) => {
    server.followed.push(args);
    const projection = projectSession([]);
    return {
      id: args.id,
      sessionKey: args.sessionKey ?? null,
      state: null,
      access: null,
      session: {
        projection,
        events: [],
        stopped: false,
        reconnecting: false,
        connected: true,
        pace: 'idle',
        error: null,
        answerPermission: vi.fn(),
      } as unknown as ConversationApi['session'],
      projection,
      liveState: liveStateOf(projection, 'idle', true),
      failed: new Map(),
      error: null,
      send: () => Promise.resolve(true),
      answer: () => Promise.resolve(true),
      retry: () => Promise.resolve(true),
    } satisfies ConversationApi;
  },
}));

import { RunCopyView } from './RunCopyView';

const COPY: StepInWire = {
  id: 'si-copy',
  changeRequestId: 'cr-1',
  activityRecordId: 'rec-1',
  stepKey: 'solution_architect',
  phaseId: null,
  mode: 'copy',
  requestedBy: 'person-1',
  conversationId: 'conv-copy',
  outcome: 'open',
  requestedAt: '2026-10-27T00:00:00.000Z',
  stoppedAt: null,
  endedAt: null,
  stopWaitMs: null,
  carryOnMessage: null,
  carriedOnBy: null,
  carriedOnAt: null,
  carryOnRecordId: null,
  carryOnResumed: null,
};

function snapshotWith(recordStatus: string): CrSnapshot {
  return snapshot({
    changeRequest: changeRequest({ id: 'cr-1', status: 'design' }),
    crActivityRecords: [
      record({ id: 'rec-1', status: recordStatus, activityType: 'solution_architect' }),
    ],
  });
}

// Docked on the CR page: the page's live snapshot.
function Docked({ live }: { readonly live: CrSnapshot }) {
  return (
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <LiveCrSnapshotProvider snapshot={live} refetchNow={vi.fn()}>
        <RunCopyView conversationId="conv-copy" placement="dock" />
      </LiveCrSnapshotProvider>
    </BrowserApiProvider>
  );
}

// In its own window: the change request read (`server.snapshot`).
function InWindow() {
  return (
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <RunCopyView conversationId="conv-copy" placement="window" />
    </BrowserApiProvider>
  );
}

beforeEach(() => {
  server.ref = {
    changeRequestId: 'cr-1',
    activityRecordId: 'rec-1',
    stepInId: 'si-copy',
    runKey: 'step:conv-1',
  };
  server.stepIns = [COPY];
  server.notes = [];
  server.closed = [];
  server.followed = [];
  server.announced.clear();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

// What a placement shows, by the pieces the copy's view is made of.
async function piecesShown(): Promise<Record<string, number>> {
  const view = await screen.findByTestId('run-copy-view');
  return {
    panel: within(view).queryAllByTestId('run-copy-panel').length,
    thread: within(view).queryAllByTestId('session-thread').length,
    composer: within(view).queryAllByTestId('composer-input').length,
    level: within(view).queryAllByTestId('detail-level').length,
    note: within(view).queryAllByLabelText('Send the run a note').length,
    close: within(view).queryAllByRole('button', { name: 'Close the copy' }).length,
  };
}

describe('RunCopyView — docked and in a window', () => {
  it('shows the same pieces: the copy’s thread, the note and Close', async () => {
    const live = snapshotWith('in_progress');
    server.snapshot = live;
    const { unmount } = render(<Docked live={live} />);
    const docked = await piecesShown();
    expect(docked).toEqual({ panel: 1, thread: 1, composer: 1, level: 1, note: 1, close: 1 });
    expect(screen.getByTestId('conversation-popout')).toBeDefined();
    expect(server.announced.size).toBe(0);
    unmount();

    render(<InWindow />);
    expect(await piecesShown()).toEqual(docked);
    expect(screen.queryByTestId('conversation-popout')).toBeNull();
    expect([...server.announced]).toEqual(['conv-copy']);
    expect(screen.getByTestId('run-copy-view').className).toContain('flex-1');
  });

  it('follows the copy’s own conversation, named after the run it copies', async () => {
    render(<Docked live={snapshotWith('in_progress')} />);
    await screen.findByTestId('run-copy-panel');
    expect(server.followed.at(-1)).toMatchObject({
      id: 'conv-copy',
      sessionKey: 'run-copy:conv-copy',
      roleName: 'copy of the solution architect',
    });
  });
});

describe('RunCopyView — the note and Close', () => {
  it('sends a note to the copy’s step-in while the run runs', async () => {
    render(<Docked live={snapshotWith('in_progress')} />);
    const box = await screen.findByLabelText('Send the run a note');
    fireEvent.change(box, { target: { value: 'The table already exists.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send it a note' }));
    await waitFor(() => {
      expect(server.notes).toEqual([{ id: 'si-copy', text: 'The table already exists.' }]);
    });
  });

  it('offers no note once the run has ended, read from the change request', async () => {
    render(<Docked live={snapshotWith('success')} />);
    expect((await screen.findByTestId('run-copy-ended')).textContent).toContain(
      'notes have nowhere to go',
    );
    expect(screen.queryByLabelText('Send the run a note')).toBeNull();
  });

  it('Close closes the copy’s step-in, and the copy leaves the card', async () => {
    render(<Docked live={snapshotWith('in_progress')} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Close the copy' }));
    await waitFor(() => {
      expect(screen.queryByTestId('run-copy-view')).toBeNull();
    });
    expect(server.closed).toEqual(['si-copy']);
  });

  it('in a window, a closed copy keeps its thread, read-only', async () => {
    server.snapshot = snapshotWith('in_progress');
    server.stepIns = [{ ...COPY, outcome: 'closed' }];
    render(<InWindow />);
    const view = await screen.findByTestId('run-copy-view');
    expect(within(view).getByTestId('run-copy-panel').textContent).toContain('closed');
    expect(within(view).getByTestId('session-thread')).toBeDefined();
    expect(within(view).queryByTestId('composer-input')).toBeNull();
    expect(within(view).queryByRole('button', { name: 'Close the copy' })).toBeNull();
  });
});

describe('RunCopyView — what it cannot show', () => {
  it('says so when the conversation names no copy', async () => {
    server.ref = { changeRequestId: 'cr-1', activityRecordId: 'rec-1' };
    render(<Docked live={snapshotWith('in_progress')} />);
    expect(await screen.findByText('This conversation names no copy of a run.')).toBeDefined();
    expect(screen.queryByTestId('run-copy-panel')).toBeNull();
  });
});
