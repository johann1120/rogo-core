// @vitest-environment jsdom

// The step session's one view (conversation-windows-and-detail-level 3.4), from its conversation id
// alone, on the base conversation:
//
// - it loads its own context: the ticket's (`getTicketContext`), the CR it names (`useCrRead`) for
//   the open ticket's role and deliverable kind, the record's payload and whether the workflow is
//   stuck; docked and in its window it shows the same pieces — the activity line in the base's
//   status line with Resume, the question sets, the verdict — and no level control;
// - a question batch is a QuestionSet in the thread, its answers and its skip sent through the base
//   with the batch's ref, live or parked — no client re-open; a permission ask is answered where it
//   was asked; the activity line is the one live state; the verdict controls stay as they were,
//   over the ticket's own actions (ported from `InteractiveSessionPanel.spec`, 03 3.2 and
//   conversation-windows 2.4);
// - the live state's words, a message to a parked session through the base, and read-only once the
//   conversation closed (ported from `AgentSession.spec`, 03 3.3; its level control is gone: the
//   step's tool calls are the activity line's feed at every level);
// - a step that no longer waits, or whose workflow is stuck, starts nothing and offers no verdict.
//
// `useConversation`, `useTicketActions`, `useCrRead` and the context read are replaced by hand-built
// ones over a REAL projection of the events under test — the view is what is being tested, not the
// socket.

import type { InteractiveTicketContext, SessionEvent } from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { projectSession } from '@/agent-execution/components/agent-session/projection';
import type { SessionApi } from '@/agent-execution/components/agent-session/useSession';
import { ConversationView } from '@/agent-execution/components/conversation/ConversationView';
import {
  type ConversationPlacement,
  conversationViewOf,
} from '@/agent-execution/components/conversation/conversationViews';
import { liveStateOf } from '@/agent-execution/components/conversation/live-state';
import type { ConversationApi } from '@/agent-execution/components/conversation/useConversation';
import type { CrRead } from '@/change-requests/hooks/useCrRead';
import type { CrSnapshot, InteractiveTicketRow } from '@/change-requests/lib/snapshotTypes';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

import type { TicketActions } from './useTicketActions';

let conversation: ConversationApi;
const conversationArgs = vi.fn();
vi.mock('@/agent-execution/components/conversation/useConversation', () => ({
  useConversation: (args: unknown) => {
    conversationArgs(args);
    return conversation;
  },
}));
let ticket: TicketActions;
const ticketArgs = vi.fn();
vi.mock('./useTicketActions', () => ({
  useTicketActions: (args: unknown) => {
    ticketArgs(args);
    return ticket;
  },
}));
let cr: CrRead;
const crReadOf = vi.fn();
vi.mock('@/change-requests/hooks/useCrRead', () => ({
  useCrRead: (crId: string) => {
    crReadOf(crId);
    return cr;
  },
}));
const client = vi.hoisted(() => ({ getTicketContext: vi.fn() }));
vi.mock('../../lib/agentSessionClient', async (original) => ({
  ...(await original<typeof import('../../lib/agentSessionClient')>()),
  getTicketContext: client.getTicketContext,
}));

import { StepSessionView } from './StepSessionView';
import './stepSessionView.registration';

let seq = 0;
function ev(body: Record<string, unknown>): SessionEvent {
  seq += 1;
  return {
    id: `evt-${String(seq)}`,
    seq,
    ticketId: 'ticket-1',
    turnId: 't1',
    ts: `2026-09-28T10:0${String(Math.min(seq, 9))}:00.000Z`,
    ...body,
  } as SessionEvent;
}

// The conversation over these events; `session` overrides the follower's fields (`stopped`,
// `pace`, …), `state` whether it was read open (a pending `auto_session`), closed, or not yet.
function makeConversation(
  events: readonly SessionEvent[],
  over: { session?: Partial<SessionApi>; state?: 'open' | 'closed' | null } = {},
): ConversationApi {
  const projection = projectSession(events);
  const session: SessionApi = {
    projection,
    events,
    started: true,
    connected: true,
    reconnecting: false,
    stopped: false,
    error: null,
    pace: 'idle',
    appendOptimistic: vi.fn(),
    send: vi.fn(() => true),
    answerQuestion: vi.fn(),
    answerQuestions: vi.fn(),
    answerPermission: vi.fn(),
    interrupt: vi.fn(),
    ...over.session,
  };
  return {
    id: 'ticket-1',
    sessionKey: 'ticket-1',
    state: over.state === undefined ? 'open' : over.state,
    session,
    projection,
    liveState: liveStateOf(projection, session.pace, true, { roleName: 'solution architect' }),
    failed: new Map(),
    error: null,
    send: vi.fn(() => Promise.resolve(true)),
    answer: vi.fn(() => Promise.resolve(true)),
    retry: vi.fn(() => Promise.resolve(true)),
  };
}

