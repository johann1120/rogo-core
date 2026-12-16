// @vitest-environment jsdom

// Ask beside the work item pane (target-chat-and-attachments, 6.3, 6.4), through `WorkItemPane`
// over a fake api and a fake socket. Pinned: the Ask button toggles the panel (aria-pressed)
// and so does ⌘J; Esc with Ask open closes Ask and leaves the pane open, a second Esc is the
// pane's; the first message opens a `work_item` conversation with the draft's ref (its id, or
// `new:bug`), the Bug's descriptor and the draft as the assistant reads it; a proposal read back
// (GET /:id once a `target.proposal` lands) shows in the fields it changes — "Suggested", Accept
// patches the draft (dirty, Save offered) and records `accepted` with the value, a list joins into
// Done when's lines, Dismiss records `dismissed` and leaves the draft clean — and in the thread as
// one line; a field edited since the proposal says "changed since" and Accept asks first; no
// assistant (NO_AGENT) says so and pasting into the pane still attaches; the save after an accept
// is the pane's own PATCH, the decision the only write to the target chat after the message. The
// message goes through the base conversation's route (02-base-conversation U3): `POST
// /api/conversations/:id/messages` with its `localId` and the draft in `context`. The panel docks
// the chat (conversation-windows 3.4): the base's ⧉ shows once the conversation exists, opens
// `/conversations/<id>` from the click, and while the window has it the panel is one line with
// Bring back.
//
// A new work item waits on Ask (CR-13): while a suggestion waits, Create, Mod+Enter, Mod+S and the
// leave dialog's Create send no create request — the leave dialog's Create is disabled, even when the
// suggestion lands while it is open — and a field the kind's form does not declare neither counts nor
// blocks; the footer counts 2 → 1 → none as decisions settle (a held or failed one keeps its count),
// then Create posts the accepted title; every descriptor field of every kind shows Accept and Dismiss,
// a folded field opened by a suggestion stays after it is settled and folds again for a fresh draft,
// and the three choices apply through the pane's binding; the note focuses the topmost Accept in
// the form's own region whatever order the proposals came in, skips one settled meanwhile, ignores
// any other AssistedField on the page, closes the narrow Ask dialog before focus lands, and does
// nothing once the pane is gone.

import type {
  AttachmentWire,
  ChoicesResponse,
  FormField,
  FunctionalAreasResponse,
  SessionEvent,
  TargetChatWire,
  TargetProposalWire,
  WorkItem,
  WorkItemKind,
  WorkItemListRow,
} from '@rogo/api-schemas';
import { attachmentRefsIn, workItemKindSchema } from '@rogo/api-schemas';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AssistedField } from '@/shared/components/form-assist/AssistedField';
import { type FormAssist, FormAssistProvider } from '@/shared/components/form-assist/useFormAssist';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

import type { OpenPane } from './pageData';
import { paneDescriptor } from './paneAssist';
import { WorkItemPane, type WorkItemPaneProps } from './WorkItemPane';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/work-items',
  useSearchParams: () => new URLSearchParams(),
}));

const socket = vi.hoisted(() => ({
  handlers: new Map<string, Set<(payload: unknown) => void>>(),
  emitted: [] as unknown[][],
}));

vi.mock('@/shared/lib/socketClient', () => ({
  getSocket: () => ({
    connected: true,
    connect: vi.fn(),
    emit: (...args: unknown[]) => {
      socket.emitted.push(args);
    },
    on: (name: string, fn: (payload: unknown) => void) => {
      const set = socket.handlers.get(name) ?? new Set();
      set.add(fn);
      socket.handlers.set(name, set);
    },
    off: (name: string, fn: (payload: unknown) => void) => {
      socket.handlers.get(name)?.delete(fn);
    },
  }),
}));

const CLIENT = '00000000-0000-4000-8000-000000000001';
const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const PRODUCT = '00000000-0000-4000-8000-000000000101';
const P1 = '00000000-0000-4000-8000-000000000111';
const R1 = '00000000-0000-4000-8000-000000000121';
const B17 = '00000000-0000-4000-8000-000000000017';
const AGENT = '00000000-0000-4000-8000-000000000201';
const CHAT = '00000000-0000-4000-8000-000000000301';
const PROPOSAL = '00000000-0000-4000-8000-000000000401';

const T0 = '2026-09-20T10:00:00.000Z';
const T1 = '2026-09-27T08:00:00.000Z';
const T3 = '2026-09-27T09:30:00.000Z';

const ME = 'ops@example.com';
const TENANT = { clientId: CLIENT, customerId: CUSTOMER, productId: null, access: 'all' as const };

const CHOICES: ChoicesResponse = {
  products: [
    {
      id: PRODUCT,
      name: 'Rogo',
      projects: [{ id: P1, name: 'rogo-mvp', repositories: [{ id: R1, name: 'rogo-mvp' }] }],
    },
  ],
  initiatives: [],
};

const AREAS: FunctionalAreasResponse = {
  repositories: [
    {
      repositoryId: R1,
      repositoryName: 'rogo-mvp',
      hasCodeMap: true,
      areas: [],
      warnings: [],
      refreshedAt: T1,
    },
  ],
  unknownRepositoryIds: [],
};

const ROWS: WorkItemListRow[] = [
  {
    id: B17,
    kind: 'bug',
    number: 17,
    displayNumber: 'B-17',
    title: 'Facts are lost when the worker restarts',
    status: 'in_progress',
    cancelReason: null,
    duplicateOfId: null,
    initiativeId: null,
    projectIds: [P1],
    functionalAreas: [],
    severity: 'high',
    changeRequestIds: [],
    comesAfter: [],
    context: false,
    rollup: null,
    createdBy: null,
    createdAt: T0,
    updatedAt: T1,
  },
];

const BUG: WorkItem = {
  id: B17,
  clientId: CLIENT,
  customerId: CUSTOMER,
  number: 17,
  displayNumber: 'B-17',
  title: 'Facts are lost when the worker restarts',
  description: 'After a restart the facts never reach the audit record.',
  acceptanceCriteria: null,
  guidance: null,
  status: 'in_progress',
  cancelReason: null,
  duplicateOfId: null,
  reporter: ME,
  projectIds: [P1],
  functionalAreas: [],
  createdBy: { kind: 'person', name: ME },
  createdAt: T0,
  updatedAt: T1,
  kind: 'bug',
  severity: 'high',
  expected: 'Every fact reaches the audit record once.',
  steps: null,
  environment: null,
  evidence: null,
  proposedFix: null,
  attachmentIds: [],
};

