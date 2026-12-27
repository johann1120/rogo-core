// @vitest-environment jsdom
// The intake's room for a rework of an Epic's plan (stage 4, 9b): the header says "Intake 2:
// rework the plan" and that the proposal waits for review; the reason opens the conversation; the
// proposal reads against the Epic — why, the decisions and contracts that change, each draft
// kept, restated or dropped by name, the new ones, the started one told what changes, v1 and v2
// side by side — and nothing changes until Approve plan v2, after which the footer says what was
// recorded, restated, cancelled, created, told and started. A shaping intake looks and reads as
// it did: progress, "Intake 1" beside the title, its own proposal with its main action in the
// header, and nothing read about an Epic. The room is rendered as the intake's page docks it
// (conversation-windows 3.4): intake's one view, by the conversation's id, reading the
// conversation, the work item and the repositories itself.

import type { IntakeDetail, Proposal, WorkItem } from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { projectSession } from '@/agent-execution/components/agent-session/projection';
import type { SessionApi } from '@/agent-execution/components/agent-session/useSession';
import type { ConversationApi } from '@/agent-execution/components/conversation/useConversation';
import { expectFolded } from '@/shared/lib/__fixtures__/brief';
import { BrowserApiProvider } from '@/shared/lib/browserApi';
import {
  CR,
  CUSTOMER,
  E3,
  EPIC_AFTER,
  EPIC_BEFORE,
  EPIC_ITEM,
  entry,
  INTAKE_1,
  INTAKE_1_DETAIL,
  INTAKE_1_VIEW,
  INTAKE_2,
  INTAKE_2_RECORDS,
  intakeView,
  REASON,
  REWORK_PROPOSAL,
  reworkDetail,
  T1,
  viewRead,
} from './__fixtures__/rework';

import { IntakeView } from './IntakeView';

const nav = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => nav,
  usePathname: () => '/work-items/E-3/intake/2',
  useSearchParams: () => new URLSearchParams(),
}));

const session: SessionApi = {
  projection: projectSession([]),
  events: [],
  appendOptimistic: vi.fn(),
  started: false,
  connected: false,
  reconnecting: false,
  stopped: false,
  error: null,
  pace: 'idle',
  send: vi.fn(() => true),
  answerQuestion: vi.fn(),
  answerQuestions: vi.fn(),
  answerPermission: vi.fn(),
  interrupt: vi.fn(),
};
// The intake's conversation (03 1.3): the base's hook over the session above.
const conversation: ConversationApi = {
  id: null,
  sessionKey: null,
  state: null,
  session,
  projection: session.projection,
  liveState: { state: 'none', label: '' },
  failed: new Map(),
  error: null,
  send: vi.fn(() => Promise.resolve(true)),
  answer: vi.fn(() => Promise.resolve(true)),
  retry: vi.fn(() => Promise.resolve(true)),
};
vi.mock('@/agent-execution/components/conversation/useConversation', () => ({
  useConversation: () => conversation,
}));
vi.mock(
  '@/change-requests/components/high-level-design/HighLevelDesign',
  async () =>
    import('@/change-requests/components/high-level-design/__fixtures__/high-level-design-stub'),
);

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

// The intake's page: its one view, docked, by the conversation's id; resolved once the room shows.
async function renderView(): Promise<void> {
  render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <IntakeView conversationId={INTAKE_2} placement="dock" />
    </BrowserApiProvider>,
  );
  await screen.findByTestId('intake-view');
}