function makeTicket(over: Partial<TicketActions> = {}): TicketActions {
  return {
    started: true,
    busy: false,
    error: null,
    start: vi.fn(() => Promise.resolve()),
    submit: vi.fn(() => Promise.resolve()),
    cancel: vi.fn(() => Promise.resolve()),
    ...over,
  };
}

type Role = 'designer' | 'reviewer';

function contextOf(role: Role): InteractiveTicketContext {
  return {
    id: 'ticket-1',
    changeRequestId: 'cr-1',
    crNumber: 7,
    activityType: role === 'reviewer' ? 'design_review' : 'solution_architect',
    activityRecordId: 'rec-1',
    status: 'pending',
  };
}

// What the CR says of the step: its ticket open (or not), the record's payload, the workflow.
interface CrGiven {
  readonly role?: Role;
  readonly listed?: boolean;
  readonly deliverableKind?: InteractiveTicketRow['deliverableKind'];
  readonly payload?: boolean;
  readonly stuck?: boolean;
  readonly read?: boolean;
}

function snapshotOf({
  role = 'designer',
  listed = true,
  deliverableKind = 'structured',
  payload = true,
  stuck = false,
}: CrGiven): CrSnapshot {
  const row = {
    id: 'ticket-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: contextOf(role).activityType,
    deliverableKind,
    activityRole: role,
    kind: 'auto_session',
    status: 'pending',
    crNumber: 7,
    branch: 'feature/cr-7-demo',
    priorComments: [],
    deepLink: null,
  } satisfies InteractiveTicketRow;
  return {
    changeRequest: { id: 'cr-1' },
    openTickets: listed ? [row] : [],
    crActivityRecords: [
      {
        id: 'rec-1',
        activityType: row.activityType,
        outputData: payload ? { submitted: { decision: 'approved' } } : { waitingFor: 'ticket' },
      },
    ],
    health: stuck ? { stuck: true } : null,
  } as unknown as CrSnapshot;
}

// The view over these events, with a started ticket, the step's ticket open on the CR, and the
// record's payload in, unless told otherwise.
function given(
  events: readonly SessionEvent[],
  over: {
    session?: Partial<SessionApi>;
    state?: 'open' | 'closed' | null;
    ticket?: Partial<TicketActions>;
    cr?: CrGiven;
  } = {},
): void {
  conversation = makeConversation(events, over);
  ticket = makeTicket(over.ticket);
  const crGiven = over.cr ?? {};
  cr = {
    snapshot: crGiven.read === false ? null : snapshotOf(crGiven),
    error: null,
    refetch: vi.fn(),
  };
  client.getTicketContext.mockResolvedValue(contextOf(crGiven.role ?? 'designer'));
}

function withApi(node: ReactNode) {
  return (
    <BrowserApiProvider apiUrl="https://api.test" accessToken="t">
      {node}
    </BrowserApiProvider>
  );
}

// The view docked, as the step's card and the session bar dock it; resolved once its context is.
async function renderPanel(placement: ConversationPlacement = 'dock') {
  const view = render(withApi(<StepSessionView conversationId="ticket-1" placement={placement} />));
  await waitFor(() => {
    expect(screen.queryByText('Loading the session…')).toBeNull();
  });
  return view;
}

// The view through the registry, as the window route and a dock render it.
async function renderRegistered(placement: ConversationPlacement) {
  const view = render(
    withApi(
      <ConversationView
        conversationId="ticket-1"
        purpose="cr_step"
        placement={placement}
        {...(placement === 'window' && { title: 'Step session' })}
      />,
    ),
  );
  await waitFor(() => {
    expect(screen.queryByText('Loading the session…')).toBeNull();
  });
  return view;
}

