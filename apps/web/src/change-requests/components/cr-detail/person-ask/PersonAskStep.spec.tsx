// @vitest-environment jsdom
// A run's ask on the step's card (_plans/mvp-rework/05-asking-the-person.md, "Web"): "Talk about
// it" docks the run's one view (`RunView`, conversation-windows 3.4) on the asking session's
// `headless_run` conversation (key `step:<id>`), which reads its context from the conversation and
// shows the ask in its thread — one panel; once the answers are sent from it, the change request
// is read again (the CR page's own read, under which the card moves on); on the base itself the
// chat has the person's detail level once, the base's, and the ask still in its thread
// (conversation-windows 2.4).

import type { PersonAskAnswerItem, PersonAskView } from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { projectSession } from '@/agent-execution/components/agent-session/projection';
import type { SessionApi } from '@/agent-execution/components/agent-session/useSession';
import type { ConversationProps } from '@/agent-execution/components/conversation/Conversation';
import { liveStateOf } from '@/agent-execution/components/conversation/live-state';
import type { ConversationApi } from '@/agent-execution/components/conversation/useConversation';
import { LiveCrSnapshotProvider } from '@/change-requests/hooks/useCrRead';
import { changeRequest, record, snapshot } from '@/shared/lib/__fixtures__/snapshot';

const followed = vi.hoisted(() => ({ args: [] as unknown[] }));
// The base itself, over a conversation the test holds, for the cases that read its chrome
// (conversation-windows 2.4); a stub that shows only `placed` otherwise.
const base = vi.hoisted(() => ({ conversation: null as ConversationApi | null }));
const client = vi.hoisted(() => ({
  asks: [] as PersonAskView[],
  sent: [] as (readonly PersonAskAnswerItem[])[],
}));

vi.mock('@/agent-execution/components/conversation/useConversation', () => ({
  useConversation: (args: unknown) => {
    followed.args.push(args);
    return base.conversation ?? quietRun();
  },
}));
// The asking session's conversation names the run: the change request and the asking record.
vi.mock('@/agent-execution/components/conversation/conversationClient', () => ({
  fetchConversation: (_api: unknown, id: string) =>
    Promise.resolve({
      id,
      purpose: 'headless_run',
      type: null,
      ref: {
        changeRequestId: '00000000-0000-4000-8000-0000000000c1',
        activityRecordId: '00000000-0000-4000-8000-0000000000r1',
      },
      customerId: null,
      openedBy: null,
      state: 'open',
      sessionKey: `step:${id}`,
      live: true,
    }),
  postConversationMessage: () => Promise.resolve('sent'),
}));
// The asking run ended its attempt on the ask: nothing to step into.
vi.mock('@/change-requests/lib/stepInClient', () => ({
  fetchStepInOffer: () =>
    Promise.resolve({
      stepIn: false,
      chat: true,
      copy: false,
      reason: null,
      conversationId: 'conv-1',
    }),
  listStepIns: () => Promise.resolve([]),
  requestStepIn: () => Promise.resolve({}),
  withdrawStepIn: () => Promise.resolve({}),
  carryOn: () => Promise.resolve({}),
  runCopyKey: (id: string) => `run-copy:${id}`,
}));
vi.mock('@/agent-execution/components/conversation/Conversation', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/agent-execution/components/conversation/Conversation')>();
  return {
    Conversation: (props: ConversationProps) =>
      base.conversation === null ? (
        <div data-testid="conversation">
          {props.placed?.map((row) => (
            <div key={row.id}>{row.node}</div>
          ))}
        </div>
      ) : (
        <actual.Conversation {...props} />
      ),
  };
});
vi.mock('./personAskClient', () => ({
  listPersonAsks: () => Promise.resolve(client.asks),
  sendPersonAskAnswers: (
    _api: unknown,
    _crId: string,
    _askId: string,
    answers: readonly PersonAskAnswerItem[],
  ) => {
    client.sent.push(answers);
    client.asks = client.asks.map((a) => ({
      ...a,
      ticketStatus: 'resolved',
      answers: [...answers],
    }));
    return Promise.resolve();
  },
}));

import { PersonAskStep } from './PersonAskStep';