// The rework's reads; approve moves everything on to after it.
function stubRework(unapproved: IntakeDetail = reworkDetail()) {
  const state = { approved: false };
  const fetch = vi.fn((input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const json = (data: unknown) => Promise.resolve(Response.json({ data }));
    const read = viewRead(url, EPIC_ITEM);
    if (read !== undefined) return json(read);
    if (url.endsWith(`/intakes/${INTAKE_2}/approve`) && init.method === 'POST') {
      state.approved = true;
      return json(
        INTAKE_2_RECORDS.map((row) => ({
          key: row.key,
          changeRequestId: row.changeRequestId,
          started: row.startedAt !== null,
        })),
      );
    }
    if (url.includes(`/api/work-items/${E3}/change-requests?`)) {
      return json(state.approved ? EPIC_AFTER : EPIC_BEFORE);
    }
    if (url.includes('/api/cr-intake/intakes?')) return json([INTAKE_1_VIEW, intakeView()]);
    if (url.includes(`/intakes/${INTAKE_1}?`)) return json(INTAKE_1_DETAIL);
    if (url.includes(`/intakes/${INTAKE_2}/behind?`)) return json([]);
    if (url.includes(`/intakes/${INTAKE_2}?`)) {
      return json(
        state.approved
          ? reworkDetail(
              { changeRequests: INTAKE_2_RECORDS },
              { status: 'approved', approvedAt: T1 },
            )
          : unapproved,
      );
    }
    return Promise.resolve(Response.json({ error: { code: 'NOT_STUBBED' } }, { status: 500 }));
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const proposal = () => screen.getByRole('region', { name: 'Proposal' });
const part = (name: string) => within(proposal()).getByRole('region', { name });

describe('IntakeWorkspace — a rework of E-3’s plan', () => {
  it('says what it is, and opens the conversation with its reason', async () => {
    stubRework();
    await renderView();
    const header = screen.getByRole('banner');
    expect(within(header).getByRole('heading', { level: 1, name: 'Partial refunds' })).toBeTruthy();
    expect(within(header).getByText('Intake 2: rework the plan')).toBeTruthy();
    expect(within(header).getByText('Proposal ready for your review')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Intake progress' })).toBeNull();

    const conversation = screen.getByRole('region', { name: 'Conversation with the analyst' });
    expect(within(conversation).getByTestId('owner-message').textContent).toContain(REASON);
    await screen.findByText('Plan v2');
  });

  it('reads the proposal against the Epic: why, the plan’s changes, each draft by name, new, started', async () => {
    stubRework();
    await renderView();
    expect(await within(proposal()).findByText(/replaces v1 of/)).toBeTruthy();
    expect(
      within(proposal()).getByText('2 new, 1 restated, 1 kept, 1 dropped, 1 started told'),
    ).toBeTruthy();

    expect(within(part('Why')).getByText(REASON)).toBeTruthy();

    const changes = part('What changes in the plan');
    const ed1 = within(changes)
      .getByText('Refund amounts: Minor units, as CR-9 stores captures')
      .closest('li');
    expect(ed1?.textContent).toContain('v1: Refund amounts: Decimals with two places');
    expect(ed1?.textContent).toContain('Changed');
    expect(
      within(changes).getByText('Ledger postings: Through the one writer CR-12 adds').closest('li')
        ?.textContent,
    ).toContain('Added');

    const drafts = part('Drafts');
    const cr7 = within(drafts).getByRole('article', { name: /CR-7/ });
    expect(within(cr7).getByText('Restate')).toBeTruthy();
    const terms = within(cr7).getAllByRole('term');
    const said = (term: string) =>
      terms.find((t) => t.textContent === term)?.nextElementSibling?.textContent;
    expect(said('Was')).toBe('The dialog sends the amount the merchant types');
    expect(said('Now')).toBe('The dialog sends amount_minor');
    expect(said('Functional areas')).toBe('payments, unchanged');
    const cr8 = within(drafts).getByRole('article', { name: /CR-8/ });
    expect(within(cr8).getByText('Keep')).toBeTruthy();
    const cr10 = within(drafts).getByRole('article', { name: /CR-10/ });
    expect(within(cr10).getByText('Drop')).toBeTruthy();
    expect(
      within(cr10).getByText(
        'It comes after CR-6, which failed. Cancelled with this rework’s reason.',
      ),
    ).toBeTruthy();

    const created = part('New change requests');
    expect(within(created).getByRole('article', { name: /C4 Refund postings/ })).toBeTruthy();
    expect(within(created).getByText('Comes after C4. Covers DW3.')).toBeTruthy();

    const started = part('Started change requests');
    const cr5 = within(started).getByRole('article', { name: /CR-5/ });
    expect(cr5.textContent).toContain('Affected: Refund amounts are in minor units.');
    expect(cr5.textContent).toContain(
      'Once approved, the Dispatcher shows CR-5 out of date against v2',
    );
    expect(within(cr5).getByText('Waiting for you')).toBeTruthy();
  });

  // The analyst's `verdict.reason` when it proposes no new plan: its summary
  // as the line, the rest folded.
  it('says the analyst proposes no new plan, the reason’s summary first and the rest folded', async () => {
    const deferred = reworkDetail({
      proposal: {
        intakeId: INTAKE_2,
        version: 4,
        proposal: {
          ...REWORK_PROPOSAL,
          verdict: {
            outcome: 'defer',
            reason: ['The plan already settles refunds.', 'Rework it after CR-6 lands.'],
          },
        },
        changed: [],
        submitted: true,
        createdAt: T1,
      },
    });
    stubRework(deferred);
    await renderView();
    const banner = (await screen.findByText('The analyst proposes no new plan')).closest('div');
    if (banner === null) throw new Error('no no-new-plan banner');
    expectFolded('The plan already settles refunds.', ['Rework it after CR-6 lands.'], banner);
  });

  // high-level-design 8.3: one click from the first screen, in the strip; a rework is answered in
  // the conversation, so no comment on it and no changed mark, and the fold holds no second one.
  it('opens the new plan’s high-level design from the strip in one click', async () => {
    const user = userEvent.setup();
    stubRework();
    await renderView();
    const strip = (await within(proposal()).findByText(/replaces v1 of/)).parentElement;
    if (strip === null) throw new Error('no strip');
    const open = within(strip).getByRole('button', { name: 'High-level design' });
    expect(
      within(proposal()).getAllByRole('button', { name: 'High-level design', hidden: true }),
    ).toHaveLength(1);
    expect(within(proposal()).queryByRole('region', { name: 'High-level design' })).toBeNull();
    await user.click(open);
    const article = screen.getByRole('article', { name: 'High-level design' });
    expect(
      within(article).getByText('Partial refunds move to minor units, as CR-9 stores captures.'),
    ).toBeTruthy();
    // The waves' keys, named as the plan's own wave rows name them.
    const members = within(article).getByRole('list', { name: 'Wave members' });
    expect(
      within(members)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'CR-5: Partial refunds in the refund API',
      'CR-7: Refund dialog on the payment page',
      'CR-8: Refund events to merchant webhooks',
      'C4: Refund postings through the one ledger writer',
      'C5: Refunds on the monthly statement, read from the ledger',
    ]);
    expect(screen.getByText('Plan v2: E-3’s high-level design')).toBeTruthy();
  });

  it('sets v1 and v2 side by side', async () => {
    stubRework();
    await renderView();
    const compare = await within(proposal()).findByRole('region', { name: 'The plan, v1 and v2' });
    const v1 = within(compare).getByRole('region', { name: 'Plan v1' });
    expect(v1.textContent).toContain('intake 1');
    expect(within(v1).getByText('failed')).toBeTruthy();
    const v2 = within(compare).getByRole('region', { name: 'Plan v2' });
    expect(
      within(v2)
        .getAllByText(/^Wave /)
        .map((w) => w.textContent),
    ).toEqual(['Wave 1', 'Wave 2', 'Wave 3']);
    expect(within(v2).getByText('restated')).toBeTruthy();
    expect(within(v2).getByText('affected')).toBeTruthy();
    expect(within(v2).getAllByText('new')).toHaveLength(2);
    expect(
      within(within(v2).getByRole('listitem', { name: 'Dropped' })).getByText('dropped'),
    ).toBeTruthy();
  });

  it('changes nothing until Approve plan v2, then says what it did', async () => {
    const user = userEvent.setup();
    const fetch = stubRework();
    await renderView();
    // Plan step 1.8: approving the plan starts nothing; the Dispatcher or the person does.
    expect(
      await screen.findByText(
        'Approving records plan v2, restates CR-7, cancels CR-10 with the reason, creates 2 new change requests with what they come after, and tells CR-5 what changes. It starts nothing: the Dispatcher starts each change request when its turn comes, or you do.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to E-3' }).getAttribute('href')).toBe(
      '/work-items?item=E-3',
    );
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);

    await user.click(screen.getByRole('button', { name: /Approve plan v2/ }));
    const approve = fetch.mock.calls.find(([url]) => String(url).endsWith('/approve'));
    expect(JSON.parse(approve?.[1]?.body as string)).toEqual({ customerId: CUSTOMER, version: 4 });
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe(
        'Plan v2 recorded: CR-7 restated, CR-10 cancelled with the reason, CR-17 and CR-18 created. The Dispatcher shows CR-5 out of date against v2. CR-17 started; the others wait their turn.',
      );
    });
    expect(CR[17]).toBeTruthy();
  });
});

