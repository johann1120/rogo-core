// @vitest-environment jsdom
// Intake's one view (_plans/conversation-windows-and-detail-level.md, 3.4 and 3.5): the intake's
// room from its conversation alone, docked on the intake's page and in its own window. Pinned:
//
//   - it reads the conversation, then the intake, the work item and the customer's repositories by
//     what the conversation names
//   - registered for `cr_intake`: its view, "Intake", tool calls hidden
//   - docked and in its window it shows the same pieces: the header, the question batch, the
//     activity line, the rework's reason and the proposal panel; docked the base's ⧉ sits in the
//     status line and, while the window has the conversation, the dock is the one line with Bring
//     back beside the proposal; in its window there is no ⧉
//   - on a narrow screen (a window is one) the switch shows one pane at a time, and the
//     conversation stays out while the proposal shows
//   - a read that fails says so; a conversation that names no work item is not an intake's
//   - made an Epic in its window, the room takes the Epic where it is; docked, the page goes to
//     the Epic's address
//
// `ConversationApi` is hand-built over a REAL projection of the batch's events, as
// `IntakeConversation.spec.tsx` does; the reads are the api's routes, stubbed.

import type { IntakeDetail, IntakeQuestionView, SessionEvent, WorkItem } from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { projectSession } from '@/agent-execution/components/agent-session/projection';
import type { SessionApi } from '@/agent-execution/components/agent-session/useSession';
import { ConversationView } from '@/agent-execution/components/conversation/ConversationView';
import { conversationViewOf } from '@/agent-execution/components/conversation/conversationViews';
import { liveStateOf } from '@/agent-execution/components/conversation/live-state';
import type { ConversationApi } from '@/agent-execution/components/conversation/useConversation';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

import {
  CUSTOMER,
  E3,
  EPIC_BEFORE,
  EPIC_ITEM,
  INTAKE_1,
  INTAKE_1_DETAIL,
  INTAKE_1_VIEW,
  INTAKE_2,
  intakeConversation,
  intakeView,
  REASON,
  reworkDetail,
  T1,
  viewRead,
} from './__fixtures__/rework';
import { IntakeView } from './IntakeView';
import './intakeView.registration';

const nav = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => nav,
  usePathname: () => '/work-items/E-3/intake/2',
  useSearchParams: () => new URLSearchParams(),
}));

const QUESTION = 'Which ledger writer posts the refunds?';

let seq = 0;
function ev(body: Record<string, unknown>): SessionEvent {
  seq += 1;
  return {
    id: `evt-${String(seq)}`,
    seq,
    ticketId: `cr-intake:${INTAKE_2}`,
    turnId: 't1',
    ts: '2026-09-29T10:50:00.000Z',
    ...body,
  } as SessionEvent;
}

// The analyst asks its batch, and waits on the person.
function askedEvents(): SessionEvent[] {
  return [
    ev({
      kind: 'agent.questions',
      actor: 'agent',
      refId: 'call-1',
      status: 'asked',
      questions: [{ id: 'Q1', question: QUESTION, options: [{ id: 'w', label: 'W' }] }],
    }),
    ev({
      kind: 'session.status',
      actor: 'system',
      status: 'waiting_owner',
      waitingOn: [{ kind: 'question', refId: 'call-1' }],
    }),
  ];
}

// The intake's conversation (03 1.3): what `useIntake` follows, over a real projection.
function conversationOf(events: readonly SessionEvent[]): ConversationApi {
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
    id: INTAKE_2,
    sessionKey: `cr-intake:${INTAKE_2}`,
    state: 'open',
    session,
    projection,
    liveState: liveStateOf(projection, 'idle', true, { roleName: 'analyst' }),
    failed: new Map(),
    error: null,
    send: vi.fn(() => Promise.resolve(true)),
    answer: vi.fn(() => Promise.resolve(true)),
    retry: vi.fn(() => Promise.resolve(true)),
  };
}