const BATCH = ev({
  kind: 'agent.questions',
  actor: 'agent',
  refId: 'call-1',
  status: 'asked',
  questions: [
    {
      id: 'q-backfill',
      question: 'Who gets the backfill?',
      context: 'Existing accounts have no history row.',
      location: 'src/accounts/history.ts:40',
      options: [
        { id: 'a', label: 'Only new accounts', detail: 'Nothing to migrate.' },
        { id: 'b', label: 'Backfill everyone', detail: 'A one-off job.' },
      ],
      suggested: 'b',
    },
    {
      id: 'q-license',
      question: 'Which licence?',
      options: [
        { id: 'mit', label: 'MIT' },
        { id: 'apache', label: 'Apache 2' },
      ],
      suggested: 'mit',
    },
  ],
});

const STOPPED_ON_ITS_TURN = (): SessionEvent[] => [
  ev({ kind: 'owner.text', actor: 'owner', text: 'Go on with the design.' }),
  ev({
    kind: 'tool.started',
    actor: 'agent',
    refId: 't1',
    toolName: 'Read',
    category: 'read',
    label: 'Read src/auth/session.ts',
    input: { file_path: 'src/auth/session.ts' },
  }),
  ev({ kind: 'tool.ended', actor: 'agent', refId: 't1', outcome: 'ok', summary: 'export {}' }),
  ev({ kind: 'session.status', actor: 'system', status: 'paused', reason: 'idle timeout' }),
];

const PERMISSION_ASK = (): SessionEvent[] => [
  ev({
    kind: 'permission.requested',
    actor: 'agent',
    refId: 'p1',
    toolName: 'Bash',
    input: { command: 'pnpm test' },
    status: 'pending',
  }),
  ev({
    kind: 'session.status',
    actor: 'system',
    status: 'waiting_owner',
    waitingOn: [{ kind: 'permission', refId: 'p1' }],
  }),
];

const IDLE = (): SessionEvent[] => [
  ev({
    kind: 'agent.text',
    actor: 'agent',
    refId: 'm1',
    text: 'Design is ready.',
    state: 'done',
  }),
  ev({ kind: 'session.status', actor: 'system', status: 'idle' }),
];

beforeEach(() => {
  seq = 0;
  conversationArgs.mockClear();
  ticketArgs.mockClear();
  crReadOf.mockClear();
  client.getTicketContext.mockReset();
  globalThis.localStorage.clear();
});
afterEach(cleanup);

describe('StepSessionView — registered for the step’s conversation', () => {
  it('is cr_step’s one view, its tool calls hidden, under the purpose’s title', () => {
    const registration = conversationViewOf('cr_step');
    expect(registration?.View).toBe(StepSessionView);
    expect(registration?.tools).toBe('hidden');
    expect(registration?.title({} as never)).toBe('Step session');
  });

  it('loads its context from the id: the ticket’s, the CR it names, and its own actions', async () => {
    given([]);
    await renderPanel();
    expect(client.getTicketContext).toHaveBeenCalledWith(
      'https://api.test',
      't',
      'ticket-1',
      expect.any(AbortSignal),
    );
    expect(crReadOf).toHaveBeenCalledWith('cr-1');
    expect(conversationArgs).toHaveBeenCalledWith({
      id: 'ticket-1',
      roleName: 'solution architect',
    });
    expect(ticketArgs).toHaveBeenCalledWith({
      apiUrl: 'https://api.test',
      accessToken: 't',
      crId: 'cr-1',
      ticketId: 'ticket-1',
    });
  });

  it('says so when its context cannot be read', async () => {
    given([]);
    client.getTicketContext.mockRejectedValue(new Error('load the session failed (404)'));
    render(withApi(<StepSessionView conversationId="ticket-1" placement="dock" />));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'The session could not be read: load the session failed (404)',
    );
    expect(ticket.start).not.toHaveBeenCalled();
  });
});

