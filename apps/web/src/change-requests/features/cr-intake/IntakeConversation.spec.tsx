// @vitest-environment jsdom
// The intake's conversation pane on the base conversation (_plans/mvp-rework/03-move-chats-onto-base.md,
// 1.3; it flips 02's B3 baseline). Pinned:
//
//   - a message goes through the base (`conversation.send`), not intake's route; the person's row
//     shows at once (the follower's optimistic row, seq 0) and once, echoed
//   - what the analyst is doing comes from the live state while it drafts — received, a running
//     tool's label, "Your turn" once its turn ended (never the last tool ever called) — and from
//     the record when the intake waits on the person, is being approved or is over
//   - a parked session mid-draft reads "Paused mid-draft" and offers Resume
//   - while a batch waits, a held message says so in the line
//   - the composer's note covers a submitted proposal; a headless intake has its note and no composer
//   - on the base's chrome (conversation-windows 2.4): the activity line sits in the base's status
//     line, with no level control; tool calls stay out of the thread at every level, its question
//     batches still show, and the answers still show only in their batch
//   - the pop-out by the view's placement (conversation-windows 3.4): on the intake's page the base's
//     ⧉ sits beside the activity line, and while the window has the conversation the pane is the
//     one line with Bring back; in its own window, no ⧉, the batch and the activity line as docked
//
// `ConversationApi` is hand-built over a REAL projection of the events under test, as
// `Conversation.spec.tsx` does — the pane is what is tested, not the socket.

import type { IntakeDetail, IntakeQuestionView, IntakeView, SessionEvent } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { projectSession } from '@/agent-execution/components/agent-session/projection';
import type { SessionApi } from '@/agent-execution/components/agent-session/useSession';
import { liveStateOf } from '@/agent-execution/components/conversation/live-state';
import type { ConversationApi } from '@/agent-execution/components/conversation/useConversation';

import { reworkDetail } from './__fixtures__/rework';
import { activityOf, IntakeConversation, type IntakeConversationProps } from './IntakeConversation';

let seq = 0;
function ev(body: Record<string, unknown>): SessionEvent {
  seq += 1;
  return {
    id: `evt-${String(seq)}`,
    seq,
    ticketId: 'cr-intake:i-1',
    turnId: 't1',
    ts: '2026-09-29T10:50:00.000Z',
    ...body,
  } as SessionEvent;
}

// The person's row on its way, as the follower holds it before the echo.
function pending(text: string, localId: string): SessionEvent {
  return {
    id: localId,
    seq: 0,
    ticketId: 'cr-intake:i-1',
    turnId: 'pending',
    ts: '2026-09-29T10:50:00.000Z',
    kind: 'owner.text',
    actor: 'owner',
    text,
    clientId: localId,
  };
}

function conversationOf(
  events: readonly SessionEvent[],
  over: Partial<ConversationApi> = {},
): ConversationApi {
  const projection = projectSession(events);
  const session = {
    projection,
    events,
    stopped: false,
    reconnecting: false,
    connected: true,
    pace: 'idle',
    error: null,
    answerPermission: vi.fn(),
  } as unknown as SessionApi;
  return {
    id: 'i-1',
    sessionKey: 'cr-intake:i-1',
    state: null,
    session,
    projection,
    liveState: liveStateOf(projection, 'idle', true, { roleName: 'analyst' }),
    failed: new Map(),
    error: null,
    send: vi.fn(() => Promise.resolve(true)),
    answer: vi.fn(() => Promise.resolve(true)),
    retry: vi.fn(() => Promise.resolve(true)),
    ...over,
  };
}

function detailOf(intake: Partial<IntakeView>): IntakeDetail {
  return reworkDetail({}, { mode: 'auto_session', status: 'drafting', ...intake });
}

function renderPane(
  detail: IntakeDetail,
  conversation: ConversationApi,
  over: Partial<IntakeConversationProps> = {},
): IntakeConversationProps {
  const props: IntakeConversationProps = {
    detail,
    conversation,
    hosted: detail.intake.mode === 'auto_session',
    busy: false,
    onSendAnswers: vi.fn(() => Promise.resolve()),
    onSkip: vi.fn(() => Promise.resolve()),
    onChangeAnswer: vi.fn(() => Promise.resolve()),
    onChangesClick: vi.fn(),
    onResume: vi.fn(() => Promise.resolve()),
    placement: 'dock',
    ...over,
  };
  render(<IntakeConversation {...props} />);
  return props;
}