const STORED: OpenPane = { mode: 'item', item: BUG };
const NEW_BUG: OpenPane = { mode: 'new', kind: 'bug', initiativeId: null };

const SUGGESTED_TITLE = 'Facts survive a worker restart';
const SUGGESTED_DONE = ['A restart keeps every fact', 'The audit record holds each fact once'];

// ── the api ──────────────────────────────────────────────────────────────────

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown> | undefined;
}

function chatWire(proposals: readonly TargetProposalWire[]): TargetChatWire {
  return {
    id: CHAT,
    type: 'work_item',
    customerId: CUSTOMER,
    activityType: 'target_chat',
    agentId: AGENT,
    state: 'open',
    sessionKey: `target-chat:${CHAT}`,
    openedBy: ME,
    createdAt: T0,
    lastActivityAt: T0,
    proposals: [...proposals],
  };
}

function proposalWire(overrides: Partial<TargetProposalWire> = {}): TargetProposalWire {
  return {
    id: PROPOSAL,
    conversationId: CHAT,
    changes: { title: SUGGESTED_TITLE, acceptanceCriteria: SUGGESTED_DONE },
    rationale: 'The title names the failure.',
    descriptorVersion: 4,
    seen: { title: BUG.title, acceptanceCriteria: [] },
    decisions: [],
    status: 'pending',
    createdAt: T0,
    ...overrides,
  };
}

function wireFile(filename: string): AttachmentWire {
  return {
    id: '00000000-0000-4000-8000-0000000005f1',
    customerId: CUSTOMER,
    filename,
    contentType: 'image/png',
    bytes: 3,
    createdAt: T0,
  };
}

type Body = Record<string, unknown> | undefined;

// One field's decision on a proposal, and its status as the api derives it.
function decided(proposal: TargetProposalWire, body: Body): TargetProposalWire {
  const decisions = [
    ...proposal.decisions,
    {
      field: String(body?.['field']),
      outcome: body?.['outcome'] as 'accepted' | 'dismissed',
      ...(body?.['value'] !== undefined && { value: body['value'] }),
      decidedBy: ME,
      decidedAt: T3,
    },
  ];
  const fields = new Set(decisions.map((d) => d.field));
  const open = Object.keys(proposal.changes).some((f) => !fields.has(f));
  return { ...proposal, decisions, status: open ? 'pending' : 'decided' };
}

interface ChatState {
  proposals: TargetProposalWire[];
}

// The target chat's routes: one conversation, its proposals as `state` holds them.
function chatRoute(
  state: ChatState,
  noAgent: boolean,
  method: string,
  pathname: string,
  body: Body,
): Response | undefined {
  const [id, tail] = pathname.split('/').slice(3);
  if (id === undefined && method === 'POST') {
    return noAgent
      ? Response.json(
          { error: { code: 'NO_AGENT', message: 'No agent is assigned' } },
          { status: 422 },
        )
      : Response.json({ data: chatWire([]) }, { status: 201 });
  }
  if (method === 'GET' && tail === undefined) {
    return Response.json({ data: chatWire(state.proposals) });
  }
  if (method === 'POST' && tail === 'messages') {
    return Response.json({ data: { outcome: 'sent' } }, { status: 202 });
  }
  if (method === 'GET' && (tail === 'session' || tail === 'events')) {
    return Response.json({ data: { ticketId: `target-chat:${CHAT}`, events: [], cursor: 0 } });
  }
  if (method === 'POST' && tail === 'proposals') {
    state.proposals = state.proposals.map((p) => decided(p, body));
    return Response.json({ data: state.proposals[0] });
  }
  if (method === 'DELETE') return Response.json({ data: { closed: true } });
  return undefined;
}

// The pane's own routes: save, create, its files, the aids.
function paneRoute(method: string, url: URL, body: Body): Response | undefined {
  const { pathname } = url;
  if (pathname === '/api/attachments' && method === 'GET') return Response.json({ data: [] });
  if (pathname === '/api/attachments' && method === 'POST') {
    const file = {
      ...wireFile(url.searchParams.get('filename') ?? ''),
      contentType: url.searchParams.get('contentType') ?? 'image/png',
    };
    return Response.json({ data: file }, { status: 201 });
  }
  if (pathname === `/api/work-items/${B17}` && method === 'PATCH') {
    return Response.json({ data: { ...BUG, ...body, updatedAt: T3 } });
  }
  if (pathname === '/api/work-items' && method === 'POST') {
    return Response.json({ data: { ...BUG, ...body } }, { status: 201 });
  }
  if (pathname.startsWith('/api/work-items/aids/')) {
    return Response.json({ data: { suggestions: [] } });
  }
  return undefined;
}

// The target chat's own routes and the base conversation's (02 U3: a message goes through those).
function isChatPath(path: string): boolean {
  return path.startsWith('/api/target-chats') || path.startsWith('/api/conversations');
}

// How a decision answers: recorded, never (held in flight), or refused.
type Decisions = 'ok' | 'hold' | 'fail';

// Both route sets over one recorded fetch; anything else fails loudly.
function stubApi({
  noAgent = false,
  decisions = 'ok',
}: {
  readonly noAgent?: boolean;
  readonly decisions?: Decisions;
} = {}) {
  const calls: Call[] = [];
  const state: ChatState = { proposals: [] };
  const fetch = vi.fn((input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const body: Body =
      typeof init.body === 'string'
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;
    const path = `${url.pathname}${url.search}`;
    calls.push({ method, path, body });
    if (decisions !== 'ok' && url.pathname.endsWith('/decisions')) {
      return decisions === 'hold'
        ? new Promise<Response>(() => {
            // Never answers: the decision stays in flight.
          })
        : Promise.resolve(
            Response.json({ error: { code: 'BOOM', message: 'Down' } }, { status: 503 }),
          );
    }
    const answer = isChatPath(url.pathname)
      ? chatRoute(state, noAgent, method, url.pathname, body)
      : paneRoute(method, url, body);
    return Promise.resolve(
      answer ?? Response.json({ error: { code: 'NOT_STUBBED', message: path } }, { status: 500 }),
    );
  });
  vi.stubGlobal('fetch', fetch);
  return { calls, state, fetch };
}