// 3.5: the view docked and in its window shows the same pieces.
describe.each(['dock', 'window'] as const)('StepSessionView — %s', (placement) => {
  it('shows the activity line with Resume in the base’s status line, no level control, and the verdict', async () => {
    globalThis.localStorage.setItem('rogo.session.detail', 'verbose');
    given(STOPPED_ON_ITS_TURN());
    await renderRegistered(placement);

    const panel = screen.getByTestId('interactive-session-panel');
    expect(panel.dataset['placement']).toBe(placement);
    const status = within(panel).getByTestId('conversation-status');
    expect(within(status).getByTestId('activity-line-label').textContent).toBe(
      'Stopped before it finished',
    );
    expect(screen.queryByTestId('detail-level')).toBeNull();
    expect(screen.queryByTestId('tool-call')).toBeNull();
    expect(within(panel).getByTestId('submit-completed')).toBeTruthy();
    // ⧉ is the base's, docked; a window announces itself instead.
    expect(within(panel).queryAllByTestId('conversation-popout')).toHaveLength(
      placement === 'dock' ? 1 : 0,
    );
    await userEvent.click(within(status).getByTestId('activity-line-resume'));
    expect(ticket.start).toHaveBeenCalledTimes(1);
  });

  it('shows a question batch as a QuestionSet and answers it through the base', async () => {
    given([
      BATCH,
      ev({
        kind: 'session.status',
        actor: 'system',
        status: 'waiting_owner',
        waitingOn: [{ kind: 'question', refId: 'call-1' }],
      }),
    ]);
    await renderRegistered(placement);
    const set = within(screen.getByTestId('session-thread')).getByTestId('question-set');
    await userEvent.click(within(set).getByRole('button', { name: 'Use the recommendations' }));
    await userEvent.click(within(set).getByTestId('question-set-send'));
    expect(conversation.answer).toHaveBeenCalledWith('call-1', [
      { questionId: 'q-backfill', optionId: 'b' },
      { questionId: 'q-license', optionId: 'mit' },
    ]);
  });
});

describe('StepSessionView — in its window', () => {
  it('is framed under the registration’s title, and names its CR and activity', async () => {
    given([]);
    await renderRegistered('window');
    const frame = screen.getByTestId('conversation-window');
    expect(within(frame).getByTestId('conversation-window-title').textContent).toBe('Step session');
    const named = within(frame).getByTestId('step-session-cr');
    expect(within(named).getByRole('link', { name: 'CR-7' }).getAttribute('href')).toBe(
      '/delivery?cr=cr-1',
    );
    expect(named.textContent).toContain('solution architect');
  });

  it('docked, it names no CR: the page is the CR’s', async () => {
    given([]);
    await renderPanel('dock');
    expect(screen.queryByTestId('step-session-cr')).toBeNull();
  });
});

describe('StepSessionView — starting', () => {
  it('starts the session once when the step opens', async () => {
    given([], { ticket: { started: false } });
    await renderPanel();
    expect(ticket.start).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('interactive-session-panel').textContent).toContain(
      'Starting the session',
    );
  });

  it('starts nothing, and offers no verdict, on a step that no longer waits', async () => {
    given(STOPPED_ON_ITS_TURN(), { ticket: { started: false }, cr: { listed: false } });
    await renderPanel();
    expect(ticket.start).not.toHaveBeenCalled();
    expect(screen.getByTestId('step-session-closed').textContent).toBe(
      'This step no longer waits for you.',
    );
    expect(screen.queryByTestId('submit-completed')).toBeNull();
    expect(screen.queryByTestId('composer')).toBeNull();
    expect(screen.queryByTestId('activity-line-resume')).toBeNull();
  });

  it('starts nothing while the workflow is stuck, and says why', async () => {
    given([], { ticket: { started: false }, cr: { stuck: true } });
    await renderPanel();
    expect(ticket.start).not.toHaveBeenCalled();
    expect(screen.getByTestId('step-session-stuck').textContent).toContain('The workflow is stuck');
    expect(screen.queryByTestId('submit-completed')).toBeNull();
  });

  it('waits for the CR before it starts (a window reads it first)', async () => {
    given([], { ticket: { started: false }, cr: { read: false } });
    await renderPanel('window');
    expect(ticket.start).not.toHaveBeenCalled();
    expect(screen.queryByTestId('step-session-closed')).toBeNull();
  });
});