// What `useIntake` follows; each case sets it.
let conversation: ConversationApi | null = null;
vi.mock('@/agent-execution/components/conversation/useConversation', () => ({
  useConversation: () => conversation,
}));

function question(): IntakeQuestionView {
  return {
    intakeId: INTAKE_2,
    id: 'Q1',
    batch: 1,
    question: QUESTION,
    why: 'The plan names two writers.',
    affects: [],
    location: null,
    options: [{ id: 'w', label: 'The one writer', detail: '' }],
    answer: null,
    answeredBy: null,
    answeredAt: null,
    history: [],
    callId: 'call-1',
    askedAt: T1,
  };
}

// A hosted rework of E-3's plan, asking its first batch.
const ASKING: IntakeDetail = reworkDetail(
  { questions: [question()] },
  { mode: 'auto_session', sessionKey: `cr-intake:${INTAKE_2}`, status: 'asking' },
);

const json = (data: unknown) => Promise.resolve(Response.json({ data }));

// The api as the room reads it: the view's reads, the intake, the rework's context, the catalog;
// `routes` answers first.
function stub(
  detail: IntakeDetail,
  workItem: WorkItem = EPIC_ITEM,
  routes?: (url: string, init: RequestInit) => Promise<Response> | undefined,
) {
  const fetch = vi.fn((input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const own = routes?.(url, init);
    if (own !== undefined) return own;
    const read = viewRead(url, workItem);
    if (read !== undefined) return json(read);
    if (url.includes('/api/functional-areas?')) {
      return json({ repositories: [], unknownRepositoryIds: [] });
    }
    if (url.includes(`/api/work-items/${E3}/change-requests?`)) return json(EPIC_BEFORE);
    if (url.includes('/api/cr-intake/intakes?')) return json([INTAKE_1_VIEW, intakeView()]);
    if (url.includes(`/intakes/${INTAKE_1}?`)) return json(INTAKE_1_DETAIL);
    if (url.includes(`/intakes/${INTAKE_2}/behind?`)) return json([]);
    if (url.includes(`/intakes/${INTAKE_2}?`)) return json(detail);
    return Promise.resolve(Response.json({ error: { code: 'NOT_STUBBED' } }, { status: 500 }));
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function narrowScreen(narrow: boolean): void {
  vi.stubGlobal('matchMedia', () => ({
    matches: narrow,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

function stubOpen() {
  const open = vi.fn(() => ({ focus: vi.fn(), addEventListener: vi.fn() }));
  vi.stubGlobal('open', open);
  return open;
}

function withApi(view: React.ReactNode) {
  return (
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      {view}
    </BrowserApiProvider>
  );
}

// The intake's page: the view docked, by the conversation's id; resolved once the room shows.
async function renderDocked(): Promise<HTMLElement> {
  render(withApi(<IntakeView conversationId={INTAKE_2} placement="dock" />));
  return screen.findByTestId('intake-view');
}

// The window: the registered view, through the window's own frame.
async function renderWindow(): Promise<HTMLElement> {
  render(
    withApi(
      <ConversationView
        conversationId={INTAKE_2}
        purpose="cr_intake"
        placement="window"
        title="Intake"
      />,
    ),
  );
  return screen.findByTestId('intake-view');
}

// The pieces the dock shows, which the window shows too.
async function expectThePieces(room: HTMLElement): Promise<void> {
  const header = within(room).getByRole('banner');
  expect(within(header).getByRole('heading', { level: 1, name: 'Partial refunds' })).toBeTruthy();
  const conversation = within(room).getByRole('region', { name: 'Conversation with the analyst' });
  expect(within(conversation).getByTestId('question-set').textContent).toContain(QUESTION);
  expect(
    within(within(conversation).getByTestId('conversation-status')).getByTestId(
      'activity-line-label',
    ).textContent,
  ).toBe('Waiting for your answers');
  expect(within(conversation).getByTestId('owner-message').textContent).toContain(REASON);
  const proposal = within(room).getByRole('region', { name: 'Proposal' });
  expect(await within(proposal).findByText(/replaces v1 of/)).toBeTruthy();
}

beforeEach(() => {
  seq = 0;
  localStorage.clear();
  conversation = conversationOf(askedEvents());
  narrowScreen(false);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('IntakeView — what it reads', () => {
  it('reads the conversation, then the intake, the work item and the repositories it names', async () => {
    const fetch = stub(ASKING);
    const room = await renderDocked();
    const urls = fetch.mock.calls.map(([url]) => String(url));
    expect(urls[0]).toBe(`http://api.test/api/conversations/${INTAKE_2}`);
    expect(new Set(urls.slice(1, 4))).toEqual(
      new Set([
        `http://api.test/api/cr-intake/intakes/${INTAKE_2}?customerId=${CUSTOMER}`,
        `http://api.test/api/work-items/${E3}?customerId=${CUSTOMER}`,
        `http://api.test/api/work-items/choices?customerId=${CUSTOMER}`,
      ]),
    );
    // The repositories name the pins.
    expect(within(within(room).getByRole('banner')).getByText(/ledgerly-api at/)).toBeTruthy();
  });

  it('is registered for cr_intake: its view, "Intake", tool calls hidden', () => {
    const registered = conversationViewOf('cr_intake');
    expect(registered?.View).toBe(IntakeView);
    expect(registered?.title(intakeConversation())).toBe('Intake');
    expect(registered?.tools).toBe('hidden');
  });

  it('says so when a read fails, and when the conversation names no work item', async () => {
    stub(ASKING, EPIC_ITEM, (url) =>
      url.endsWith(`/api/conversations/${INTAKE_2}`)
        ? Promise.resolve(Response.json({ error: { message: 'Down.' } }, { status: 503 }))
        : undefined,
    );
    render(withApi(<IntakeView conversationId={INTAKE_2} placement="dock" />));
    expect(screen.getByTestId('intake-view-reading').textContent).toBe('Reading the intake…');
    const failed = await screen.findByTestId('load-error');
    expect(failed.textContent).toContain('Could not load this intake.');
    cleanup();

    stub(ASKING, EPIC_ITEM, (url) =>
      url.endsWith(`/api/conversations/${INTAKE_2}`)
        ? json({ ...intakeConversation(), ref: {} })
        : undefined,
    );
    render(withApi(<IntakeView conversationId={INTAKE_2} placement="window" />));
    expect((await screen.findByTestId('load-error')).textContent).toContain(
      'This conversation is not an intake’s.',
    );
  });
});

describe('IntakeView — docked and in its window', () => {
  it('docked: the pieces, ⧉ in the status line, and while out the one line beside the proposal', async () => {
    const user = userEvent.setup();
    const open = stubOpen();
    stub(ASKING);
    const room = await renderDocked();
    await expectThePieces(room);

    await user.click(within(room).getByTestId('conversation-popout'));
    expect(open).toHaveBeenCalledWith(
      `/conversations/${INTAKE_2}`,
      `rogo-conversation-${INTAKE_2}`,
      expect.stringContaining('popup'),
    );
    const line = within(room).getByTestId('conversation-popped-out');
    expect(within(line).getByRole('button', { name: 'Bring back' })).toBeTruthy();
    expect(within(room).queryByTestId('question-set')).toBeNull();
    expect(within(room).getByRole('region', { name: 'Proposal' })).toBeTruthy();
  });

  it('in its window: the same pieces under the window’s title, and no ⧉', async () => {
    stub(ASKING);
    const room = await renderWindow();
    expect(screen.getByTestId('conversation-window-title').textContent).toBe('Intake');
    expect(screen.getByTestId('conversation-window').contains(room)).toBe(true);
    await expectThePieces(room);
    expect(within(room).queryByTestId('conversation-popout')).toBeNull();
    expect(within(room).queryByTestId('conversation-popped-out')).toBeNull();
    expect(within(room).getByTestId('composer')).toBeTruthy();
  });

  it('narrow, as a window is: one pane at a time, and the conversation stays out while the proposal shows', async () => {
    const user = userEvent.setup();
    narrowScreen(true);
    stubOpen();
    stub(ASKING);
    const room = await renderDocked();
    expect(within(room).getByRole('radio', { name: 'Conversation' }).ariaChecked).toBe('true');
    expect(within(room).getByTestId('question-set').textContent).toContain(QUESTION);
    expect(within(room).queryByRole('region', { name: 'Proposal' })).toBeNull();

    await user.click(within(room).getByTestId('conversation-popout'));
    await user.click(within(room).getByRole('radio', { name: 'Proposal' }));
    const proposal = within(room).getByRole('region', { name: 'Proposal' });
    expect(await within(proposal).findByText(/replaces v1 of/)).toBeTruthy();
    expect(
      within(room).queryByRole('region', { name: 'Conversation with the analyst' }),
    ).toBeNull();

    await user.click(within(room).getByRole('radio', { name: 'Conversation' }));
    expect(within(room).getByTestId('conversation-popped-out')).toBeTruthy();
    expect(within(room).queryByTestId('question-set')).toBeNull();
  });
});

describe('IntakeView — made an Epic', () => {
  const request: WorkItem = {
    ...EPIC_ITEM,
    kind: 'request',
    displayNumber: 'RQ-22',
    title: 'Audit export',
    requestType: null,
    why: null,
  };
  const epic: WorkItem = { ...EPIC_ITEM, displayNumber: 'E-9', title: 'Audit export' };
  const needsEpic: IntakeDetail = reworkDetail(
    {
      proposal: {
        intakeId: INTAKE_2,
        version: 2,
        proposal: {
          verdict: { outcome: 'needs_epic', reason: ['It spans two repositories.'] },
          understood: ['Export the audit trail for an auditor.'],
          changeRequests: [],
          decisions: [],
          notes: {},
        },
        changed: [],
        submitted: true,
        createdAt: T1,
      },
    },
    {
      purpose: 'shape',
      reason: null,
      kind: 'request',
      workItemRef: 'RQ-22',
      number: 1,
      verdict: 'needs_epic',
      submittedVersion: 2,
    },
  );
  const routes = (url: string, init: RequestInit): Promise<Response> | undefined => {
    if (init.method !== 'POST') return;
    if (url.endsWith(`/api/work-items/${E3}/convert-to-epic`)) return json(epic);
    if (url.endsWith(`/intakes/${INTAKE_2}/continue-as-epic`)) {
      return json(intakeView({ kind: 'epic', workItemRef: 'E-9' }));
    }
  };

  it('in its window the room takes the Epic where it is; docked the page goes to its address', async () => {
    const user = userEvent.setup();
    const fetch = stub(needsEpic, request, routes);
    let room = await renderWindow();
    await user.click(within(room).getByRole('button', { name: 'Go on as an Epic' }));
    await waitFor(() => {
      expect(within(within(room).getByRole('banner')).getByRole('link').textContent).toBe('E-9');
    });
    expect(
      fetch.mock.calls.some(([url]) =>
        String(url).endsWith(`/intakes/${INTAKE_2}/continue-as-epic`),
      ),
    ).toBe(true);
    expect(nav.replace).not.toHaveBeenCalled();
    cleanup();

    stub(needsEpic, request, routes);
    room = await renderDocked();
    await user.click(within(room).getByRole('button', { name: 'Go on as an Epic' }));
    await waitFor(() => {
      expect(nav.replace).toHaveBeenCalledWith('/work-items/E-9/intake/1');
    });
  });
});