type Api = ReturnType<typeof stubApi>;

const chatCalls = (api: Api) => api.calls.filter((c) => isChatPath(c.path));
const chatWrites = (api: Api) =>
  chatCalls(api)
    .filter((c) => c.method !== 'GET')
    .map((c) => `${c.method} ${c.path.replace(CHAT, ':id').replace(PROPOSAL, ':pid')}`);
const decisions = (api: Api) =>
  api.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/decisions')).map((c) => c.body);

// ── rendering ────────────────────────────────────────────────────────────────

function renderPane(open: OpenPane, before: ReactNode = null) {
  const handlers = {
    onClose: vi.fn(),
    onOpenItem: vi.fn(),
    onNew: vi.fn(),
    onCreated: vi.fn(),
    onSaved: vi.fn(),
    onDeleted: vi.fn(),
  };
  const props: WorkItemPaneProps = {
    open,
    tenant: TENANT,
    me: ME,
    choices: CHOICES,
    functionalAreas: AREAS,
    allItems: ROWS,
    ...handlers,
  };
  render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      {before}
      <WorkItemPane {...props} />
    </BrowserApiProvider>,
  );
  return handlers;
}

const assistButton = () => screen.getByRole('button', { name: 'Ask' });
const panel = () => screen.queryByRole('complementary', { name: 'Ask' });
const title = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Title' });
const dirty = () => screen.queryByText('Unsaved changes') !== null;
const field = (name: string): HTMLElement => {
  const element = document.querySelector<HTMLElement>(`[data-field="${name}"]`);
  if (element === null) throw new Error(`No assisted field ${name}`);
  return element;
};
const criteria = () =>
  within(screen.getByRole('group', { name: 'Done when' }))
    .getAllByRole<HTMLTextAreaElement>('textbox')
    .map((box) => box.value)
    .filter((value) => value !== '');

type User = ReturnType<typeof userEvent.setup>;

async function say(user: User, text: string): Promise<void> {
  await user.click(assistButton());
  await user.type(screen.getByPlaceholderText('Message the assistant…'), `${text}{Enter}`);
}

let seq = 0;
function proposalEvent(changes: Record<string, unknown>): SessionEvent {
  seq += 1;
  const event: SessionEvent = {
    id: `evt-${String(seq)}`,
    seq,
    ticketId: `target-chat:${CHAT}`,
    turnId: 't1',
    ts: T0,
    kind: 'target.proposal',
    actor: 'agent',
    proposalId: PROPOSAL,
    changes,
    rationale: 'The title names the failure.',
  };
  return event;
}

// The assistant proposes: the store holds it, and its event lands in the transcript.
async function propose(api: Api, proposal: TargetProposalWire): Promise<void> {
  await waitFor(() => {
    expect(socket.handlers.get('agent-session:event')?.size ?? 0).toBeGreaterThan(0);
  });
  api.state.proposals = [proposal];
  act(() => {
    for (const fn of socket.handlers.get('agent-session:event') ?? []) {
      fn(proposalEvent(proposal.changes));
    }
  });
  await waitFor(() => {
    expect(
      document.querySelector(`[data-field="${Object.keys(proposal.changes)[0] ?? ''}"]`),
    ).not.toBeNull();
  });
}

// The stored Bug, Ask open, one message told and the proposal shown in its fields.
async function withProposal(proposal: TargetProposalWire = proposalWire()) {
  const api = stubApi();
  const user = userEvent.setup();
  const handlers = renderPane(STORED);
  await say(user, 'the title is vague');
  await waitFor(() => {
    expect(chatWrites(api)).toEqual([
      'POST /api/target-chats',
      'POST /api/conversations/:id/messages',
    ]);
  });
  await propose(api, proposal);
  return { api, user, handlers };
}