const label = () => screen.getByTestId('activity-line-label').textContent;

beforeEach(() => {
  seq = 0;
  localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe('IntakeConversation on the base conversation (03 1.3)', () => {
  it('Send goes through the base, and the person’s row shows at once, then once echoed', async () => {
    const reading = ev({
      kind: 'agent.text',
      actor: 'agent',
      refId: 'a1',
      text: 'Reading.',
      state: 'done',
    });
    const conversation = conversationOf([reading]);
    renderPane(detailOf({}), conversation);
    await userEvent.type(screen.getByTestId('composer-input'), 'Also the credit notes');
    await userEvent.click(screen.getByTestId('composer-send'));
    expect(conversation.send).toHaveBeenCalledWith('Also the credit notes', { priority: 'now' });
    cleanup();

    // The follower's row on its way (seq 0), then the server's echo under its clientId.
    renderPane(detailOf({}), conversationOf([reading, pending('Also the credit notes', 'l-1')]));
    expect(screen.getByText('Also the credit notes')).toBeTruthy();
    cleanup();
    renderPane(
      detailOf({}),
      conversationOf([
        reading,
        ev({ kind: 'owner.text', actor: 'owner', text: 'Also the credit notes', clientId: 'l-1' }),
        ev({ kind: 'session.status', actor: 'system', status: 'received' }),
      ]),
    );
    expect(screen.getAllByText('Also the credit notes')).toHaveLength(1);
    expect(label()).toBe('Received');
  });

  it('while it drafts the line follows the session: a running tool, then "Your turn" once it ended', () => {
    const started = ev({
      kind: 'tool.started',
      actor: 'agent',
      refId: 'tool-1',
      toolName: 'Read',
      category: 'read',
      label: 'Read src/payments.ts',
    });
    renderPane(detailOf({ status: 'drafting' }), conversationOf([started]));
    expect(label()).toBe('Read src/payments.ts');
    cleanup();
    // The baseline's bug, gone: the last tool ever called no longer reads as working after `idle`.
    renderPane(
      detailOf({ status: 'drafting' }),
      conversationOf([
        started,
        ev({ kind: 'tool.ended', actor: 'agent', refId: 'tool-1', outcome: 'ok' }),
        ev({ kind: 'session.status', actor: 'system', status: 'idle' }),
      ]),
    );
    expect(label()).toBe('Your turn');
    expect(screen.getByTestId('activity-line').dataset['state']).toBe('waiting_for_you');
  });

  // tokens-and-cost-everywhere 5.2: the intake's live amount carries its tokens and, on a plan,
  // the ~ of an estimate.
  it('the line shows the session so far: tokens beside the amount, ~ on a plan', () => {
    renderPane(
      detailOf({ status: 'drafting' }),
      conversationOf([
        ev({
          kind: 'usage.tick',
          actor: 'system',
          scope: 'session',
          inputTokens: 52_000,
          outputTokens: 4100,
          cachedInputTokens: 40_000,
          costUsd: 0.62,
          costEstimatedUsd: 0.62,
        }),
      ]),
    );
    const cost = screen.getByTestId('activity-line-cost');
    expect(cost.textContent).toBe('~$0.62 so far · 56.1k tokens (4.1k out)');
    expect(cost.getAttribute('title')).toContain('52,000 in (40,000 cached) · 4,100 out');
  });

  it('the record decides when the intake waits on the person, is being approved or is over', () => {
    const live = liveStateOf(projectSession([]), 'idle', true);
    expect(activityOf(detailOf({ status: 'asking' }), live, true)).toEqual({
      state: 'waiting_for_you',
      label: 'Waiting for your answers',
    });
    expect(activityOf(detailOf({ status: 'submitted' }), live, true)).toEqual({
      state: 'waiting_for_you',
      label: 'Submitted the proposal. Waiting for you',
    });
    expect(activityOf(detailOf({ status: 'approving' }), live, true)).toEqual({
      state: 'working',
      label: 'Creating the change requests',
    });
    expect(activityOf(detailOf({ status: 'approved' }), live, true)).toEqual({
      state: 'done',
      label: 'Finished',
    });
    // No status from the session yet: the record's words.
    expect(activityOf(detailOf({ status: 'reading' }), live, true)).toEqual({
      state: 'working',
      label: 'Reading the code',
    });
  });

  it('a held message while a batch waits says so in the line', () => {
    const projection = projectSession([
      ev({
        kind: 'agent.questions',
        actor: 'agent',
        refId: 'call-1',
        status: 'asked',
        questions: [{ id: 'Q1', question: 'Where?', options: [{ id: 'a', label: 'Here' }] }],
      }),
      ev({
        kind: 'session.status',
        actor: 'system',
        status: 'waiting_owner',
        waitingOn: [{ kind: 'question', refId: 'call-1' }],
      }),
      ev({
        kind: 'owner.text',
        actor: 'owner',
        text: 'Also on the credit notes',
        held: { reason: 'questions', batchRefId: 'call-1' },
      }),
    ]);
    const live = liveStateOf(projection, 'idle', true);
    expect(activityOf(detailOf({ status: 'asking' }), live, true)).toEqual({
      state: 'waiting_for_you',
      label: 'Your message waits for your answers',
    });
  });

  it('a parked session mid-draft reads "Paused mid-draft" and offers Resume', async () => {
    const conversation = conversationOf([
      ev({ kind: 'session.status', actor: 'system', status: 'paused', reason: 'idle' }),
    ]);
    expect(activityOf(detailOf({ status: 'drafting' }), conversation.liveState, true)).toEqual({
      state: 'your_turn_paused',
      label: 'Paused mid-draft',
    });
    const props = renderPane(detailOf({ status: 'drafting' }), conversation);
    expect(label()).toBe('Paused mid-draft');
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(props.onResume).toHaveBeenCalledTimes(1);
  });

  it('the composer note covers a submitted proposal, said alone', () => {
    renderPane(detailOf({ status: 'submitted' }), conversationOf([]));
    expect(screen.getByTestId('composer-note').textContent).toBe(
      'The proposal is submitted. You can ask about it here and still approve it, until the analyst revises it.',
    );
  });

  it('a headless intake shows the headless note and no composer, and is never paused mid-draft', () => {
    renderPane(detailOf({ mode: 'headless', status: 'drafting' }), conversationOf([]));
    expect(
      screen.getByText(/This intake runs headless: nobody is asked, and it submits on its own/),
    ).toBeTruthy();
    expect(screen.queryByTestId('composer')).toBeNull();
    const paused = conversationOf([
      ev({ kind: 'session.status', actor: 'system', status: 'paused', reason: 'idle' }),
    ]);
    expect(activityOf(detailOf({ mode: 'headless' }), paused.liveState, false).label).not.toBe(
      'Paused mid-draft',
    );
  });

  it('an ended intake has no composer', () => {
    renderPane(detailOf({ status: 'approved' }), conversationOf([]));
    expect(screen.queryByTestId('composer')).toBeNull();
    expect(label()).toBe('Finished');
  });
});

// conversation-windows 2.4: intake hides its tool calls (`tools: 'hidden'`) — they go to the
// activity line's feed — and the base's status line holds that line.
function question(over: Partial<IntakeQuestionView>): IntakeQuestionView {
  return {
    intakeId: 'i-1',
    id: 'Q1',
    batch: 1,
    question: 'Where do refunds post?',
    why: 'The brief names no ledger.',
    affects: [],
    location: null,
    options: [{ id: 'a', label: 'The ledger', detail: '' }],
    answer: null,
    answeredBy: null,
    answeredAt: null,
    history: [],
    callId: null,
    askedAt: '2026-09-29T10:40:00.000Z',
    ...over,
  };
}

// The log while batch 2 waits: batch 1's answer, a tool call, then batch 2.
function askedEvents(): SessionEvent[] {
  return [
    ev({
      kind: 'owner.answer',
      actor: 'owner',
      questionBatchId: 'call-0',
      answers: [{ questionId: 'Q1', optionId: 'a' }],
      partial: false,
    }),
    ev({
      kind: 'tool.started',
      actor: 'agent',
      refId: 'tool-1',
      toolName: 'Read',
      category: 'read',
      label: 'Read src/payments.ts',
      input: { file_path: 'src/payments.ts' },
    }),
    ev({ kind: 'tool.ended', actor: 'agent', refId: 'tool-1', outcome: 'ok', summary: 'ok' }),
    ev({
      kind: 'agent.questions',
      actor: 'agent',
      refId: 'call-1',
      status: 'asked',
      questions: [
        { id: 'Q2', question: 'Which ledger writer?', options: [{ id: 'w', label: 'W' }] },
      ],
    }),
    ev({
      kind: 'session.status',
      actor: 'system',
      status: 'waiting_owner',
      waitingOn: [{ kind: 'question', refId: 'call-1' }],
    }),
  ];
}

describe('IntakeConversation on the base’s chrome (conversation-windows 2.4)', () => {
  it('the activity line sits in the base’s status line, with no level control', () => {
    renderPane(
      detailOf({ status: 'drafting' }),
      conversationOf([
        ev({
          kind: 'tool.started',
          actor: 'agent',
          refId: 'tool-1',
          toolName: 'Read',
          category: 'read',
          label: 'Read src/payments.ts',
        }),
      ]),
    );
    const status = screen.getByTestId('conversation-status');
    expect(within(status).getByTestId('activity-line')).toBeTruthy();
    expect(within(status).getByTestId('activity-line-label').textContent).toBe(
      'Read src/payments.ts',
    );
    expect(screen.queryByTestId('detail-level')).toBeNull();
  });

  it('tool calls stay out of the thread at every level; batches show, answers only in them', () => {
    // Batch 1 was asked before the loaded window (its answer's row is in it, its batch is not);
    // batch 2 waits, in the thread.
    const detail = detailOf({ status: 'asking' });
    const asked = {
      ...detail,
      questions: [
        question({ callId: 'call-0', answer: { optionId: 'a' } }),
        question({
          id: 'Q2',
          batch: 2,
          callId: 'call-1',
          question: 'Which ledger writer?',
          options: [{ id: 'w', label: 'The one writer', detail: '' }],
        }),
      ],
    };
    for (const level of ['verbose', 'normal', 'focus']) {
      seq = 0;
      localStorage.setItem('rogo.session.detail', level);
      renderPane(asked, conversationOf(askedEvents()));
      expect(screen.queryByTestId('detail-level')).toBeNull();
      expect(screen.queryByTestId('tool-call')).toBeNull();
      // Both batches show: the waiting one in its place, the earlier one after the thread.
      expect(screen.getAllByTestId('question-set')).toHaveLength(2);
      expect(
        within(screen.getByTestId('session-thread')).getByTestId('question-set').textContent,
      ).toContain('Which ledger writer?');
      // The answer is in its batch, never a row of its own.
      expect(screen.queryByTestId('owner-answer')).toBeNull();
      cleanup();
    }
  });
});

// conversation-windows 3.4: the base owns the pop-out, by the placement intake's view hands down.
// The intake waits on batch 2, which the thread shows.
function asking(): IntakeDetail {
  return {
    ...detailOf({ status: 'asking' }),
    questions: [
      question({
        id: 'Q2',
        batch: 2,
        callId: 'call-1',
        question: 'Which ledger writer?',
        options: [{ id: 'w', label: 'The one writer', detail: '' }],
      }),
    ],
  };
}

describe('IntakeConversation docked and in its window (conversation-windows 3.4)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('docked: ⧉ beside the activity line; while the window has it, one line with Bring back', async () => {
    const user = userEvent.setup();
    const open = vi.fn(() => ({ focus: vi.fn(), addEventListener: vi.fn() }));
    vi.stubGlobal('open', open);
    renderPane(asking(), conversationOf(askedEvents()));
    const status = screen.getByTestId('conversation-status');
    expect(within(status).getByTestId('activity-line-label').textContent).toBe(
      'Waiting for your answers',
    );
    await user.click(within(status).getByTestId('conversation-popout'));
    expect(open).toHaveBeenCalledWith(
      '/conversations/i-1',
      'rogo-conversation-i-1',
      expect.stringContaining('popup'),
    );
    expect(screen.getByTestId('conversation-popped-out').textContent).toContain('Bring back');
    expect(screen.queryByTestId('question-set')).toBeNull();
    expect(screen.queryByTestId('composer')).toBeNull();
    // The line says what the analyst is doing even while the conversation is out.
    expect(screen.getByTestId('activity-line-label').textContent).toBe('Waiting for your answers');
  });

  it('in its window: no ⧉, and the batch, the activity line and the composer as docked', () => {
    renderPane(asking(), conversationOf(askedEvents()), { placement: 'window' });
    expect(screen.queryByTestId('conversation-popout')).toBeNull();
    expect(screen.queryByTestId('conversation-popped-out')).toBeNull();
    expect(screen.getByTestId('activity-line-label').textContent).toBe('Waiting for your answers');
    expect(
      within(screen.getByTestId('session-thread')).getByTestId('question-set').textContent,
    ).toContain('Which ledger writer?');
    expect(screen.getByTestId('composer')).toBeTruthy();
  });
});

