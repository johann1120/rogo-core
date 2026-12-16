// @vitest-environment jsdom
// The `headless_run` purpose's one view (conversation-windows 3.4, 3.5): from its conversation
// alone — the ref names the change request and the chain's first record — docked on the CR page
// (the page's live snapshot) and in its own window (the CR read every few seconds), the same
// pieces in both: the run's thread, its step-in bar, the person's copies, and the ask's panel
// in the thread while the run asks on this conversation. ⧉ docked, the window announced by the
// base. Ported from `PoppedOutRunThread.spec` (_plans/run-thread-as-conversation.md 4.3): the
// latest steer on the conversation names the current record, and the window follows a park and a
// Continue.

import type { PersonAskView, StepInOffer, StepInWire } from '@rogo/api-schemas';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { projectSession } from '@/agent-execution/components/agent-session/projection';
import { liveStateOf } from '@/agent-execution/components/conversation/live-state';
import type { ConversationApi } from '@/agent-execution/components/conversation/useConversation';
import { CR_READ_REFRESH_MS, LiveCrSnapshotProvider } from '@/change-requests/hooks/useCrRead';
import type { ActivityRecordRow, CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import {
  changeRequest,
  definition,
  gateStep,
  record,
  snapshot,
} from '@/shared/lib/__fixtures__/snapshot';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

const server = vi.hoisted(() => ({
  snapshot: null as unknown as CrSnapshot,
  // The run's conversation's ref.
  ref: null as Record<string, string> | null,
  stepIns: [] as StepInWire[],
  offer: null as StepInOffer | null,
  asks: [] as PersonAskView[],
  answered: [] as { askId: string; answers: unknown }[],
  carried: [] as string[],
  announced: new Set<string>(),
}));

vi.mock('@/change-requests/lib/crClient', () => ({
  fetchCrSnapshot: () => Promise.resolve(server.snapshot),
}));
vi.mock('@/change-requests/lib/stepInClient', () => ({
  fetchStepInOffer: () => Promise.resolve(server.offer),
  listStepIns: () => Promise.resolve(server.stepIns),
  requestStepIn: () => Promise.resolve({ stepInId: 'si-1', conversationId: 'conv-1' }),
  withdrawStepIn: () => Promise.resolve({}),
  carryOn: (_api: unknown, id: string) => {
    server.carried.push(id);
    return Promise.resolve({});
  },
  sendNote: () => Promise.resolve({}),
  closeCopy: () => Promise.resolve({}),
  runCopyKey: (id: string) => `run-copy:${id}`,
}));
vi.mock('@/agent-execution/components/conversation/conversationClient', () => ({
  // The run's conversation names its run; a copy's, its copy.
  fetchConversation: (_api: unknown, id: string) =>
    Promise.resolve({
      id,
      purpose: id === 'conv-copy' ? 'run_copy' : 'headless_run',
      type: null,
      ref:
        id === 'conv-copy'
          ? {
              changeRequestId: 'cr-1',
              activityRecordId: 'rec-1',
              stepInId: 'si-copy',
              runKey: 'step:conv-1',
            }
          : server.ref,
      customerId: null,
      openedBy: null,
      state: 'open',
      sessionKey: id === 'conv-copy' ? 'run-copy:conv-copy' : `step:${id}`,
      live: true,
    }),
  postConversationMessage: () => Promise.resolve('sent'),
}));
vi.mock('../person-ask/personAskClient', () => ({
  listPersonAsks: () => Promise.resolve(server.asks),
  sendPersonAskAnswers: (_api: unknown, _crId: string, askId: string, answers: unknown[]) => {
    server.answered.push({ askId, answers });
    server.asks = server.asks.map((ask) =>
      ask.id === askId
        ? { ...ask, ticketStatus: 'resolved', answers: answers as PersonAskView['answers'] }
        : ask,
    );
    return Promise.resolve({ delivered: true });
  },
}));
// The window's announcement, as the base makes it (the channel itself is `popout.ts`'s).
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
  useConversation: ({ id, sessionKey }: { id: string | null; sessionKey?: string | null }) => {
    const projection = projectSession([]);
    return {
      id,
      sessionKey: sessionKey ?? null,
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

import { currentRecordId, openAskOn, RunView } from './RunView';

const OFFER: StepInOffer = {
  stepIn: true,
  chat: true,
  copy: true,
  reason: null,
  conversationId: 'conv-1',
};

function steer(over: Partial<StepInWire>): StepInWire {
  return {
    id: 'si-1',
    changeRequestId: 'cr-1',
    activityRecordId: 'rec-1',
    stepKey: 'solution_architect',
    phaseId: null,
    mode: 'steer',
    requestedBy: 'person-1',
    conversationId: 'conv-1',
    outcome: 'stopped',
    requestedAt: '2026-10-27T00:00:00.000Z',
    stoppedAt: null,
    endedAt: null,
    stopWaitMs: null,
    carryOnMessage: null,
    carriedOnBy: null,
    carriedOnAt: null,
    carryOnRecordId: null,
    carryOnResumed: null,
    ...over,
  };
}

// The person's open copy of the run, its own conversation.
const COPY = steer({ id: 'si-copy', mode: 'copy', outcome: 'open', conversationId: 'conv-copy' });

const ASK: PersonAskView = {
  id: '00000000-0000-4000-8000-0000000000a1',
  changeRequestId: 'cr-1',
  activityType: 'solution_architect',
  stepKey: 'design--solution_architect/cycle-1',
  activityRecordId: 'rec-1',
  state: 'asked',
  ticketId: 'ticket-1',
  ticketStatus: 'pending',
  items: [
    {
      item: {
        kind: 'question',
        id: 'q1',
        question: 'Which retry policy should the write path use?',
        why: 'The brief names none.',
        affects: ['design.retries'],
        options: [
          { id: 'a', label: 'Exponential', detail: 'Back off', recommended: true, reason: 'Safer' },
          { id: 'b', label: 'Fixed', detail: 'Every second' },
        ],
      },
      mark: 'ask',
    },
  ],
  judge: { status: 'judged', tries: 1, verdicts: [] },
  answers: null,
  answeredBy: null,
  answeredAt: null,
  createdAt: '2026-10-19T09:00:00.000Z',
  chat: { available: true, conversationId: 'conv-1' },
};

function snapshotWith(
  crStatus: string,
  records: Partial<ActivityRecordRow>[],
  over: Partial<CrSnapshot> = {},
): CrSnapshot {
  return snapshot({
    changeRequest: changeRequest({ id: 'cr-1', status: crStatus as never }),
    crActivityRecords: records.map((r) => record({ activityType: 'solution_architect', ...r })),
    ...over,
  });
}

// Docked on the CR page: the page's live snapshot.
function Docked({
  live,
  refetchNow,
}: {
  readonly live: CrSnapshot;
  readonly refetchNow?: () => void;
}) {
  return (
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <LiveCrSnapshotProvider snapshot={live} refetchNow={refetchNow ?? vi.fn()}>
        <RunView conversationId="conv-1" placement="dock" />
      </LiveCrSnapshotProvider>
    </BrowserApiProvider>
  );
}

// In its own window: the change request read (`server.snapshot`) every few seconds.
function InWindow() {
  return (
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <RunView conversationId="conv-1" placement="window" />
    </BrowserApiProvider>
  );
}

beforeEach(() => {
  server.ref = { changeRequestId: 'cr-1', activityRecordId: 'rec-1' };
  server.stepIns = [];
  server.offer = OFFER;
  server.asks = [];
  server.answered = [];
  server.carried = [];
  server.announced.clear();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});

describe('currentRecordId', () => {
  it('is the chain’s first record until a steer on this conversation names another', () => {
    expect(currentRecordId([], 'conv-1', 'rec-1')).toBe('rec-1');
    // Another conversation's steer, or a copy, says nothing of this run.
    expect(
      currentRecordId(
        [steer({ conversationId: 'conv-2', activityRecordId: 'rec-9' }), steer({ mode: 'copy' })],
        'conv-1',
        'rec-1',
      ),
    ).toBe('rec-1');
  });

  it('follows a successor attempt by its conversation: the carry-on’s record, else the stopped one', () => {
    const first = steer({ activityRecordId: 'rec-1', carryOnRecordId: 'rec-2' });
    expect(currentRecordId([first], 'conv-1', 'rec-1')).toBe('rec-2');
    const second = steer({ id: 'si-2', activityRecordId: 'rec-2', carryOnRecordId: null });
    expect(currentRecordId([first, second], 'conv-1', 'rec-1')).toBe('rec-2');
  });
});

describe('openAskOn', () => {
  it('is the ask on this conversation still waiting for its answer, and none other', () => {
    expect(openAskOn([ASK], 'conv-1')).toBe(ASK);
    expect(openAskOn([ASK], 'conv-2')).toBeNull();
    expect(openAskOn([{ ...ASK, ticketStatus: 'resolved' }], 'conv-1')).toBeNull();
    expect(openAskOn([{ ...ASK, answers: [] }], 'conv-1')).toBeNull();
    expect(
      openAskOn([{ ...ASK, chat: { available: false, reason: 'no_session' } }], 'conv-1'),
    ).toBeNull();
  });
});

// What a placement shows, by the pieces the run's view is made of.
async function piecesShown(): Promise<Record<string, number>> {
  const view = await screen.findByTestId('run-view');
  await within(view).findByTestId('run-copy-panel');
  const thread = within(view).getByTestId('run-thread');
  return {
    thread: within(view).queryAllByTestId('run-thread').length,
    toggle: within(thread).queryAllByTestId('run-thread-toggle').length,
    level: within(thread).queryAllByTestId('detail-level').length,
    composer: within(thread).queryAllByTestId('composer-input').length,
    bar: within(view).queryAllByTestId('step-in-bar').length,
    askCopy: within(view).queryAllByRole('button', { name: 'Ask a copy' }).length,
    copies: within(view).queryAllByTestId('run-copy-panel').length,
  };
}

describe('RunView — docked and in a window', () => {
  it('shows the same pieces: the run’s thread, its step-in bar and the person’s copies', async () => {
    const live = snapshotWith('design', [{ id: 'rec-1', status: 'in_progress' }]);
    server.snapshot = live;
    server.stepIns = [COPY];

    const { unmount } = render(<Docked live={live} />);
    const docked = await piecesShown();
    expect(docked).toEqual({
      thread: 1,
      toggle: 1,
      level: 1,
      composer: 1,
      bar: 1,
      askCopy: 1,
      copies: 1,
    });
    expect(screen.getByTestId('run-view').dataset['placement']).toBe('dock');
    // Docked: the run's ⧉ is the base's, in its thread; the copy is docked too, with its own.
    expect(
      within(screen.getByTestId('run-thread')).getByTestId('conversation-popout'),
    ).toBeDefined();
    expect(
      within(screen.getByTestId('run-copy-panel')).getByTestId('conversation-popout'),
    ).toBeDefined();
    expect(server.announced.size).toBe(0);
    unmount();

    render(<InWindow />);
    expect(await piecesShown()).toEqual(docked);
    expect(screen.getByTestId('run-view').dataset['placement']).toBe('window');
    // In a window: no ⧉ on the run, the window announced, the thread at the window's full height.
    expect(
      within(screen.getByTestId('run-thread')).queryByTestId('conversation-popout'),
    ).toBeNull();
    expect([...server.announced]).toEqual(['conv-1']);
    expect(screen.getByTestId('run-thread').className).toContain('flex-1');
    expect(screen.getByTestId('run-view').className).toContain('flex-1');
  });

  it('in a window, follows a park and a Continue while open', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    server.snapshot = snapshotWith('design', [{ id: 'rec-1', status: 'in_progress' }]);
    render(<InWindow />);
    expect(await screen.findByTestId('run-view')).toBeDefined();
    expect(server.announced.has('conv-1')).toBe(true);
    expect((await screen.findByTestId('run-thread')).className).toContain('flex-1');
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();

    // The run stops and the change request parks on it: read again, Continue shows.
    server.stepIns = [steer({})];
    server.snapshot = snapshotWith('stepped_in', [{ id: 'rec-1', status: 'stepped_in' }]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CR_READ_REFRESH_MS);
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    await waitFor(() => {
      expect(server.carried).toEqual(['si-1']);
    });

    // Carried on: the successor record runs, found by the conversation.
    server.stepIns = [steer({ outcome: 'carried_on', carryOnRecordId: 'rec-2' })];
    server.snapshot = snapshotWith('design', [
      { id: 'rec-1', status: 'stepped_in' },
      { id: 'rec-2', status: 'in_progress' },
    ]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CR_READ_REFRESH_MS);
    });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    });
    expect(screen.getByTestId('composer-input')).toBeDefined();
  });

  it('parked in a review gate: Continue says the round’s reviewers run first', async () => {
    const gated = snapshot({
      changeRequest: changeRequest({ id: 'cr-1', status: 'stepped_in' }),
      workflowDefinition: definition([gateStep()]),
      crActivityRecords: [
        record({
          id: 'rec-1',
          status: 'stepped_in',
          activityType: 'design_review',
          inputData: { parameters: { cycle: 1 } },
        }),
      ],
    });
    server.stepIns = [steer({})];
    render(<Docked live={gated} />);
    expect(
      await screen.findByText(
        'The step runs again from where it stopped, after the round’s reviewers.',
      ),
    ).toBeDefined();
  });
});