beforeEach(() => {
  seq = 0;
  socket.handlers.clear();
  socket.emitted.length = 0;
  URL.createObjectURL = vi.fn(() => 'blob:http://web.test/1');
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// ── the panel ────────────────────────────────────────────────────────────────

describe('PaneAssist — the panel', () => {
  it('the Ask button toggles the panel, and says so with aria-pressed', async () => {
    stubApi();
    const user = userEvent.setup();
    renderPane(STORED);
    expect(assistButton().getAttribute('aria-pressed')).toBe('false');
    expect(panel()).toBeNull();

    await user.click(assistButton());
    expect(assistButton().getAttribute('aria-pressed')).toBe('true');
    expect(panel()).not.toBeNull();

    await user.click(assistButton());
    expect(assistButton().getAttribute('aria-pressed')).toBe('false');
    expect(panel()).toBeNull();
  });

  it('⌘J toggles it', async () => {
    stubApi();
    const user = userEvent.setup();
    renderPane(STORED);
    // jsdom is not a Mac: `mod` is Ctrl.
    await user.keyboard('{Control>}j{/Control}');
    expect(panel()).not.toBeNull();
    expect(assistButton().getAttribute('aria-pressed')).toBe('true');
    await user.keyboard('{Control>}j{/Control}');
    expect(panel()).toBeNull();
  });

  it('Esc with Ask open closes Ask and leaves the pane; a second Esc is the pane’s', async () => {
    stubApi();
    const user = userEvent.setup();
    const { onClose } = renderPane(STORED);
    await user.click(assistButton());
    expect(panel()).not.toBeNull();

    await user.keyboard('{Escape}');
    expect(panel()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    // Focus goes back to the toggle.
    await waitFor(() => {
      expect(document.activeElement).toBe(assistButton());
    });

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// ── the conversation ─────────────────────────────────────────────────────────

describe('PaneAssist — the first message', () => {
  it('opens nothing until the first message, then a work_item conversation about the stored Bug', async () => {
    const api = stubApi();
    const user = userEvent.setup();
    renderPane(STORED);
    await user.click(assistButton());
    expect(chatCalls(api)).toEqual([]);

    await user.type(
      screen.getByPlaceholderText('Message the assistant…'),
      'the title is vague{Enter}',
    );
    await waitFor(() => {
      expect(chatWrites(api)).toEqual([
        'POST /api/target-chats',
        'POST /api/conversations/:id/messages',
      ]);
    });
    const state = {
      title: BUG.title,
      description: BUG.description,
      expected: BUG.expected,
      steps: null,
      evidence: null,
      proposedFix: null,
      guidance: null,
      acceptanceCriteria: [],
      severity: 'high',
      kind: 'bug',
      clientId: CLIENT,
      projectIds: [P1],
      workItemId: B17,
      mockup: null,
    };
    const [open, message] = chatCalls(api).filter((c) => c.method === 'POST');
    expect(open?.body).toEqual({
      type: 'work_item',
      ref: { customerId: CUSTOMER, formId: B17 },
      state,
      descriptor: paneDescriptor('bug'),
    });
    expect(open?.body?.['descriptor']).toMatchObject({ version: 4 });
    // The descriptor went with the open; the message carries the draft again.
    expect(message?.body).toEqual({
      text: 'the title is vague',
      localId: expect.stringMatching(/^l-/),
      context: { state },
    });
  });

  it('a new Bug’s conversation is about `new:bug`, with the draft as it is', async () => {
    const api = stubApi();
    const user = userEvent.setup();
    renderPane(NEW_BUG);
    await user.type(title(), 'Login fails');
    await say(user, 'draft the rest');
    await waitFor(() => {
      expect(chatWrites(api)).toHaveLength(2);
    });
    const open = chatCalls(api).find((c) => c.method === 'POST');
    expect(open?.body).toEqual({
      type: 'work_item',
      ref: { customerId: CUSTOMER, formId: 'new:bug' },
      state: {
        title: 'Login fails',
        description: null,
        expected: null,
        steps: null,
        evidence: null,
        proposedFix: null,
        guidance: null,
        acceptanceCriteria: [],
        severity: 'medium',
        kind: 'bug',
        clientId: CLIENT,
        projectIds: [P1],
        workItemId: null,
        mockup: null,
      },
      descriptor: paneDescriptor('bug'),
    });
  });
});

// ── a proposal in the fields ─────────────────────────────────────────────────

describe('PaneAssist — a proposal lands in its fields', () => {
  it('is read back once its event lands, shows in the title and Done when, and is one line in the thread', async () => {
    const { api } = await withProposal();
    expect(
      api.calls.filter((c) => c.method === 'GET' && c.path === `/api/target-chats/${CHAT}`),
    ).toHaveLength(1);

    // The title shows the suggested value in place of the input.
    expect(within(field('title')).getByText(SUGGESTED_TITLE)).toBeTruthy();
    expect(within(field('title')).getByText('Suggested')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull();
    for (const line of SUGGESTED_DONE) {
      expect(within(field('acceptanceCriteria')).getByText(line)).toBeTruthy();
    }
    expect(dirty()).toBe(false);

    // In the thread, one line.
    const line = within(panel() ?? document.body).getByTestId('proposal-focus');
    expect(line.textContent).toContain('2 fields proposed');
  });

  it('Accept patches the draft, dirties the pane, and records the decision with the value', async () => {
    const { api, user } = await withProposal();
    await user.click(screen.getByRole('button', { name: 'Accept the suggested title' }));
    await waitFor(() => {
      expect(title().value).toBe(SUGGESTED_TITLE);
    });
    expect(dirty()).toBe(true);
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', false);
    expect(decisions(api)).toEqual([
      { field: 'title', outcome: 'accepted', value: SUGGESTED_TITLE },
    ]);
    // Done when is still suggested.
    expect(within(field('acceptanceCriteria')).getByText('Suggested')).toBeTruthy();
  });

  it('a list accepted joins into Done when’s lines', async () => {
    const { api, user } = await withProposal();
    await user.click(screen.getByRole('button', { name: 'Accept the suggested Done when' }));
    await waitFor(() => {
      expect(criteria()).toEqual(SUGGESTED_DONE);
    });
    expect(dirty()).toBe(true);
    expect(decisions(api)).toEqual([
      { field: 'acceptanceCriteria', outcome: 'accepted', value: SUGGESTED_DONE },
    ]);
  });

  it('Dismiss records `dismissed` and leaves the draft as it was', async () => {
    const { api, user } = await withProposal();
    await user.click(screen.getByRole('button', { name: 'Dismiss the suggested title' }));
    await waitFor(() => {
      expect(title().value).toBe(BUG.title);
    });
    expect(dirty()).toBe(false);
    expect(decisions(api)).toEqual([{ field: 'title', outcome: 'dismissed' }]);
  });

  it('a field edited since the proposal says so, and Accept replaces it in one click', async () => {
    const { api, user } = await withProposal(
      proposalWire({ changes: { title: SUGGESTED_TITLE }, seen: { title: BUG.title } }),
    );
    expect(within(field('title')).getByText('Suggested')).toBeTruthy();

    await user.click(within(field('title')).getByRole('button', { name: 'Show current' }));
    await user.type(title(), ' again');
    expect(within(field('title')).getByText("Suggested · you've edited this since")).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Accept the suggested title' }));
    await waitFor(() => {
      expect(title().value).toBe(SUGGESTED_TITLE);
    });
    expect(decisions(api)).toEqual([
      { field: 'title', outcome: 'accepted', value: SUGGESTED_TITLE },
    ]);
  });

  it('a new Bug takes an accepted title into its draft', async () => {
    const api = stubApi();
    const user = userEvent.setup();
    renderPane(NEW_BUG);
    await say(user, 'draft it');
    await waitFor(() => {
      expect(chatWrites(api)).toHaveLength(2);
    });
    await propose(
      api,
      proposalWire({ changes: { title: SUGGESTED_TITLE }, seen: { title: null } }),
    );
    expect(within(field('title')).getByText('Suggested')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Accept the suggested title' }));
    await waitFor(() => {
      expect(title().value).toBe(SUGGESTED_TITLE);
    });
    expect(decisions(api)).toEqual([
      { field: 'title', outcome: 'accepted', value: SUGGESTED_TITLE },
    ]);
  });
});

const MOCKUP = {
  title: `Picker]\r\n${'A'.repeat(210)}`,
  html: '<!doctype html><html><head><title>Picker</title></head><body><section data-mockup="before">Before</section><section data-mockup="after">After</section></body></html>',
};

const uploads = (api: Api) =>
  api.calls.filter((call) => call.method === 'POST' && call.path.startsWith('/api/attachments?'));

describe('PaneAssist — accepting a mockup', () => {
  it('previews without a file, then uploads as the person and inserts an encoded reference on Accept', async () => {
    const { api, user } = await withProposal(
      proposalWire({ changes: { mockup: MOCKUP }, seen: { mockup: null } }),
    );
    await screen.findByTitle(/^Picker\]/);
    expect(uploads(api)).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Accept the suggested Mockup' }));
    await waitFor(() => {
      expect(decisions(api)).toHaveLength(1);
    });
    expect(uploads(api)).toHaveLength(1);
    const upload = api.fetch.mock.calls.find(
      ([input, init]) => init?.method === 'POST' && String(input).includes('/api/attachments?'),
    );
    expect(new Headers(upload?.[1]?.headers).get('authorization')).toBe('Bearer t');
    expect(String(upload?.[0])).toContain('contentType=text%2Fhtml');
    const file = upload?.[1]?.body as File;
    expect(file.type).toBe('text/html');
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.addEventListener('load', () => {
        resolve(typeof reader.result === 'string' ? reader.result : '');
      });
      // eslint-disable-next-line unicorn/prefer-blob-reading-methods -- jsdom File has no text() method
      reader.readAsText(file);
    });
    expect(text).toBe(MOCKUP.html);
    const description = screen.getByLabelText<HTMLTextAreaElement>('What happened').value;
    expect(description).toContain(BUG.description);
    expect(attachmentRefsIn(description)).toEqual(['00000000-0000-4000-8000-0000000005f1']);
    const caption = /!\[([^\]]*)\]/.exec(description)?.[1] ?? '';
    expect(caption).toMatch(/^Mockup: Picker {3}A/);
    expect(caption.length).toBeLessThanOrEqual(200);
    expect(caption).not.toContain('\n');
    expect(caption).not.toContain('\r');
    expect(dirty()).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(api.calls.some((call) => call.method === 'PATCH')).toBe(true);
    });
    expect(api.calls.find((call) => call.method === 'PATCH')?.body?.['description']).toBe(
      description,
    );
  });

  it('dismissing a mockup creates no file and leaves the draft clean', async () => {
    const { api, user } = await withProposal(
      proposalWire({ changes: { mockup: MOCKUP }, seen: { mockup: null } }),
    );
    await screen.findByTitle(/^Picker\]/);
    await user.click(screen.getByRole('button', { name: 'Dismiss the suggested Mockup' }));
    await waitFor(() => {
      expect(decisions(api)).toEqual([{ field: 'mockup', outcome: 'dismissed' }]);
    });
    expect(uploads(api)).toHaveLength(0);
    expect(dirty()).toBe(false);
  });

  it('keeps a failed upload undecided and offers a retry', async () => {
    const { api, user } = await withProposal(
      proposalWire({ changes: { mockup: MOCKUP }, seen: { mockup: null } }),
    );
    await screen.findByTitle(/^Picker\]/);
    api.fetch.mockImplementationOnce(() =>
      Promise.resolve(
        Response.json({ error: { code: 'DOWN', message: 'Upload unavailable' } }, { status: 503 }),
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Accept the suggested Mockup' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Upload unavailable');
    expect(decisions(api)).toHaveLength(0);
    expect(dirty()).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Accept the suggested Mockup' }));
    await waitFor(() => {
      expect(decisions(api)).toHaveLength(1);
    });
  });
});

// ── the save is the pane's ───────────────────────────────────────────────────

describe('PaneAssist — the save after an accept', () => {
  it('is the pane’s own PATCH; the decision is the only write to the target chat after the message', async () => {
    const { api, user, handlers } = await withProposal();
    await user.click(screen.getByRole('button', { name: 'Accept the suggested title' }));
    await waitFor(() => {
      expect(title().value).toBe(SUGGESTED_TITLE);
    });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(handlers.onSaved).toHaveBeenCalled();
    });
    const saves = api.calls.filter((c) => c.method === 'PATCH');
    expect(saves).toHaveLength(1);
    expect(saves[0]?.path).toBe(`/api/work-items/${B17}`);
    expect(saves[0]?.body).toMatchObject({ title: SUGGESTED_TITLE });
    expect(chatWrites(api)).toEqual([
      'POST /api/target-chats',
      'POST /api/conversations/:id/messages',
      'POST /api/target-chats/:id/proposals/:pid/decisions',
    ]);
  });
});