describe('IntakeWorkspace — a shaping intake is as it was', () => {
  const request: WorkItem = {
    ...EPIC_ITEM,
    kind: 'request',
    displayNumber: 'RQ-22',
    title: 'Reopen a change request',
    requestType: null,
    why: null,
  };
  const shaped: Proposal = {
    verdict: { outcome: 'proceed', reason: ['r'] },
    understood: ['An operator reopens a cancelled change request.'],
    changeRequests: [entry('C1', 'Reopen a change request')],
    decisions: [],
    notes: {},
    needs: entry('C1', 'Reopen a change request').requirements,
  };
  const detail: IntakeDetail = reworkDetail(
    {
      proposal: {
        intakeId: INTAKE_2,
        version: 2,
        proposal: shaped,
        changed: [],
        submitted: true,
        createdAt: T1,
      },
    },
    {
      purpose: 'shape',
      reason: null,
      failureReason: null,
      kind: 'request',
      workItemRef: 'RQ-22',
      number: 1,
      submittedVersion: 2,
    },
  );

  it('shows its progress, "Intake 1" beside the title, its own proposal, and reads nothing of an Epic', async () => {
    const fetch = vi.fn((input: string | URL) => {
      const url = String(input);
      const read = viewRead(url, request);
      if (read !== undefined) return Promise.resolve(Response.json({ data: read }));
      if (url.includes('/behind?')) return Promise.resolve(Response.json({ data: [] }));
      return Promise.resolve(Response.json({ data: detail }));
    });
    vi.stubGlobal('fetch', fetch);
    await renderView();

    expect(screen.getByRole('list', { name: 'Intake progress' })).toBeTruthy();
    const header = screen.getByRole('banner');
    const kicker = within(header).getByText('Intake 1');
    const title = within(header).getByRole('heading', {
      level: 1,
      name: 'Reopen a change request',
    });
    // The header's meta, right after the title.
    expect(title.compareDocumentPosition(kicker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(header).queryByText(/rework the plan/)).toBeNull();

    expect(within(proposal()).getByRole('region', { name: 'What you need' })).toBeTruthy();
    expect(within(proposal()).queryByRole('region', { name: 'Drafts' })).toBeNull();
    expect(
      within(header).getByRole('button', { name: /Create CR on ledgerly-api and start design/ }),
    ).toBeTruthy();
    expect(screen.queryByTestId('owner-message')).toBeNull();

    await waitFor(() => {
      expect(fetch).toHaveBeenCalled();
    });
    expect(
      fetch.mock.calls.some(
        ([url]) =>
          String(url).includes('/change-requests?') || String(url).includes('/intakes?customerId'),
      ),
    ).toBe(false);
  });
});