const ASK: PersonAskView = {
  id: '00000000-0000-4000-8000-0000000000a1',
  changeRequestId: '00000000-0000-4000-8000-0000000000c1',
  activityType: 'solution_architect',
  stepKey: 'design--solution_architect/cycle-1',
  activityRecordId: '00000000-0000-4000-8000-0000000000r1',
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
        context: 'The brief says "add a retry".',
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

// The CR page's live snapshot: the asking record, its attempt ended on the ask.
const LIVE = snapshot({
  changeRequest: changeRequest({ id: ASK.changeRequestId, status: 'design' }),
  crActivityRecords: [
    record({
      id: ASK.activityRecordId,
      changeRequestId: ASK.changeRequestId,
      status: 'asked',
      activityType: 'solution_architect',
    }),
  ],
});

// The step's card on the CR page: under the page's live snapshot, read again by `refetchNow`.
function renderStep(onResolved: () => void, refetchNow?: () => void) {
  return render(
    <LiveCrSnapshotProvider snapshot={LIVE} refetchNow={refetchNow ?? vi.fn()}>
      <PersonAskStep
        crId={ASK.changeRequestId}
        ticketId="ticket-1"
        apiUrl="https://api.test"
        accessToken="t"
        onResolved={onResolved}
      />
    </LiveCrSnapshotProvider>,
  );
}

// The asking session's conversation, quiet: nothing in its thread yet.
function quietRun(): ConversationApi {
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
    id: 'conv-1',
    sessionKey: 'step:conv-1',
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
  client.sent.length = 0;
  base.conversation = null;
  localStorage.clear();
});

describe('PersonAskStep', () => {
  // conversation-windows 3.4 (ported): the chat is the run's view, which shows the ask's panel
  // itself and, once the answers are sent from it, reads the change request again (`refetchNow`, the
  // page's own: on the CR page the ticket is then gone and the card moves on). The card no longer
  // folds back to its own panel, and the host's `onResolved` is the page's same read.
  it('“Talk about it” docks the run’s view on the asking session, the ask in its thread', async () => {
    client.asks = [ASK];
    const user = userEvent.setup();
    const onResolved = vi.fn();
    const refetchNow = vi.fn();
    renderStep(onResolved, refetchNow);
    await user.click(await screen.findByTestId('person-ask-talk-button'));

    const chat = screen.getByTestId('person-ask-chat');
    const panel = await within(chat).findByTestId('person-ask-panel');
    expect(chat.querySelector('[data-testid="conversation"]')).not.toBeNull();
    expect(within(chat).getByTestId('run-view').dataset['placement']).toBe('dock');
    expect(followed.args.at(-1)).toMatchObject({ id: 'conv-1', sessionKey: 'step:conv-1' });
    // One panel: the one under the chat's thread, with nothing more to open.
    expect(screen.getAllByTestId('person-ask-panel')).toHaveLength(1);
    expect(screen.queryByTestId('person-ask-talk')).toBeNull();

    // Answered from inside the chat: sent, shown as sent, and the change request read again.
    await user.click(within(panel).getByRole('button', { name: 'Use the recommendations' }));
    await user.click(within(panel).getByTestId('question-set-send'));
    await waitFor(() => {
      expect(refetchNow).toHaveBeenCalled();
    });
    expect(client.sent).toEqual([[{ itemId: 'q1', answer: { useRecommendation: true } }]]);
    expect(screen.getByTestId('question-set').dataset['state']).toBe('sent');
  });

  it('where the session cannot be talked to there is no chat to open, only why', async () => {
    client.asks = [{ ...ASK, chat: { available: false, reason: 'no_session' } }];
    renderStep(vi.fn());
    expect((await screen.findByTestId('person-ask-no-chat')).textContent).toContain(
      'no session to talk to',
    );
    expect(screen.queryByTestId('person-ask-talk-button')).toBeNull();
  });

  it('on the base, the chat has the person’s detail level once, and the ask in its thread', async () => {
    base.conversation = quietRun();
    client.asks = [ASK];
    const user = userEvent.setup();
    renderStep(vi.fn());
    await user.click(await screen.findByTestId('person-ask-talk-button'));

    const chat = screen.getByTestId('person-ask-chat');
    await within(chat).findByTestId('person-ask-panel');
    const [control, ...more] = screen.getAllByTestId('detail-level');
    expect(more).toHaveLength(0);
    expect(
      within(within(chat).getByTestId('conversation-status')).getByTestId('detail-level'),
    ).toBe(control);
    // The ask is still the one panel, in the thread, answerable from there.
    const [panel, ...others] = screen.getAllByTestId('person-ask-panel');
    expect(others).toHaveLength(0);
    if (panel === undefined) throw new Error('no panel');
    expect(within(chat).getByTestId('session-thread').contains(panel)).toBe(true);
    expect(within(panel).getByTestId('question-set-send')).toBeTruthy();
  });
});