// ── no assistant ─────────────────────────────────────────────────────────────

describe('PaneAssist — no assistant assigned', () => {
  it('NO_AGENT says so in the panel, and pasting into the pane still attaches', async () => {
    const api = stubApi({ noAgent: true });
    const user = userEvent.setup();
    renderPane(STORED);
    await say(user, 'help');
    expect(await within(panel() ?? document.body).findByText("Ask can't start")).toBeTruthy();
    // The api's reason, as it said it.
    expect(within(panel() ?? document.body).getByText('No agent is assigned')).toBeTruthy();
    expect(chatWrites(api)).toEqual(['POST /api/target-chats']);

    const happened = screen.getByLabelText<HTMLTextAreaElement>('What happened');
    happened.setSelectionRange(happened.value.length, happened.value.length);
    fireEvent.paste(happened, {
      clipboardData: {
        files: [new File(['png'], 'shot.png', { type: 'image/png' })],
        types: ['Files'],
        getData: () => '',
      },
    });
    const tray = await screen.findByRole('list', { name: 'Attachments' });
    await waitFor(() => {
      expect(within(tray).getByText('shot.png')).toBeTruthy();
    });
    expect(happened.value).toContain('attachment:');
    expect(dirty()).toBe(true);
    expect(chatWrites(api)).toEqual(['POST /api/target-chats']);
  });
});

// ── its own window ───────────────────────────────────────────────────────────