describe('RunView — the run’s ask of the person', () => {
  it('docked, the ask’s panel is a row of the thread; answered from it, the change request is read again', async () => {
    const asked = snapshotWith('design', [{ id: 'rec-1', status: 'asked' }]);
    server.asks = [ASK];
    const refetchNow = vi.fn();
    const user = userEvent.setup();
    render(<Docked live={asked} refetchNow={refetchNow} />);

    const panel = await screen.findByTestId('person-ask-panel');
    const thread = screen.getByTestId('run-thread');
    expect(thread.contains(panel)).toBe(true);
    expect(within(thread).getByTestId('session-thread').contains(panel)).toBe(true);
    // Talking about it: the composer is on the asking session; nothing more to open from here.
    expect(within(thread).getByTestId('composer-input')).toBeDefined();
    expect(screen.queryByTestId('person-ask-talk')).toBeNull();
    // The run's attempt has ended on its ask: nothing to step into.
    expect(screen.queryByTestId('step-in-bar')).toBeNull();

    await user.click(within(panel).getByRole('button', { name: 'Use the recommendations' }));
    await user.click(within(panel).getByTestId('question-set-send'));
    await waitFor(() => {
      expect(refetchNow).toHaveBeenCalled();
    });
    expect(server.answered).toEqual([
      { askId: ASK.id, answers: [{ itemId: 'q1', answer: { useRecommendation: true } }] },
    ]);
    expect(screen.getByTestId('question-set').dataset['state']).toBe('sent');
  });

  it('in a window, the same panel under the same thread', async () => {
    server.snapshot = snapshotWith('design', [{ id: 'rec-1', status: 'asked' }]);
    server.asks = [ASK];
    render(<InWindow />);
    const panel = await screen.findByTestId('person-ask-panel');
    expect(screen.getByTestId('run-thread').contains(panel)).toBe(true);
    expect(within(screen.getByTestId('run-thread')).getByTestId('composer-input')).toBeDefined();
    expect(screen.getAllByTestId('person-ask-panel')).toHaveLength(1);
  });

  it('shows no panel for an ask on another conversation, or one already answered', async () => {
    const asked = snapshotWith('design', [{ id: 'rec-1', status: 'asked' }]);
    server.asks = [
      { ...ASK, chat: { available: true, conversationId: 'conv-2' } },
      { ...ASK, id: '00000000-0000-4000-8000-0000000000a2', ticketStatus: 'resolved' },
    ];
    render(<Docked live={asked} />);
    expect(await screen.findByTestId('run-thread')).toBeDefined();
    await waitFor(() => {
      expect(screen.queryByTestId('person-ask-panel')).toBeNull();
    });
    expect(screen.queryByTestId('composer-input')).toBeNull();
  });
});

describe('RunView — what it cannot show', () => {
  it('says so when the conversation names no run', async () => {
    server.ref = { changeRequestId: 'cr-1' };
    render(<Docked live={snapshotWith('design', [])} />);
    expect(await screen.findByText('This conversation names no run.')).toBeDefined();
    expect(screen.queryByTestId('run-thread')).toBeNull();
  });

  it('says so when the run is no longer part of its change request', async () => {
    render(<Docked live={snapshotWith('design', [{ id: 'rec-other', status: 'success' }])} />);
    expect(
      await screen.findByText('This run is no longer part of its change request.'),
    ).toBeDefined();
    expect(screen.queryByTestId('run-thread')).toBeNull();
  });
});
