// A new work item waits on its Ask suggestions (CR-13), in a real browser
// (test/e2e/work-tracking/assist-waiting.spec.ts, moved), wide (1280px, Ask docked beside the
// form) and narrow (700px, Ask a modal dialog), in a window short enough that the form scrolls.
// The assistant proposes the evidence, then the title — bottom first. While both wait, Create is
// disabled and the footer says "2 suggestions to accept or dismiss"; a click on that note scrolls
// the form's own region (its scrollTop moves, the page's and Ask's do not) and puts focus on the
// topmost waiting Accept, the title's, whatever order they came in. Accept and Dismiss settle them,
// the note goes, Create is enabled and creates the work item with the accepted title.
//
// What jsdom cannot show is proved here: real layout, real scrolling, real focus. The Work items
// page and its pane are the real ones; the api and the assistant's session are stubbed — the
// proposal lands as its `target.proposal` event on the socket, the conversation read back with it
// (`PaneAssistPanel.spec.tsx`, `paneWaiting.spec.ts` prove every submit path and kind).

import type {
  ChoicesResponse,
  TargetChatWire,
  TargetProposalWire,
  WorkItemListResponse,
} from '@rogo/api-schemas';
import { render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { inViewport, nth, TestShell } from '../../../../test/browser/layout';
import {
  ApiProviders,
  body,
  fakeSocket,
  type StubRequest,
  stubApi,
  stubTenant,
} from '../../../../test/test-kit/stub-api';

import type { WorkItemsPageData } from './pageData';
import { WorkItemsPage } from './WorkItemsPage';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/work-items',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock(
  '@/shared/lib/socketClient',
  async () => (await import('../../../../test/test-kit/stub-api')).socketClientMock,
);

const TENANT = stubTenant();
const ME = 'operator@shyfox.ai';
const PRODUCT = '00000000-0000-4000-8000-000000000101';
const PROJECT_ID = '00000000-0000-4000-8000-000000000111';
const PROJECT = 'Test Project';
const REPOSITORY = '00000000-0000-4000-8000-000000000121';
const AGENT = '00000000-0000-4000-8000-000000000201';
const CHAT = '00000000-0000-4000-8000-000000000301';
const PROPOSAL = '00000000-0000-4000-8000-000000000401';
const T0 = '2026-10-01T10:00:00.000Z';

const ASK = 'Draft the rest';
const TYPED_TITLE = 'Login fails';
const PROPOSED_TITLE = 'Login fails after a password reset';
const EVIDENCE = 'The auth log at 10:02 shows a 500 on /session.';

const WIDTHS = [
  { name: 'wide', width: 1280, modal: false },
  { name: 'narrow', width: 700, modal: true },
] as const;
// Short enough that the form overflows its region at either width.
const HEIGHT = 560;

// The customer has two projects, so the create is refused without one picked.
const CHOICES: ChoicesResponse = {
  products: [
    {
      id: PRODUCT,
      name: 'Test Product',
      projects: [
        { id: PROJECT_ID, name: PROJECT, repositories: [{ id: REPOSITORY, name: 'sample-repo' }] },
        {
          id: '00000000-0000-4000-8000-000000000112',
          name: 'Other Project',
          repositories: [],
        },
      ],
    },
  ],
  initiatives: [],
};

const EMPTY: WorkItemListResponse = {
  data: [],
  total: 0,
  customerTotal: 0,
  counts: { kind: {}, status: {}, functionalArea: {}, project: {}, createdBy: {} },
  names: { projects: {}, functionalAreas: {}, systems: {} },
};