describe('PaneAssist — the chat in its own window', () => {
  it('offers ⧉ once the conversation exists, opens its window from the click, one line until Bring back', async () => {
    const api = stubApi();
    const child = { focus: vi.fn(), addEventListener: vi.fn() };
    const open = vi.fn(() => child);
    vi.stubGlobal('open', open);
    const user = userEvent.setup();
    renderPane(STORED);
    await user.click(assistButton());
    // No conversation before the first message: nothing to open.
    expect(within(panel() ?? document.body).queryByTestId('conversation-popout')).toBeNull();

    await user.type(
      screen.getByPlaceholderText('Message the assistant…'),
      'the title is vague{Enter}',
    );
    await waitFor(() => {
      expect(chatWrites(api)).toHaveLength(2);
    });
    const assist = panel() ?? document.body;
    await user.click(await within(assist).findByTestId('conversation-popout'));
    expect(open).toHaveBeenCalledWith(
      `/conversations/${CHAT}`,
      `rogo-conversation-${CHAT}`,
      expect.stringContaining('popup'),
    );
    const line = within(assist).getByTestId('conversation-popped-out');
    expect(within(assist).queryByPlaceholderText('Message the assistant…')).toBeNull();

    await user.click(within(line).getByRole('button', { name: 'Bring back' }));
    expect(within(assist).queryByTestId('conversation-popped-out')).toBeNull();
    expect(within(assist).getByPlaceholderText('Message the assistant…')).toBeTruthy();
  });
});

// ── a new work item waits on its suggestions (CR-13) ─────────────────────────

const EVIDENCE = 'The worker log at 10:02';

const note = () => screen.queryByRole('button', { name: /to accept or dismiss$/ });
const createBug = () => screen.getByRole<HTMLButtonElement>('button', { name: /^Create bug/ });
const decisionsSent = (api: Api) =>
  api.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/decisions')).length;
const creates = (api: Api) =>
  api.calls.filter((c) => c.method === 'POST' && c.path === '/api/work-items');
const acceptOf = (key: string): HTMLElement => {
  const control = document.querySelector<HTMLElement>(
    `[data-slot="pane-form"] [data-assist-accept="${key}"]`,
  );
  if (control === null) throw new Error(`No Accept for ${key}`);
  return control;
};