describe('StepSessionView — a question batch', () => {
  it('shows the batch as a QuestionSet in the thread and sends it in one call', async () => {
    given([
      ev({ kind: 'agent.text', actor: 'agent', refId: 'm1', text: 'Two things.', state: 'done' }),
      BATCH,
      ev({
        kind: 'session.status',
        actor: 'system',
        status: 'waiting_owner',
        waitingOn: [{ kind: 'question', refId: 'call-1' }],
      }),
    ]);
    await renderPanel();

    expect(screen.getByTestId('activity-line-label').textContent).toBe('Waiting for your answers');
    const thread = screen.getByTestId('session-thread');
    const set = within(thread).getByTestId('question-set');
    expect(set.dataset['state']).toBe('open');
    expect(within(set).getByTestId('question-set-progress').textContent).toBe(
      '2 questions · 0 answered',
    );
    // The context is why it matters; the suggested option is the recommended one, first.
    expect(within(set).getByText('Existing accounts have no history row.')).toBeTruthy();
    const [first] = within(set).getAllByTestId('question-set-question');
    if (first === undefined) throw new Error('no question');
    const firstOptions = within(first).getAllByTestId('question-set-option');
    expect(firstOptions[0]?.textContent).toContain('Backfill everyone');
    expect(firstOptions[0]?.textContent).toContain('Recommended');

    await userEvent.click(within(set).getByRole('radio', { name: /Only new accounts/ }));
    expect(conversation.answer).not.toHaveBeenCalled();
    await userEvent.click(within(set).getByRole('button', { name: 'Use the recommendations' }));
    await userEvent.click(within(set).getByTestId('question-set-send'));

    // One answer for the batch, through the base with its ref; the recommendation is the
    // suggested option.
    expect(conversation.answer).toHaveBeenCalledTimes(1);
    expect(conversation.answer).toHaveBeenCalledWith('call-1', [
      { questionId: 'q-backfill', optionId: 'a' },
      { questionId: 'q-license', optionId: 'mit' },
    ]);
    expect(conversation.session.answerQuestions).not.toHaveBeenCalled();
  });

  it('an answered batch folds to its answers, without a second answer bubble', async () => {
    given([
      BATCH,
      ev({
        kind: 'owner.answer',
        actor: 'owner',
        questionBatchId: 'call-1',
        answers: [
          { questionId: 'q-backfill', optionId: 'b' },
          { questionId: 'q-license', text: 'GPL, sadly' },
        ],
        partial: false,
      }),
      ev({ ...BATCH, id: 'evt-again', status: 'answered' }),
      ev({ kind: 'session.status', actor: 'system', status: 'thinking' }),
    ]);
    await renderPanel();

    const set = screen.getByTestId('question-set');
    expect(set.dataset['state']).toBe('sent');
    const rows = within(set).getAllByTestId('question-set-answer');
    expect(rows[0]?.textContent).toContain('Backfill everyone');
    expect(rows[1]?.textContent).toContain('GPL, sadly');
    expect(screen.queryByTestId('owner-answer')).toBeNull();
    expect(screen.getByTestId('activity-line-label').textContent).toBe('Thinking');
  });

  it('Change after sending tells the agent in a message', async () => {
    given([
      BATCH,
      ev({
        kind: 'owner.answer',
        actor: 'owner',
        questionBatchId: 'call-1',
        answers: [
          { questionId: 'q-backfill', optionId: 'b' },
          { questionId: 'q-license', optionId: 'mit' },
        ],
        partial: false,
      }),
      ev({ ...BATCH, id: 'evt-again', status: 'answered' }),
      ev({ kind: 'session.status', actor: 'system', status: 'idle' }),
    ]);
    await renderPanel();

    await userEvent.click(screen.getByRole('button', { name: 'Change your answer to Q2' }));
    await userEvent.click(screen.getByRole('radio', { name: /Apache 2/ }));
    await userEvent.click(screen.getByTestId('question-set-send-change'));
    expect(conversation.send).toHaveBeenCalledWith(
      'I am changing my answer to "Which licence?": Apache 2',
    );
  });

  // 03 3.2 (intended change): the skip goes through the base — no answers, the reason — and the
  // base answers every open question `Skipped: <reason>`.
  it('Skip ends the wait: the batch skipped through the base, with the message', async () => {
    given([
      BATCH,
      ev({
        kind: 'session.status',
        actor: 'system',
        status: 'waiting_owner',
        waitingOn: [{ kind: 'question', refId: 'call-1' }],
      }),
    ]);
    await renderPanel();

    await userEvent.click(screen.getByRole('button', { name: 'Skip these questions' }));
    await userEvent.type(screen.getByTestId('question-set-skip-text'), 'Use your defaults');
    await userEvent.click(screen.getByTestId('question-set-skip-send'));
    expect(conversation.answer).toHaveBeenCalledWith('call-1', [], 'Use your defaults');
    expect(conversation.session.answerQuestions).not.toHaveBeenCalled();
  });

  // 03 3.2 (intended change): parked or not, the answers go through the base with the batch's
  // ref; the server re-opens the session with them. No client re-open, no message.
  it('parked on an open batch: the answers go through the base with the batch ref', async () => {
    given([
      BATCH,
      ev({ kind: 'session.status', actor: 'system', status: 'paused', reason: 'idle timeout' }),
    ]);
    await renderPanel();

    expect(screen.getByTestId('activity-line-paused').textContent).toBe(
      'Paused, it goes on when you write',
    );
    expect(screen.queryByTestId('activity-line-resume')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Use the recommendations' }));
    await userEvent.click(screen.getByTestId('question-set-send'));
    expect(conversation.answer).toHaveBeenCalledWith('call-1', [
      { questionId: 'q-backfill', optionId: 'b' },
      { questionId: 'q-license', optionId: 'mit' },
    ]);
    expect(ticket.start).not.toHaveBeenCalled();
    expect(conversation.send).not.toHaveBeenCalled();
  });

  // Ported from AgentSession.spec (03 3.3): once the conversation closed it is read-only.
  it('read-only once the conversation closed: no composer, the batch cannot be answered', async () => {
    given([BATCH], { state: 'closed' });
    await renderPanel();
    expect(screen.queryByTestId('composer')).toBeNull();
    const set = screen.getByTestId('question-set');
    for (const radio of within(set).getAllByRole<HTMLInputElement>('radio')) {
      expect(radio.disabled).toBe(true);
    }
    expect(within(set).getByTestId<HTMLButtonElement>('question-set-send').disabled).toBe(true);
    cleanup();
    // Not read yet: read-only until the conversation says it is open.
    given([BATCH], { state: null });
    await renderPanel();
    expect(screen.queryByTestId('composer')).toBeNull();
  });
});

describe('StepSessionView — the activity line', () => {
  it('parked on its own turn offers Resume, which starts the step again', async () => {
    given([
      ev({ kind: 'owner.text', actor: 'owner', text: 'Go on with the design.' }),
      ev({ kind: 'session.status', actor: 'system', status: 'paused', reason: 'idle timeout' }),
    ]);
    await renderPanel();
    await userEvent.click(screen.getByTestId('activity-line-resume'));
    expect(ticket.start).toHaveBeenCalledTimes(1);
  });

  it('names the tool it is running, and keeps tool calls in its feed, not the thread', async () => {
    given(
      [
        ev({
          kind: 'tool.started',
          actor: 'agent',
          refId: 't1',
          toolName: 'Read',
          category: 'read',
          label: 'Read src/auth/session.ts',
        }),
        ev({ kind: 'session.status', actor: 'system', status: 'thinking' }),
      ],
      { session: { pace: 'working' } },
    );
    await renderPanel();
    expect(screen.getByTestId('activity-line-label').textContent).toBe('Read src/auth/session.ts');
    expect(screen.queryByTestId('tool-call')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Show activity' }));
    expect(screen.getByTestId('activity-line-feed').textContent).toContain(
      'Read src/auth/session.ts',
    );
  });

  // Ported from AgentSession.spec (03 3.3): the words are the one live state's, every chat's.
  it('says what it is doing in the live state’s words', async () => {
    given([
      ev({ kind: 'owner.text', actor: 'owner', text: 'Go on.' }),
      ev({ kind: 'session.status', actor: 'system', status: 'received' }),
    ]);
    await renderPanel();
    expect(screen.getByTestId('activity-line-label').textContent).toBe('Received');
    cleanup();

    given([ev({ kind: 'session.status', actor: 'system', status: 'reopening' })]);
    await renderPanel();
    expect(screen.getByTestId('activity-line-label').textContent).toBe(
      'Starting the solution architect again',
    );
  });

  // Ported from AgentSession.spec (03 3.3): parked, the composer stays and says so.
  it('a message to a parked session goes through the base, which re-opens it', async () => {
    given([
      ev({ kind: 'agent.text', actor: 'agent', refId: 'a1', text: 'Done for now.', state: 'done' }),
      ev({ kind: 'session.status', actor: 'system', status: 'paused', reason: 'idle timeout' }),
    ]);
    await renderPanel();
    expect(screen.getByTestId('activity-line-label').textContent).toBe('Waiting for you');
    expect(screen.getByTestId('composer-note').textContent).toBe(
      'Parked. Your next message starts it again.',
    );
    await userEvent.type(screen.getByTestId('composer-input'), 'Pick it up again');
    await userEvent.click(screen.getByTestId('composer-send'));
    expect(conversation.send).toHaveBeenCalledWith('Pick it up again', { priority: 'now' });
    expect(ticket.start).not.toHaveBeenCalled();
  });
});

// conversation-windows 2.4: the view hides its tool calls (`tools: 'hidden'`), and its activity
// line is the slot in the base's status line. (AgentSession.spec's level control is gone with it.)
describe('StepSessionView — on the base’s chrome', () => {
  it('the activity line, with Resume, is in the base’s status line; no level control; the verdict stays', async () => {
    globalThis.localStorage.setItem('rogo.session.detail', 'verbose');
    given(STOPPED_ON_ITS_TURN());
    await renderPanel();

    const status = screen.getByTestId('conversation-status');
    expect(within(status).getByTestId('activity-line-label').textContent).toBe(
      'Stopped before it finished',
    );
    expect(screen.queryByTestId('detail-level')).toBeNull();
    // Verbose is stored, and still the tool call is the feed's, not the thread's.
    expect(screen.queryByTestId('tool-call')).toBeNull();
    await userEvent.click(within(status).getByRole('button', { name: 'Show activity' }));
    expect(within(status).getByTestId('activity-line-feed').textContent).toContain(
      'Read src/auth/session.ts',
    );
    expect(screen.getByTestId('submit-completed')).toBeTruthy();

    await userEvent.click(within(status).getByTestId('activity-line-resume'));
    expect(ticket.start).toHaveBeenCalledTimes(1);
  });
});

describe('StepSessionView — a permission ask', () => {
  it('is asked where it happened, and Approve answers it', async () => {
    given(PERMISSION_ASK());
    await renderPanel();
    expect(screen.getByTestId('activity-line-label').textContent).toBe('Asks to run Bash');
    const ask = within(screen.getByTestId('session-thread')).getByTestId('permission-request');
    expect(ask.textContent).toContain('Bash');
    await userEvent.click(within(ask).getByTestId('permission-allow'));
    expect(conversation.session.answerPermission).toHaveBeenCalledWith('p1', 'allow');
    // Answered here: the ask steps aside for the thread's own row.
    expect(screen.queryByTestId('permission-request')).toBeNull();
    expect(screen.getByTestId('permission-row')).toBeTruthy();
  });

  it('Deny answers it too', async () => {
    given(PERMISSION_ASK());
    await renderPanel();
    await userEvent.click(screen.getByTestId('permission-deny'));
    expect(conversation.session.answerPermission).toHaveBeenCalledWith('p1', 'deny');
  });
});

describe('StepSessionView — the verdict', () => {
  it('a producer marks its work done, and the CR is read again', async () => {
    given(IDLE());
    await renderPanel();
    expect(screen.queryByTestId('submit-rejected')).toBeNull();
    await userEvent.click(screen.getByTestId('submit-completed'));
    expect(ticket.submit).toHaveBeenCalledWith('completed', undefined);
    expect(cr.refetch).toHaveBeenCalledTimes(1);
  });

  it('a reviewer approves — the role is the CR’s word on the ticket', async () => {
    given(IDLE(), { cr: { role: 'reviewer' } });
    await renderPanel();
    await userEvent.click(screen.getByTestId('submit-approved'));
    expect(ticket.submit).toHaveBeenCalledWith('approved', undefined);
    expect(cr.refetch).toHaveBeenCalledTimes(1);
  });

  it('Reject asks for a comment first, then sends it', async () => {
    given(IDLE(), { cr: { role: 'reviewer' } });
    await renderPanel();
    await userEvent.click(screen.getByTestId('submit-rejected'));
    expect(ticket.submit).not.toHaveBeenCalled();
    await userEvent.type(screen.getByTestId('submit-comments'), 'The rollback is missing');
    await userEvent.click(screen.getByTestId('submit-rejected'));
    expect(ticket.submit).toHaveBeenCalledWith('rejected', 'The rollback is missing');
  });

  it('Add a comment goes with the verdict', async () => {
    given(IDLE());
    await renderPanel();
    await userEvent.click(screen.getByTestId('add-comment'));
    await userEvent.type(screen.getByTestId('submit-comments'), 'Looks right');
    await userEvent.click(screen.getByTestId('submit-completed'));
    expect(ticket.submit).toHaveBeenCalledWith('completed', 'Looks right');
  });

  it('waits while the agent is still working', async () => {
    given([ev({ kind: 'session.status', actor: 'system', status: 'thinking' })], {
      session: { pace: 'working' },
    });
    await renderPanel();
    expect(screen.getByTestId<HTMLButtonElement>('submit-completed').disabled).toBe(true);
    expect(screen.getByTestId('interactive-session-panel').textContent).toContain('still working');
  });

  // The words are the one live state's (03 3.2): a re-open names the agent.
  it.each([
    ['received', 'Received'],
    ['reopening', 'Starting the solution architect again'],
  ] as const)('waits through a %s turn too (02 S1), and says so', async (status, label) => {
    given(
      [
        ...IDLE(),
        ev({
          kind: 'deliverable.submitted',
          actor: 'agent',
          deliverableType: 'design',
          version: 1,
        }),
        ev({ kind: 'owner.text', actor: 'owner', text: 'one more thing' }),
        ev({ kind: 'session.status', actor: 'system', status }),
      ],
      { session: { pace: 'working' }, cr: { payload: false } },
    );
    await renderPanel();
    expect(screen.getByTestId<HTMLButtonElement>('submit-completed').disabled).toBe(true);
    expect(screen.getByTestId('activity-line-label').textContent).toBe(label);
  });

  it('a received turn the agent has answered into reads as working, not received', async () => {
    given(
      [
        ev({ kind: 'owner.text', actor: 'owner', text: 'hi' }),
        ev({ kind: 'session.status', actor: 'system', status: 'received' }),
        ev({ kind: 'agent.text', actor: 'agent', refId: 'a1', text: 'Looking.', done: true }),
      ],
      { session: { pace: 'working' } },
    );
    await renderPanel();
    expect(screen.getByTestId('activity-line-label').textContent).toBe('Thinking');
  });

  it('waits for a deliverable, and a deliverable landing in the session unlocks it', async () => {
    given(IDLE(), { cr: { payload: false } });
    const { unmount } = await renderPanel();
    expect(screen.getByTestId<HTMLButtonElement>('submit-completed').disabled).toBe(true);
    expect(cr.refetch).not.toHaveBeenCalled();
    unmount();

    given(
      [
        ...IDLE(),
        ev({
          kind: 'deliverable.submitted',
          actor: 'agent',
          deliverableType: 'design',
          version: 1,
        }),
      ],
      { cr: { payload: false } },
    );
    await renderPanel();
    expect(screen.getByTestId<HTMLButtonElement>('submit-completed').disabled).toBe(false);
    // The record's payload is the CR's: it is read again.
    expect(cr.refetch).toHaveBeenCalled();
  });

  it('the record’s payload, in the CR, unlocks it; a prose step needs none', async () => {
    given(IDLE(), { cr: { payload: true } });
    const { unmount } = await renderPanel();
    expect(screen.getByTestId<HTMLButtonElement>('submit-completed').disabled).toBe(false);
    unmount();

    given(IDLE(), { cr: { payload: false, deliverableKind: 'verdict' } });
    await renderPanel();
    expect(screen.getByTestId<HTMLButtonElement>('submit-completed').disabled).toBe(false);
  });

  it('a failed verdict keeps the step open and shows why', async () => {
    given(IDLE(), {
      ticket: {
        submit: vi.fn(() => Promise.reject(new Error('NO_DELIVERABLE'))),
        error: 'NO_DELIVERABLE',
      },
    });
    await renderPanel();
    await userEvent.click(screen.getByTestId('submit-completed'));
    expect(cr.refetch).not.toHaveBeenCalled();
    expect(screen.getByTestId('interactive-session-panel').textContent).toContain('NO_DELIVERABLE');
  });

  // 03 3.2: a stopped session keeps its composer — the next message goes through the base, which
  // starts it again — and says why in a `<Banner>`, not a hand-drawn box.
  it('a stopped session keeps its composer, sends through the base, and says why in a banner', async () => {
    given(
      [
        ...IDLE(),
        ev({ kind: 'session.status', actor: 'system', status: 'error', reason: 'the model quit' }),
      ],
      { session: { stopped: true } },
    );
    await renderPanel();
    const banner = screen.getByText('Session error: the model quit');
    expect(banner.closest('[data-slot="banner"]')).not.toBeNull();
    expect(screen.getByTestId('composer-note').textContent).toBe('Stopped — the model quit');
    await userEvent.type(screen.getByTestId('composer-input'), 'Try again from the brief');
    await userEvent.click(screen.getByTestId('composer-send'));
    expect(conversation.send).toHaveBeenCalledWith('Try again from the brief', { priority: 'now' });
    expect(ticket.start).not.toHaveBeenCalled();
  });

  it('Cancel session stays reachable', async () => {
    given(IDLE());
    await renderPanel();
    await userEvent.click(screen.getByText('Other actions'));
    await userEvent.click(screen.getByTestId('cancel-session'));
    expect(ticket.cancel).toHaveBeenCalledTimes(1);
  });
});