function submit(refId: string, outcome?: 'ok' | 'error', summary?: string): SessionEvent[] {
  return [
    ev({
      kind: 'tool.started',
      actor: 'agent',
      refId,
      toolName: 'mcp__rogo_cr_intake__submit_proposal',
      category: 'exec',
      label: 'submit_proposal',
    }),
    ...(outcome === undefined
      ? []
      : [ev({ kind: 'tool.ended', actor: 'agent', refId, outcome, summary })]),
  ];
}

const thinking = () => ev({ kind: 'session.status', actor: 'system', status: 'thinking' });

describe('IntakeConversation when a submit is refused', () => {
  it('counts earlier refusals outside the event window and explains an empty result', () => {
    renderPane(
      { ...detailOf({ status: 'drafting' }), refusedSubmits: 4 },
      conversationOf([...submit('s4', 'error', ' '), thinking()]),
    );
    expect(label()).toBe('Submit refused 4 times, the analyst is fixing it');
    expect(screen.getByText('No reason was given')).toBeTruthy();
  });

  it('shows stored refusals during a live headless run', () => {
    renderPane(
      {
        ...detailOf({
          mode: 'headless',
          status: 'drafting',
          run: { live: true, state: 'running', lastOutcome: 'none', lastFailure: null },
        }),
        refusedSubmits: 3,
      },
      conversationOf([]),
    );
    expect(label()).toBe('Submit refused 3 times, the analyst is fixing it');
  });

  it('shows each refusal with its reason, and the line counts them', () => {
    const events = [
      ...submit('s1', 'error', 'A cited path does not exist.'),
      ...submit('s2', 'error', 'What the owner needs could not be written.'),
      thinking(),
    ];
    renderPane(detailOf({ status: 'drafting' }), conversationOf(events));
    const rows = screen.getAllByTestId('refused-submit');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('A cited path does not exist.');
    expect(rows[1]?.textContent).toContain('What the owner needs could not be written.');
    expect(label()).toBe('Submit refused 2 times, the analyst is fixing it');
    cleanup();

    const slow = liveStateOf(projectSession(events), 'slow', true);
    renderPane(detailOf({ status: 'drafting' }), conversationOf(events, { liveState: slow }));
    expect(label()).toBe('Submit refused 2 times, the analyst is fixing it');
    cleanup();

    renderPane(detailOf({ status: 'drafting' }), conversationOf([...events, ...submit('s3')]));
    expect(label()).toBe('Submitting the proposal again, refused 2 times so far');
  });

  it('counts from the last accepted submit, and a session that stopped responding still says so', () => {
    const events = [
      ...submit('s1', 'error', 'No.'),
      ...submit('s2', 'ok', 'submitted'),
      thinking(),
    ];
    renderPane(detailOf({ status: 'drafting' }), conversationOf(events));
    expect(screen.getAllByTestId('refused-submit')).toHaveLength(1);
    expect(label()).toBe('Thinking');
    const stalled = liveStateOf(projectSession(events), 'stalled', true);
    expect(activityOf(detailOf({}), stalled, true, 'Submit refused 1 time').label).toBe(
      'Not responding',
    );
  });
});