function blur(): void {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

// The assistant proposes `proposal`; it shows once its first field has its Accept.
async function land(api: Api, proposal: TargetProposalWire): Promise<void> {
  await waitFor(() => {
    expect(socket.handlers.get('agent-session:event')?.size ?? 0).toBeGreaterThan(0);
  });
  api.state.proposals = [proposal];
  act(() => {
    for (const fn of socket.handlers.get('agent-session:event') ?? []) {
      fn(proposalEvent(proposal.changes));
    }
  });
  const [first] = Object.keys(proposal.changes);
  await waitFor(() => {
    expect(document.querySelector(`[data-assist-accept="${first ?? ''}"]`)).not.toBeNull();
  });
}

// A new Bug with its required fields written, Ask told one message.
async function newBug(user: User, api: Api): Promise<void> {
  await user.type(title(), 'Login fails');
  await user.type(screen.getByLabelText('What happened'), 'It 500s');
  await user.type(screen.getByLabelText('What should happen'), 'It logs in');
  await say(user, 'draft the rest');
  await waitFor(() => {
    expect(chatWrites(api)).toHaveLength(2);
  });
}

// A title and evidence suggested for the new Bug above.
const twoSuggested = (over: Partial<TargetProposalWire> = {}) =>
  proposalWire({
    changes: { title: SUGGESTED_TITLE, evidence: EVIDENCE },
    seen: { title: 'Login fails', evidence: null },
    ...over,
  });

describe('PaneAssist — Create waits on the suggestions', () => {
  it('neither the button, Mod+Enter nor Mod+S creates while suggestions wait', async () => {
    const api = stubApi();
    const user = userEvent.setup();
    renderPane(NEW_BUG);
    await newBug(user, api);
    await land(api, twoSuggested());

    expect(note()?.textContent).toBe('2 suggestions to accept or dismiss');
    expect(createBug().disabled).toBe(true);
    await user.click(createBug());
    blur();
    await user.keyboard('{Control>}{Enter}{/Control}');
    await user.keyboard('{Control>}s{/Control}');
    // From inside a field too.
    await user.click(screen.getByLabelText('What happened'));
    await user.keyboard('{Control>}{Enter}{/Control}');
    await user.keyboard('{Control>}s{/Control}');
    expect(creates(api)).toEqual([]);
    // Nothing was refused for a field: the draft is as it was.
    expect(screen.queryByText('Give it a title.')).toBeNull();
  });

  it('a field the form does not declare neither counts nor blocks', async () => {
    const api = stubApi();
    const user = userEvent.setup();
    renderPane(NEW_BUG);
    await newBug(user, api);
    await land(
      api,
      proposalWire({
        changes: { evidence: EVIDENCE, outOfScope: 'Billing' },
        seen: { evidence: null, outOfScope: null },
      }),
    );
    expect(note()?.textContent).toBe('1 suggestion to accept or dismiss');
    await user.click(screen.getByRole('button', { name: 'Dismiss the suggested Evidence' }));
    await waitFor(() => {
      expect(note()).toBeNull();
    });
    expect(createBug().disabled).toBe(false);
    await user.click(createBug());
    await waitFor(() => {
      expect(creates(api)).toHaveLength(1);
    });
  });

  it.each([
    'hold',
    'fail',
  ] as const)('a decision that is %s keeps the count and Create disabled', async (decisions) => {
    const api = stubApi({ decisions });
    const user = userEvent.setup();
    renderPane(NEW_BUG);
    await newBug(user, api);
    await land(api, twoSuggested());
    await user.click(screen.getByRole('button', { name: 'Dismiss the suggested Evidence' }));
    await user.click(screen.getByRole('button', { name: 'Accept the suggested title' }));
    await waitFor(() => {
      expect(decisionsSent(api)).toBe(2);
    });
    // Let anything that would settle them land.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(note()?.textContent).toBe('2 suggestions to accept or dismiss');
    expect(createBug().disabled).toBe(true);
    blur();
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(creates(api)).toEqual([]);
  });
});

describe('PaneAssist — leaving a new one while suggestions wait', () => {
  it('disables the dialog’s Create, says why, and sends nothing', async () => {
    const api = stubApi();
    const user = userEvent.setup();
    const { onClose } = renderPane(NEW_BUG);
    await newBug(user, api);
    await land(api, twoSuggested());
    // Ask shuts on the first Esc; the next asks to close the pane.
    blur();
    await user.keyboard('{Escape}');
    blur();
    await user.keyboard('{Escape}');
    const dialog = screen.getByRole('alertdialog', { name: 'Create this bug first?' });
    const create = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Create bug' });
    expect(create.disabled).toBe(true);
    expect(document.activeElement).not.toBe(create);
    expect(dialog.textContent).toContain('Accept or dismiss them before you create it');
    expect(within(dialog).getByRole('button', { name: 'Discard' })).toHaveProperty(
      'disabled',
      false,
    );
    await user.click(create);
    expect(creates(api)).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a suggestion landing while the dialog is open disables its Create', async () => {
    const api = stubApi();
    const user = userEvent.setup();
    const { onClose } = renderPane(NEW_BUG);
    await newBug(user, api);
    blur();
    await user.keyboard('{Escape}');
    blur();
    await user.keyboard('{Escape}');
    const dialog = screen.getByRole('alertdialog', { name: 'Create this bug first?' });
    const create = () =>
      within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Create bug' });
    expect(create().disabled).toBe(false);

    await land(api, twoSuggested());
    expect(create().disabled).toBe(true);
    await user.click(create());
    expect(creates(api)).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });
});

// ── every waiting suggestion can be decided ─────────────────────────────────

// A value of the field's own kind: a list for a list, an option for a choice.
function suggestion(field: FormField): unknown {
  if (field.kind === 'mockup') return MOCKUP;
  if (field.kind === 'list') return ['One criterion'];
  if (field.kind === 'select') return field.options?.at(0) ?? '';
  return `Suggested ${field.key}`;
}

describe('PaneAssist — every descriptor field can be decided', () => {
  it.each(
    workItemKindSchema.options,
  )('a new %s shows Accept and Dismiss in each of its fields', async (kind: WorkItemKind) => {
    const api = stubApi();
    const user = userEvent.setup();
    renderPane({ mode: 'new', kind, initiativeId: null });
    await say(user, 'draft it');
    await waitFor(() => {
      expect(chatWrites(api)).toHaveLength(2);
    });
    const fields = paneDescriptor(kind).fields;
    await land(
      api,
      proposalWire({
        changes: Object.fromEntries(fields.map((f) => [f.key, suggestion(f)])),
        seen: {},
      }),
    );
    for (const f of fields) {
      const own = document.querySelector<HTMLElement>(
        `[data-slot="pane-form"] [data-field="${f.key}"]`,
      );
      if (own === null) throw new Error(`No assisted field ${f.key} on a ${kind}`);
      expect(within(own).getByRole('button', { name: /^Accept the suggested / })).toBeTruthy();
      expect(within(own).getByRole('button', { name: /^Dismiss the suggested / })).toBeTruthy();
    }
    const count = fields.length;
    expect(note()?.textContent).toBe(
      `${String(count)} ${count === 1 ? 'suggestion' : 'suggestions'} to accept or dismiss`,
    );
  });
});

const FOLDED = [
  { kind: 'epic', key: 'outOfScope', label: 'Out of scope' },
  { kind: 'request', key: 'why', label: 'Why it matters' },
  { kind: 'bug', key: 'evidence', label: 'Evidence' },
  { kind: 'tech_debt', key: 'proposedFix', label: 'Proposed fix' },
  { kind: 'request', key: 'guidance', label: 'Proposed approach — strong default, not binding' },
] as const;

describe('PaneAssist — a folded field with a suggestion', () => {
  it.each(FOLDED)('opens a $kind’s $label, and keeps it open once dismissed', async (spec) => {
    const api = stubApi();
    const user = userEvent.setup();
    renderPane({ mode: 'new', kind: spec.kind, initiativeId: null });
    expect(screen.getByRole('button', { name: spec.label })).toBeTruthy();
    await say(user, 'draft it');
    await waitFor(() => {
      expect(chatWrites(api)).toHaveLength(2);
    });
    await land(
      api,
      proposalWire({ changes: { [spec.key]: 'Suggested' }, seen: { [spec.key]: null } }),
    );
    expect(screen.queryByRole('button', { name: spec.label })).toBeNull();
    await user.click(screen.getByRole('button', { name: `Dismiss the suggested ${spec.label}` }));
    await waitFor(() => {
      expect(note()).toBeNull();
    });
    // Still open, empty, where the person was.
    expect(screen.getByLabelText<HTMLTextAreaElement>(spec.label).value).toBe('');
    expect(screen.queryByRole('button', { name: spec.label })).toBeNull();
  });

  it('keeps an accepted one open with its value', async () => {
    const api = stubApi();
    const user = userEvent.setup();
    renderPane({ mode: 'new', kind: 'request', initiativeId: null });
    await say(user, 'draft it');
    await waitFor(() => {
      expect(chatWrites(api)).toHaveLength(2);
    });
    await land(api, proposalWire({ changes: { why: 'Unblocks billing' }, seen: { why: null } }));
    await user.click(screen.getByRole('button', { name: 'Accept the suggested Why it matters' }));
    await waitFor(() => {
      expect(note()).toBeNull();
    });
    expect(screen.getByLabelText<HTMLTextAreaElement>('Why it matters').value).toBe(
      'Unblocks billing',
    );
  });

  it('folds again for the next draft after Create another', async () => {
    const api = stubApi();
    const user = userEvent.setup();
    renderPane(NEW_BUG);
    await newBug(user, api);
    await land(api, proposalWire({ changes: { evidence: EVIDENCE }, seen: { evidence: null } }));
    await user.click(screen.getByRole('button', { name: 'Dismiss the suggested Evidence' }));
    await waitFor(() => {
      expect(note()).toBeNull();
    });
    expect(screen.getByLabelText('Evidence')).toBeTruthy();

    await user.click(screen.getByRole('checkbox', { name: 'Create another' }));
    await user.click(createBug());
    await waitFor(() => {
      expect(creates(api)).toHaveLength(1);
    });
    await waitFor(() => {
      expect(title().value).toBe('');
    });
    expect(screen.queryByLabelText('Evidence')).toBeNull();
    expect(screen.getByRole('button', { name: 'Evidence' })).toBeTruthy();
  });
});

const CHOICE = [
  { kind: 'bug', key: 'severity', label: 'severity', value: 'critical', seen: 'medium' },
  { kind: 'request', key: 'requestType', label: 'type', value: 'chore', seen: null },
  { kind: 'tech_debt', key: 'category', label: 'category', value: 'security', seen: null },
] as const;

describe('PaneAssist — the kind’s choice', () => {
  it.each(CHOICE)('a $kind’s $key is accepted into the draft', async (spec) => {
    const api = stubApi();
    const user = userEvent.setup();
    renderPane({ mode: 'new', kind: spec.kind, initiativeId: null });
    await say(user, 'draft it');
    await waitFor(() => {
      expect(chatWrites(api)).toHaveLength(2);
    });
    await land(
      api,
      proposalWire({ changes: { [spec.key]: spec.value }, seen: { [spec.key]: spec.seen } }),
    );
    await user.click(screen.getByRole('button', { name: `Accept the suggested ${spec.label}` }));
    await waitFor(() => {
      expect(note()).toBeNull();
    });
    expect(decisions(api)).toEqual([{ field: spec.key, outcome: 'accepted', value: spec.value }]);
    // The draft holds it, as the assistant now reads it.
    await user.type(screen.getByPlaceholderText('Message the assistant…'), 'and now?{Enter}');
    await waitFor(() => {
      expect(chatCalls(api).filter((c) => c.path.endsWith('/messages'))).toHaveLength(2);
    });
    const last = chatCalls(api).findLast((c) => c.path.endsWith('/messages'));
    expect(last?.body?.['context']).toMatchObject({ state: { [spec.key]: spec.value } });
  });
});

// ── the note jumps to the first waiting suggestion ───────────────────────────

// Ask as the narrow modal: a native <dialog> with no name of its own.
const assistDialog = () => document.querySelector('dialog[open][data-slot="dialog"]');

// jsdom scrolls nothing: the form's region records where it was asked to go.
const scrolled = vi.fn();
const narrow = () => {
  const query = (media: string) => ({
    matches: false,
    media,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  });
  vi.stubGlobal('matchMedia', query);
};

describe('PaneAssist — the note jumps to the first waiting suggestion', () => {
  beforeEach(() => {
    scrolled.mockClear();
    Element.prototype.scrollTo = scrolled;
  });

  it('focuses the topmost Accept in the form, whatever order the proposals came in', async () => {
    const api = stubApi();
    const user = userEvent.setup();
    renderPane(NEW_BUG);
    await newBug(user, api);
    // Proposed bottom-first: evidence, then the title.
    await land(
      api,
      proposalWire({
        changes: { evidence: EVIDENCE, title: SUGGESTED_TITLE },
        seen: { evidence: null, title: 'Login fails' },
      }),
    );
    const before = creates(api).length;
    await user.click(note() ?? document.body);
    expect(document.activeElement).toBe(acceptOf('title'));
    // The form's own region scrolled; nothing was accepted.
    const form = document.querySelector('[data-slot="pane-form"]');
    expect(scrolled.mock.contexts).toEqual([form]);
    expect(decisions(api)).toEqual([]);
    expect(creates(api)).toHaveLength(before);
  });

  it('skips a field settled meanwhile for the next one', async () => {
    const api = stubApi();
    const user = userEvent.setup();
    renderPane(NEW_BUG);
    await newBug(user, api);
    await land(api, twoSuggested());
    await user.click(screen.getByRole('button', { name: 'Dismiss the suggested title' }));
    await waitFor(() => {
      expect(note()?.textContent).toBe('1 suggestion to accept or dismiss');
    });
    await user.click(note() ?? document.body);
    expect(document.activeElement).toBe(acceptOf('evidence'));
  });

  it('never takes another AssistedField on the page', async () => {
    const elsewhere: FormAssist = {
      pending: (field) =>
        field === 'title'
          ? { proposalId: 'p-x', field, value: 'Elsewhere', rationale: '', changedSince: false }
          : null,
      pendingFields: ['title'],
      accept: vi.fn(() => Promise.resolve()),
      dismiss: vi.fn(() => Promise.resolve()),
    };
    const api = stubApi();
    const user = userEvent.setup();
    renderPane(
      NEW_BUG,
      <FormAssistProvider value={elsewhere}>
        <AssistedField name="title" label="other title">
          <p>another form</p>
        </AssistedField>
      </FormAssistProvider>,
    );
    await newBug(user, api);
    await land(
      api,
      proposalWire({
        changes: { evidence: EVIDENCE, title: SUGGESTED_TITLE },
        seen: { evidence: null, title: 'Login fails' },
      }),
    );
    await user.click(note() ?? document.body);
    expect(document.activeElement).toBe(acceptOf('title'));
    expect(document.activeElement).not.toBe(
      screen.getByRole('button', { name: 'Accept the suggested other title' }),
    );
  });

  it('closes the narrow Ask dialog first, and focuses Accept after the toggle took focus back', async () => {
    narrow();
    const api = stubApi();
    const user = userEvent.setup();
    renderPane(NEW_BUG);
    await newBug(user, api);
    await land(api, twoSuggested());
    expect(assistDialog()).not.toBeNull();

    const focused: Element[] = [];
    const record = (event: FocusEvent): void => {
      if (event.target instanceof Element) focused.push(event.target);
    };
    document.addEventListener('focusin', record);
    fireEvent.click(note() ?? document.body);
    expect(assistDialog()).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(acceptOf('title'));
    });
    document.removeEventListener('focusin', record);
    // The toggle took focus back first; Accept took it last, and kept it.
    expect(focused).toContain(assistButton());
    expect(focused.indexOf(assistButton())).toBeLessThan(focused.lastIndexOf(acceptOf('title')));
    expect(focused.at(-1)).toBe(acceptOf('title'));
  });

  it('a pane gone before the frame does no jump', async () => {
    narrow();
    const api = stubApi();
    const user = userEvent.setup();
    renderPane(NEW_BUG);
    await newBug(user, api);
    await land(api, twoSuggested());
    const frames: number[] = [];
    const request = globalThis.requestAnimationFrame.bind(globalThis);
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
      const id = request(fn);
      frames.push(id);
      return id;
    });
    const cancel = vi.spyOn(globalThis, 'cancelAnimationFrame');
    fireEvent.click(note() ?? document.body);
    expect(frames).toHaveLength(1);
    cleanup();
    expect(cancel).toHaveBeenCalledWith(frames[0]);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    expect(scrolled).not.toHaveBeenCalled();
    cancel.mockRestore();
  });
});