function chatWire(proposals: readonly TargetProposalWire[]): TargetChatWire {
  return {
    id: CHAT,
    type: 'work_item',
    customerId: TENANT.customerId,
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

// Bottom first: the evidence, then the title.
const CHANGES = { evidence: EVIDENCE, title: PROPOSED_TITLE };

function proposalWire(): TargetProposalWire {
  return {
    id: PROPOSAL,
    conversationId: CHAT,
    changes: CHANGES,
    rationale: 'Says what broke, and shows it.',
    descriptorVersion: 4,
    seen: { evidence: null, title: TYPED_TITLE },
    decisions: [],
    status: 'pending',
    createdAt: T0,
  };
}

interface Decision {
  readonly field: string;
  readonly outcome: 'accepted' | 'dismissed';
  readonly value?: unknown;
}

// One field's decision on a proposal, and its status as the api derives it.
function decided(
  proposal: TargetProposalWire,
  { field, outcome, value }: Decision,
): TargetProposalWire {
  const decisions = [
    ...proposal.decisions,
    { field, outcome, ...(value !== undefined && { value }), decidedBy: ME, decidedAt: T0 },
  ];
  const settled = new Set(decisions.map((d) => d.field));
  const open = Object.keys(proposal.changes).some((f) => !settled.has(f));
  return { ...proposal, decisions, status: open ? 'pending' : 'decided' };
}

// The api: the page's reads, the pane's create, and one target chat whose proposal is held in
// `chat.proposals` (empty until the assistant proposes); a decision is recorded on it.
function stubPageApi() {
  const chat = { proposals: [] as TargetProposalWire[] };
  const decide = ({ body: sent }: StubRequest) => {
    chat.proposals = chat.proposals.map((p) => decided(p, sent as Decision));
    return chat.proposals[0];
  };
  const api = stubApi()
    .on('GET /*', null)
    .on('GET /api/work-item-proposals', [])
    .on('GET /api/attachments', [])
    .on('GET /api/work-items/aids/*', { suggestions: [] })
    .on('POST /api/target-chats', body({ data: chatWire([]) }, 201))
    // A later route wins: the conversation's own read after the routes under it.
    .on('GET /api/target-chats/:id/*', { ticketId: `target-chat:${CHAT}`, events: [], cursor: 0 })
    .on('GET /api/target-chats/:id', () => chatWire(chat.proposals))
    .on('POST /api/target-chats/:id/proposals/*', decide)
    .on('POST /api/conversations/:id/messages', body({ data: { outcome: 'sent' } }, 202))
    .on('GET /api/conversations/:id/events', {
      ticketId: `target-chat:${CHAT}`,
      events: [],
      cursor: 0,
    })
    .on('POST /api/work-items', ({ body: sent }: StubRequest) =>
      body(
        {
          data: {
            id: '00000000-0000-4000-8000-0000000009b1',
            number: 990,
            displayNumber: 'B-990',
            ...(sent as object),
          },
        },
        201,
      ),
    )
    .install();
  return { api, chat };
}

function renderPage() {
  const props: WorkItemsPageData = {
    tenant: TENANT,
    me: ME,
    filters: {
      statuses: ['todo', 'in_progress'],
      kinds: [],
      functionalAreas: [],
      projectIds: [],
      createdBy: [],
      q: '',
    },
    filtersInUrl: false,
    list: EMPTY,
    allItems: [],
    choices: CHOICES,
    functionalAreas: { repositories: [], unknownRepositoryIds: [] },
    open: null,
    folded: [],
  };
  render(
    <ApiProviders tenant={TENANT}>
      <TestShell>
        <WorkItemsPage {...props} />
      </TestShell>
    </ApiProviders>,
  );
}

// The assistant's turn, as the scripted session runner plays it: it says a line, proposes (the
// conversation holds the proposal, its event lands on the socket) and ends its turn.
function propose(chat: { proposals: TargetProposalWire[] }): void {
  chat.proposals = [proposalWire()];
  const base = { ticketId: `target-chat:${CHAT}`, turnId: 't1', ts: T0 };
  const turn = [
    {
      kind: 'agent.text',
      actor: 'agent',
      refId: 'm1',
      text: 'Here is the evidence, and a sharper title.',
      state: 'done',
    },
    {
      kind: 'target.proposal',
      actor: 'agent',
      proposalId: PROPOSAL,
      changes: CHANGES,
      rationale: 'Says what broke, and shows it.',
    },
    { kind: 'session.status', actor: 'system', status: 'idle' },
  ];
  for (const [index, event] of turn.entries()) {
    fakeSocket.push('agent-session:event', {
      ...base,
      ...event,
      id: `evt-${String(index + 1)}`,
      seq: index + 1,
    });
  }
}

// Every scroll offset that is not the form's: the page's, and each element of Ask's.
function otherScrolls(): number[] {
  const assist = document.querySelector('[data-testid="pane-assist"]');
  const inAssist = assist === null ? [] : [assist, ...assist.querySelectorAll('*')];
  return [
    globalThis.scrollX,
    globalThis.scrollY,
    document.scrollingElement?.scrollTop ?? 0,
    ...inAssist.map((element) => element.scrollTop),
  ];
}

// The socket is not reset between the cases: the app keeps one listener per event on it for the
// tab's life (as the real socket would), and an unmounted view takes its own handlers off.
beforeEach(() => {
  localStorage.clear();
  fakeSocket.connected = true;
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('a new work item waits on its Ask suggestions', () => {
  it.each(
    WIDTHS,
  )('$name ($width px): Create waits, the note scrolls the form to the topmost Accept, then it creates', async (size) => {
    await page.viewport(size.width, HEIGHT);
    const { api, chat } = stubPageApi();
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'New' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /^Bug/ }));
    const pane = await screen.findByRole('region', { name: /^New bug$/i });
    const inPane = within(pane);
    await userEvent.fill(inPane.getByRole('textbox', { name: 'Title' }), TYPED_TITLE);
    await userEvent.fill(inPane.getByLabelText('What happened'), 'It 500s after a reset.');
    await userEvent.fill(inPane.getByLabelText('What should happen'), 'It logs in.');
    const project = inPane.getByRole('button', { name: 'Project' });
    if (!project.textContent.includes(PROJECT)) {
      await userEvent.click(project);
      await userEvent.click(screen.getByRole('option', { name: new RegExp(PROJECT) }));
    }
    await waitFor(() => {
      expect(project.textContent).toContain(PROJECT);
    });

    // Ask: docked beside the form when wide, a modal dialog when narrow. Narrow, the pane is
    // itself a dialog holding Ask's, so both contain the chat: Ask's is the nested, last one.
    await userEvent.click(inPane.getByRole('button', { name: 'Ask' }));
    const assist = (): HTMLElement =>
      size.modal
        ? nth(
            screen
              .getAllByRole('dialog')
              .filter((d) => within(d).queryByTestId('target-chat') !== null),
            -1,
          )
        : screen.getByRole('complementary', { name: 'Ask' });
    await waitFor(() => {
      expect(within(assist()).getByTestId('target-chat')).toBeTruthy();
    });
    const composer = within(assist()).getByTestId('composer-input');
    await userEvent.fill(composer, ASK);
    await userEvent.keyboard('{Enter}');
    await waitFor(() => {
      expect(api.callsTo('POST /api/conversations/:id/messages')).toHaveLength(1);
    });
    expect(api.last('POST /api/conversations/:id/messages')?.body).toMatchObject({
      text: ASK,
    });
    await waitFor(() => {
      expect(fakeSocket.listening('agent-session:event')).toBeGreaterThan(0);
    });
    propose(chat);

    const form = pane.querySelector<HTMLElement>('[data-slot="pane-form"]');
    if (form === null) throw new Error('no pane form');
    const accept = (field: string) =>
      form.querySelector<HTMLElement>(`[data-assist-accept="${field}"]`);
    await waitFor(() => {
      expect(accept('title')).not.toBeNull();
    });
    expect(form.querySelectorAll('[data-assist-accept="evidence"]')).toHaveLength(1);
    // The turn is over, so the thread no longer scrolls itself.
    await waitFor(() => {
      expect(within(assist()).getByTestId('conversation-status').textContent).toContain(
        'Your turn',
      );
    });
    // The narrow dialog covers the footer: the person closes it to reach the note.
    if (size.modal) {
      const close = within(assist()).getAllByRole('button', { name: 'Close' })[0];
      if (close === undefined) throw new Error('no Close');
      await userEvent.click(close);
      await waitFor(() => {
        expect(screen.queryAllByTestId('target-chat')).toHaveLength(0);
      });
    }

    // Waiting: Create disabled, the count beside it.
    const create = inPane.getByRole<HTMLButtonElement>('button', { name: /^Create bug/ });
    expect(create.disabled).toBe(true);
    const note = inPane.getByRole('button', { name: '2 suggestions to accept or dismiss' });
    expect(inViewport(note)).toBe(true);

    // The form's region scrolls; from its bottom, the jump must move it back up to the title.
    expect(form.scrollHeight - form.clientHeight).toBeGreaterThan(0);
    // Narrow: New work item's fixed-height body contains the pane's own scroller.
    if (size.modal) {
      const dialogBody = pane.closest('[data-new-work-item]')?.parentElement;
      if (dialogBody === null || dialogBody === undefined) throw new Error('no dialog body');
      expect(dialogBody.scrollHeight).toBe(dialogBody.clientHeight);
    }
    form.scrollTop = form.scrollHeight;
    const before = form.scrollTop;
    expect(before).toBeGreaterThan(0);
    const others = otherScrolls();

    await userEvent.click(note);
    await waitFor(() => {
      expect(document.activeElement).toBe(accept('title'));
    });
    await waitFor(() => {
      expect(form.scrollTop).toBeLessThan(before);
    });
    expect(otherScrolls()).toEqual(others);
    const title = accept('title');
    if (title === null) throw new Error('no title Accept');
    expect(inViewport(title)).toBe(true);
    // Jumping decided nothing.
    expect(note.isConnected).toBe(true);

    // Settled: the count goes, Create is enabled, and creates with the accepted title.
    await userEvent.click(title);
    await waitFor(() => {
      expect(
        inPane.getByRole('button', { name: '1 suggestion to accept or dismiss' }),
      ).toBeTruthy();
    });
    expect(create.disabled).toBe(true);
    await userEvent.click(inPane.getByRole('button', { name: 'Dismiss the suggested Evidence' }));
    await waitFor(() => {
      expect(inPane.queryByRole('button', { name: /to accept or dismiss$/ })).toBeNull();
    });
    expect(create.disabled).toBe(false);
    await userEvent.click(create);
    await waitFor(() => {
      expect(api.callsTo('POST /api/work-items')).toHaveLength(1);
    });
    expect(api.last('POST /api/work-items')?.body).toMatchObject({
      kind: 'bug',
      title: PROPOSED_TITLE,
      evidence: null,
    });
  });
});
