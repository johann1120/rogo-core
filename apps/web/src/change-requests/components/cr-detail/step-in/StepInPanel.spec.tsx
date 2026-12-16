// @vitest-environment jsdom
// _plans/run-thread-as-conversation.md, Phase 3: one conversation on a running headless step. Typing
// steps in and the message waits in an outbox (a pending bubble) until the run has stopped and the
// change request is parked on it; it is then posted once, under its own id; Continue carries the
// run on with the composer's draft. Withdraw puts the message back into the box; a refusal that
// passes is tried again on a timer, a final one offers the message as the carry-on message; a reload
// posts the outbox under the same id. The composer follows the state (the plan's 3.1 table).
//
// conversation-windows 3.4: the panel finds the run's conversation by one read of the offer and
// docks the run's view on it (`RunView`), which loads the rest from the conversation — its ref, the
// change request (the CR page's live snapshot, as here), the step-ins; a run that keeps no thread
// says so. The pop-out is the base's ⧉ in the run's thread: while out, the thread is one line with
// Bring back.

import type { SessionEvent, StepInOffer, StepInWire } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { projectSession } from '@/agent-execution/components/agent-session/projection';
import { liveStateOf } from '@/agent-execution/components/conversation/live-state';
import type {
  ConversationApi,
  SendOptions,
} from '@/agent-execution/components/conversation/useConversation';
import { LiveCrSnapshotProvider } from '@/change-requests/hooks/useCrRead';
import { changeRequest, record, snapshot } from '@/shared/lib/__fixtures__/snapshot';
import { BrowserApiError } from '@/shared/lib/browserApi';

const server = vi.hoisted(() => ({
  offer: null as StepInOffer | null,
  stepIns: [] as StepInWire[],
  events: [] as SessionEvent[],
  posted: [] as { id: string; text: string; localId: string | undefined }[],
  // What the next posts answer: a refusal to throw, or nothing (taken).
  refusals: [] as Error[],
  requested: [] as string[],
  withdrawn: [] as string[],
  carried: [] as { id: string; message: string }[],
}));

vi.mock('../../../lib/stepInClient', () => ({
  fetchStepInOffer: () => Promise.resolve(server.offer),
  listStepIns: () => Promise.resolve(server.stepIns),
  requestStepIn: (_api: unknown, _crId: string, _recordId: string, mode: string) => {
    server.requested.push(mode);
    // The run is asked to stop: the step-in is pending when the panel reads again.
    if (mode === 'steer') server.stepIns = [steer('pending')];
    return Promise.resolve({ stepInId: 'si-1', conversationId: 'conv-1' });
  },
  withdrawStepIn: (_api: unknown, id: string) => {
    server.withdrawn.push(id);
    return Promise.resolve({});
  },
  carryOn: (_api: unknown, id: string, message: string) => {
    server.carried.push({ id, message });
    return Promise.resolve({});
  },
  sendNote: () => Promise.resolve({}),
  closeCopy: () => Promise.resolve({}),
  runCopyKey: (id: string) => `run-copy:${id}`,
}));

vi.mock('@/agent-execution/components/conversation/conversationClient', () => ({
  // The run's conversation: its ref names the change request and the chain's first record.
  fetchConversation: (_api: unknown, id: string) =>
    Promise.resolve({
      id,
      purpose: 'headless_run',
      type: null,
      ref: { changeRequestId: 'cr-1', activityRecordId: 'rec-1' },
      customerId: null,
      openedBy: null,
      state: 'open',
      sessionKey: `step:${id}`,
      live: true,
    }),
  postConversationMessage: (
    _api: unknown,
    id: string,
    body: { text: string; localId?: string },
  ) => {
    server.posted.push({ id, text: body.text, localId: body.localId });
    const refusal = server.refusals.shift();
    return refusal === undefined ? Promise.resolve('sent') : Promise.reject(refusal);
  },
}));

// No ask of the person on the change request.
vi.mock('../person-ask/personAskClient', () => ({
  listPersonAsks: () => Promise.resolve([]),
  sendPersonAskAnswers: () => Promise.resolve({ delivered: true }),
}));

// The conversation the test holds: the transcript is `server.events`; `send` runs the purpose's
// `deliver` as the base does.
const sent = vi.hoisted(() => ({ calls: [] as { text: string; opts: SendOptions }[] }));
vi.mock('@/agent-execution/components/conversation/useConversation', () => ({
  useConversation: ({ id }: { id: string | null }): ConversationApi => {
    const projection = projectSession(server.events);
    return {
      id,
      sessionKey: id === null ? null : `step:${id}`,
      state: null,
      access: null,
      session: {
        projection,
        events: server.events,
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
      send: (text: string, opts: SendOptions = {}) => {
        sent.calls.push({ text, opts });
        return opts.deliver === undefined
          ? Promise.resolve(true)
          : opts.deliver({ text, localId: opts.localId ?? 'l-base' });
      },
      answer: () => Promise.resolve(true),
      retry: () => Promise.resolve(true),
    };
  },
}));

import { StepInPanel } from './StepInPanel';
import { composerModeOf, outboxKey } from './useStepInConversation';

const OFFER: StepInOffer = {
  stepIn: true,
  chat: true,
  copy: true,
  reason: null,
  conversationId: 'conv-1',
};

function steer(outcome: StepInWire['outcome']): StepInWire {
  return {
    id: 'si-1',
    changeRequestId: 'cr-1',
    activityRecordId: 'rec-1',
    stepKey: 'solution_architect',
    phaseId: null,
    mode: 'steer',
    requestedBy: 'person-1',
    conversationId: 'conv-1',
    outcome,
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
}

// The change request and the run's record, as the CR page's live snapshot has them.
interface Case {
  readonly crStatus: string;
  readonly recordStatus: string;
}

function props(over: Partial<Case> = {}): Case {
  return { crStatus: 'design', recordStatus: 'in_progress', ...over };
}

// The run has stopped and the change request is parked on it.
function parked(over: Partial<Case> = {}): Case {
  server.stepIns = [steer('stopped')];
  return props({ crStatus: 'stepped_in', recordStatus: 'stepped_in', ...over });
}

// The panel on the run's card, under the CR page's live snapshot (`useCrRead` reads it).
function Panel({ crStatus, recordStatus }: Case) {
  const live = snapshot({
    changeRequest: changeRequest({ id: 'cr-1', status: crStatus as never }),
    crActivityRecords: [
      record({ id: 'rec-1', status: recordStatus, activityType: 'solution_architect' }),
    ],
  });
  return (
    <LiveCrSnapshotProvider snapshot={live} refetchNow={vi.fn()}>
      <StepInPanel crId="cr-1" recordId="rec-1" apiUrl="http://api.test" accessToken="t" />
    </LiveCrSnapshotProvider>
  );
}

beforeEach(() => {
  server.offer = OFFER;
  server.stepIns = [];
  server.events = [];
  server.posted = [];
  server.refusals = [];
  server.requested = [];
  server.withdrawn = [];
  server.carried = [];
  sent.calls = [];
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});

async function typeAndSend(text: string): Promise<void> {
  const box = await screen.findByTestId('composer-input');
  await userEvent.type(box, `${text}{Enter}`);
}

function outbox(): { text: string; localId: string; refused?: string } | null {
  const raw = localStorage.getItem(outboxKey('conv-1'));
  return raw === null ? null : (JSON.parse(raw) as { text: string; localId: string });
}

describe('StepInPanel — one conversation', () => {
  it('typing steps in; the message waits as a pending bubble, is posted once on park, and Continue carries on', async () => {
    const view = render(<Panel {...props()} />);
    expect(await screen.findByTestId('composer-note')).toHaveProperty(
      'textContent',
      expect.stringContaining('it stops at its next step and answers') as string,
    );
    // No Step in button: typing is the step-in.
    expect(screen.queryByRole('button', { name: 'Step in' })).toBeNull();
    await typeAndSend('What are you unsure about?');
    await waitFor(() => {
      expect(server.requested).toEqual(['steer']);
    });
    const waiting = outbox();
    expect(waiting?.text).toBe('What are you unsure about?');
    expect(waiting?.localId).toMatch(/^l-/);

    // Stopping: the pending bubble, read-only, Withdraw in the row; nothing posted yet.
    expect(await screen.findByText('Stopping after the current tool call…')).toBeDefined();
    const bubble = await screen.findByTestId('step-in-outbox');
    expect(bubble.textContent).toContain('What are you unsure about?');
    expect(bubble.textContent).toContain('Sent when the run stops…');
    expect(screen.queryByTestId('composer-input')).toBeNull();
    expect(screen.getByRole('button', { name: 'Withdraw' })).toBeDefined();
    expect(server.posted).toEqual([]);

    // Parked: posted once, under the outbox's id.
    view.rerender(<Panel {...parked()} />);
    await waitFor(() => {
      expect(server.posted).toEqual([
        { id: 'conv-1', text: 'What are you unsure about?', localId: waiting?.localId },
      ]);
    });
    await waitFor(() => {
      expect(outbox()).toBeNull();
    });

    // Continue carries on with what is in the composer.
    const box = await screen.findByTestId('composer-input');
    fireEvent.change(box, { target: { value: 'Use the existing table.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => {
      expect(server.carried).toEqual([{ id: 'si-1', message: 'Use the existing table.' }]);
    });
    expect(server.posted).toHaveLength(1);
  });

  it('Withdraw puts the message back into the box', async () => {
    localStorage.setItem(
      outboxKey('conv-1'),
      JSON.stringify({ text: 'Stop there.', localId: 'l-1', ts: '2026-10-27T00:00:00.000Z' }),
    );
    server.stepIns = [steer('pending')];
    render(<Panel {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Withdraw' }));
    await waitFor(() => {
      expect(server.withdrawn).toEqual(['si-1']);
    });
    await waitFor(() => {
      expect(outbox()).toBeNull();
    });
    expect(localStorage.getItem('rogo.session.draft.conv-1')).toBe('Stop there.');
  });

  it('a reload posts the outbox under the same id; a second window posts the same id', async () => {
    localStorage.setItem(
      outboxKey('conv-1'),
      JSON.stringify({ text: 'Why?', localId: 'l-kept', ts: '2026-10-27T00:00:00.000Z' }),
    );
    // A refusal keeps the entry, so both windows try it.
    server.refusals = [new BrowserApiError('try later', 503, 'UNAVAILABLE')];
    render(
      <>
        <Panel {...parked()} />
        <Panel {...parked()} />
      </>,
    );
    await waitFor(() => {
      expect(server.posted.length).toBeGreaterThanOrEqual(2);
    });
    expect(new Set(server.posted.map((p) => p.localId))).toEqual(new Set(['l-kept']));
  });

  it('a NO_HOLD refusal is tried again on the timer', async () => {
    localStorage.setItem(
      outboxKey('conv-1'),
      JSON.stringify({ text: 'Why?', localId: 'l-1', ts: '2026-10-27T00:00:00.000Z' }),
    );
    server.refusals = [
      new BrowserApiError('You can talk to the run once it has stopped for you', 409, 'NO_HOLD'),
    ];
    render(<Panel {...parked()} />);
    await waitFor(() => {
      expect(server.posted).toHaveLength(1);
    });
    // Still waiting, the bubble back in the thread.
    expect(outbox()?.text).toBe('Why?');
    expect((await screen.findByTestId('step-in-outbox')).textContent).toContain(
      'Sent when the run stops…',
    );
    await waitFor(
      () => {
        expect(server.posted).toHaveLength(2);
      },
      { timeout: 3000 },
    );
    await waitFor(() => {
      expect(outbox()).toBeNull();
    });
  });

  it('a final refusal offers the message as the carry-on message', async () => {
    localStorage.setItem(
      outboxKey('conv-1'),
      JSON.stringify({
        text: 'Use the old table.',
        localId: 'l-1',
        ts: '2026-10-27T00:00:00.000Z',
      }),
    );
    server.refusals = [
      new BrowserApiError('The run left no session to talk to', 409, 'NOT_RESUMABLE'),
    ];
    render(<Panel {...parked()} />);
    const offered = await screen.findByTestId('step-in-carry-on-offer');
    expect(offered.textContent).toContain('Use the old table.');
    expect(outbox()?.refused).toBe('The run left no session to talk to');
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => {
      expect(server.carried).toEqual([{ id: 'si-1', message: 'Use the old table.' }]);
    });
    expect(server.posted).toHaveLength(1);
  });

  it('a harness that holds no chat: the first message is offered as the carry-on message', async () => {
    server.offer = { ...OFFER, chat: false, copy: false };
    localStorage.setItem(
      outboxKey('conv-1'),
      JSON.stringify({ text: 'Go with B.', localId: 'l-1', ts: '2026-10-27T00:00:00.000Z' }),
    );
    render(<Panel {...parked()} />);
    expect((await screen.findByTestId('step-in-carry-on-offer')).textContent).toContain(
      'Go with B.',
    );
    expect(server.posted).toEqual([]);
    // The composer carries on with what is typed, the waiting message first.
    await typeAndSend('And keep the index.');
    await waitFor(() => {
      expect(server.carried).toEqual([
        { id: 'si-1', message: 'Go with B.\n\nAnd keep the index.' },
      ]);
    });
  });
});

// The plan's 3.1 table: what the composer is, and what the row offers, in each state.
describe('StepInPanel — the composer by state', () => {
  // conversation-windows 3.4: the step-ins are the view's read, and can say the run is parked
  // before the offer says whether it can be talked to — that is not a run that cannot be.
  it('nothing to type until the offer is read; then the offer decides', () => {
    const stopped = { kind: 'parked', stepIn: steer('stopped') } as const;
    expect(composerModeOf(stopped, null)).toBe('read_only');
    expect(composerModeOf({ kind: 'offer' }, null)).toBe('read_only');
    expect(composerModeOf(stopped, OFFER)).toBe('chat');
    expect(composerModeOf(stopped, { ...OFFER, chat: false })).toBe('carry_on');
    expect(composerModeOf({ kind: 'offer' }, OFFER)).toBe('step_in');
    expect(composerModeOf({ kind: 'offer' }, { ...OFFER, stepIn: false })).toBe('read_only');
  });

  it('offer, stepIn: composer on, Ask a copy in the row', async () => {
    render(<Panel {...props()} />);
    expect(await screen.findByTestId('composer-input')).toBeDefined();
    const row = screen.getByTestId('step-in-bar');
    fireEvent.click(within(row).getByRole('button', { name: 'Ask a copy' }));
    await waitFor(() => {
      expect(server.requested).toEqual(['copy']);
    });
  });

  it('offer, no stepIn: read-only, with the reason', async () => {
    server.offer = {
      ...OFFER,
      stepIn: false,
      copy: false,
      reason: 'A panel member cannot be stepped into',
    };
    render(<Panel {...props()} />);
    expect(await screen.findByText('A panel member cannot be stepped into')).toBeDefined();
    expect(screen.queryByTestId('composer-input')).toBeNull();
  });

  // conversation-windows 3.4 (ported): the card passed `inGate`; the view derives it from the CR
  // (`deriveGateSummary`). What this state shows is the step-in's, the same in or out of a gate.
  it('waiting in a gate: read-only, waiting for the other reviewers, nothing to press', async () => {
    server.stepIns = [steer('stopped')];
    render(<Panel {...props({ recordStatus: 'stepped_in' })} />);
    expect(await screen.findByText('Stopped; waiting for the other reviewers.')).toBeDefined();
    expect(screen.queryByTestId('composer-input')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });

  it('parked, chat: composer on as a chat, Continue in the row', async () => {
    render(<Panel {...parked()} />);
    await typeAndSend('Which table?');
    await waitFor(() => {
      expect(sent.calls.map((c) => c.text)).toEqual(['Which table?']);
    });
    expect(sent.calls[0]?.opts.deliver).toBeUndefined();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDefined();
  });

  it('carrying on: read-only, the run going on in the same thread', async () => {
    server.stepIns = [{ ...steer('carried_on') }];
    render(<Panel {...props({ recordStatus: 'in_progress' })} />);
    expect(
      await screen.findByText('Carried on: the step is running again with what you said.'),
    ).toBeDefined();
    expect(screen.queryByTestId('composer-input')).toBeNull();
    expect(screen.getByTestId('run-thread')).toBeDefined();
  });
});

// _plans/run-thread-as-conversation.md 4.3: the run opens in its own window; the card shows one line
// while it is out, and Bring back docks it again. conversation-windows 3.4 (ported): the ⧉ and the
// docked line are the base's, inside the run's thread (they were the panel's `run-thread-popout`
// and `run-thread-popped-out`, in place of the thread); the thread's header stays.
describe('StepInPanel — pop out', () => {
  it('opens the run’s conversation in another window, with a docked line and Bring back', async () => {
    const child = { focus: vi.fn(), addEventListener: vi.fn() };
    const open = vi.spyOn(globalThis, 'open').mockReturnValue(child as unknown as Window);
    render(<Panel {...props()} />);
    const thread = await screen.findByTestId('run-thread');
    fireEvent.click(within(thread).getByTestId('conversation-popout'));
    expect(open).toHaveBeenCalledWith(
      '/conversations/conv-1',
      'rogo-conversation-conv-1',
      expect.any(String),
    );
    expect(within(thread).getByTestId('conversation-popped-out').textContent).toContain(
      'Open in another window',
    );
    expect(screen.queryByTestId('session-thread')).toBeNull();
    expect(screen.queryByTestId('composer-input')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Bring back' }));
    expect(await screen.findByTestId('session-thread')).toBeDefined();
    expect(screen.queryByTestId('conversation-popped-out')).toBeNull();
    open.mockRestore();
  });

  it('says so when the browser blocks the window, and stays docked', async () => {
    const open = vi.spyOn(globalThis, 'open').mockReturnValue(null);
    render(<Panel {...props()} />);
    fireEvent.click(
      within(await screen.findByTestId('run-thread')).getByTestId('conversation-popout'),
    );
    expect(screen.getByTestId('popout-blocked')).toBeDefined();
    expect(screen.getByTestId('session-thread')).toBeDefined();
    open.mockRestore();
  });
});

// conversation-windows 3.4: the host passes the conversation; the view loads the rest.
describe('StepInPanel — the run’s conversation', () => {
  it('docks the run’s view on the conversation the offer names', async () => {
    render(<Panel {...props()} />);
    const view = await screen.findByTestId('run-view');
    expect(view.dataset['placement']).toBe('dock');
    expect(within(view).getByTestId('run-thread')).toBeDefined();
    expect(within(view).getByTestId('step-in-bar')).toBeDefined();
    expect(screen.getByTestId('step-in-panel').contains(view)).toBe(true);
  });

  it('a run that keeps no thread says so, and offers nothing', async () => {
    server.offer = { ...OFFER, conversationId: null };
    render(<Panel {...props()} />);
    expect((await screen.findByTestId('step-in-panel-note')).textContent).toBe(
      'This run keeps no thread.',
    );
    expect(screen.queryByTestId('run-view')).toBeNull();
    expect(screen.queryByTestId('step-in-bar')).toBeNull();
  });
});
