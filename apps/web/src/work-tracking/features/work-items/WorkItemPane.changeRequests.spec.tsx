// @vitest-environment jsdom
// The pane's change requests (stage 2, chunk 4d): the section from what the
// page read, Mark done once every CR is closed and one completed, a link made
// through the picker shown at once and handed to the page, and unlinking a
// hand link from ⋯. Chunk 4f: a draft started, or cancelled once its earlier
// CR was; its intakes read from change request intake, each in words;
// Start intake — with no CR yet, or finding one already open — and Continue
// intake; and what is left of a verdict half done, Close intake and Go on as
// an Epic. Mark done, Start intake and Continue intake are the pane's main
// action, in its header (_plans/ui-consistency-pass.md).
// Phase 5 (_plans/functional-areas/functional-area-hierarchy.md, 5.6): a
// Start refused because the draft overlaps started work — warned, Start
// anyway starts it with `anyway`; held, Allow together grants the pair and
// reads the rows again.

import type {
  ChangeRequestSummary,
  ChoicesResponse,
  FunctionalAreasResponse,
  IntakeQuestionView,
  IntakeView,
  WorkItem,
  WorkItemChangeRequestsView,
  WorkItemListRow,
} from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { WorkItemPane } from './WorkItemPane';

const nav = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => nav,
  usePathname: () => '/work-items',
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const CLIENT = '00000000-0000-4000-8000-000000000001';
const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const P1 = '00000000-0000-4000-8000-0000000000a1';
const R1 = '00000000-0000-4000-8000-0000000000b1';
const RQ22 = '00000000-0000-4000-8000-000000000022';
const T1 = '2026-09-27T08:00:00.000Z';

const CHOICES: ChoicesResponse = {
  products: [
    {
      id: '00000000-0000-4000-8000-0000000000f1',
      name: 'Rogo',
      projects: [{ id: P1, name: 'rogo-mvp', repositories: [{ id: R1, name: 'rogo-mvp' }] }],
    },
  ],
  initiatives: [],
};

const AREAS: FunctionalAreasResponse = { repositories: [], unknownRepositoryIds: [] };

const REQUEST: WorkItem = {
  id: RQ22,
  clientId: CLIENT,
  customerId: CUSTOMER,
  number: 22,
  displayNumber: 'RQ-22',
  title: 'Reopen a closed change request',
  description: 'Let an operator reopen one.',
  acceptanceCriteria: 'It reopens',
  guidance: null,
  status: 'in_progress',
  cancelReason: null,
  duplicateOfId: null,
  reporter: null,
  projectIds: [P1],
  functionalAreas: [],
  createdBy: null,
  createdAt: T1,
  updatedAt: T1,
  kind: 'request',
  requestType: null,
  why: null,
};

function summary(n: number, over: Partial<ChangeRequestSummary> = {}): ChangeRequestSummary {
  return {
    id: `00000000-0000-4000-8000-0000000000${String(n)}`,
    number: n,
    displayNumber: `CR-${String(n)}`,
    repositoryId: R1,
    repositoryName: 'rogo-mvp',
    title: `Change ${String(n)}`,
    status: 'completed',
    state: 'done',
    waitingForYou: false,
    prUrl: null,
    completedAt: null,
    projection: { generation: 0, seq: 1, updatedAt: T1 },
    unreadable: null,
    updatedAt: T1,
    ...over,
  };
}

function viewOf(
  summaries: ChangeRequestSummary[],
  over: Partial<WorkItemChangeRequestsView> = {},
): WorkItemChangeRequestsView {
  return {
    changeRequests: summaries.map((s, index) => ({
      changeRequestId: s.id,
      repositoryId: s.repositoryId,
      position: index + 1,
      covers: [],
      after: [],
      source: { feature: 'manual', id: null },
      createdAt: T1,
      summary: s,
      readiness: { kind: 'ready', since: T1 },
    })),
    doneWhen: [{ id: 'DW1', text: 'It reopens' }],
    uncovered: [],
    plan: null,
    readyToClose: false,
    ...over,
  };
}

const INTAKE_ID = '00000000-0000-4000-8000-00000000aaaa';
const OTHER_INTAKE = '00000000-0000-4000-8000-00000000bbbb';

function question(id: string, batch: number, answered = false): IntakeQuestionView {
  return {
    intakeId: OTHER_INTAKE,
    id,
    batch,
    question: `What about ${id}?`,
    why: 'It decides the scope.',
    affects: [],
    location: null,
    options: [],
    answer: answered ? { optionId: 'a' } : null,
    answeredBy: null,
    answeredAt: null,
    history: [],
    callId: null,
    askedAt: T1,
  };
}

function intake(over: Partial<IntakeView> = {}): IntakeView {
  return {
    id: INTAKE_ID,
    customerId: CUSTOMER,
    workItemId: RQ22,
    workItemRef: 'RQ-22',
    kind: 'request',
    purpose: 'shape',
    reason: null,
    failureReason: null,
    number: 1,
    status: 'reading',
    mode: 'auto_session',
    sessionKey: null,
    pinned: {},
    doneWhen: [],
    workItemVersion: T1,
    workItemDigest: 'd',
    assignments: null,
    verdict: null,
    submittedVersion: null,
    createdBy: null,
    approvedBy: null,
    createdAt: T1,
    updatedAt: T1,
    approvedAt: null,
    ...over,
  };
}

function renderPane(
  changeRequests: WorkItemChangeRequestsView | null,
  item: WorkItem = REQUEST,
  allItems: readonly WorkItemListRow[] = [],
) {
  const onSaved = vi.fn();
  render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <WorkItemPane
        open={{ mode: 'item', item, changeRequests }}
        tenant={{ clientId: CLIENT, customerId: CUSTOMER, productId: null, access: 'all' }}
        me="ops@example.com"
        choices={CHOICES}
        functionalAreas={AREAS}
        allItems={allItems}
        onClose={vi.fn()}
        onOpenItem={vi.fn()}
        onNew={vi.fn()}
        onCreated={vi.fn()}
        onSaved={onSaved}
        onDeleted={vi.fn()}
      />
    </BrowserApiProvider>,
  );
  return { onSaved };
}

// The routes a case names; the aids suggest nothing, the work item has no
// intake, and anything else fails loudly.
function stub(answer: (url: string, init: RequestInit) => Response | null) {
  const fetch = vi.fn((input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const given = answer(url, init);
    if (given !== null) return Promise.resolve(given);
    if (url.includes('/aids/'))
      return Promise.resolve(Response.json({ data: { suggestions: [] } }));
    if (url.includes('/api/cr-intake/intakes?'))
      return Promise.resolve(Response.json({ data: [] }));
    return Promise.resolve(Response.json({ error: { code: 'NOT_STUBBED' } }, { status: 500 }));
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const section = () => screen.getByRole('region', { name: 'Change requests' });
// The pane's header: its main action sits there, before Copy link and ⋯.
const header = (): HTMLElement => {
  const bar = screen.getByRole('button', { name: 'Copy a link to this work item' }).parentElement;
  if (bar === null) throw new Error('No pane header');
  return bar;
};

describe('WorkItemPane — change requests', () => {
  it('offers Mark done once every CR is closed and one completed, through the status route', async () => {
    const user = userEvent.setup();
    const done = { ...REQUEST, status: 'done' as const, updatedAt: '2026-09-27T09:00:00.000Z' };
    // The work item offers Mark done (_plans/next-actions.md 7.4).
    const markDone = {
      subject: { type: 'work_item', id: 'x', version: 'v' },
      kind: 'mark_done',
      mode: 'command',
      label: 'Mark done',
      meaning: 'm',
      consequence: { keeps: 'k', drops: null },
      primary: true,
    };
    let marked = false;
    const fetch = stub((url, init) => {
      // Done, it offers nothing more.
      if (url.includes('/api/next-actions'))
        return Response.json({
          data: { subject: markDone.subject, offers: marked ? [] : [markDone] },
        });
      if (url.endsWith(`/api/work-items/${RQ22}/status`) && init.method === 'PATCH') {
        marked = true;
        return Response.json({ data: done });
      }
      return null;
    });
    const { onSaved } = renderPane(
      viewOf([summary(41), summary(42, { status: 'cancelled' })], { readyToClose: true }),
    );
    expect(
      screen.getByText(
        'All 2 change requests are closed, 1 completed. Mark RQ-22 done, top right.',
      ),
    ).toBeTruthy();
    await user.click(within(header()).getByRole('button', { name: 'Mark done' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith(done);
    });
    const patch = fetch.mock.calls.find(([, init]) => init?.method === 'PATCH');
    expect(JSON.parse(patch?.[1]?.body as string)).toEqual({
      customerId: CUSTOMER,
      status: 'done',
      cancelReason: null,
      duplicateOfId: null,
      updatedAt: T1,
    });
    expect(screen.queryByRole('button', { name: 'Mark done' })).toBeNull();
  });

  it('does not offer Mark done while one is still open', () => {
    stub(() => null);
    renderPane(viewOf([summary(41, { status: 'implementation' })]));
    expect(screen.queryByRole('button', { name: 'Mark done' })).toBeNull();
    expect(within(section()).getByText('CR-41')).toBeTruthy();
  });

  it('links a CR through the picker, shows it at once and hands the work item on', async () => {
    const user = userEvent.setup();
    const cr = summary(51, { status: 'design' });
    const moved = { ...REQUEST, updatedAt: '2026-09-27T09:00:00.000Z' };
    stub((url) => {
      if (url.includes('/change-requests/search')) {
        return Response.json({ data: [{ ...cr, workItem: null }] });
      }
      if (url.endsWith('/change-requests/link')) {
        return Response.json({ data: { workItem: moved, changeRequests: viewOf([cr]) } });
      }
      return null;
    });
    const { onSaved } = renderPane(viewOf([]));
    expect(within(section()).getByText('No change requests yet.')).toBeTruthy();
    await user.click(within(section()).getByRole('button', { name: 'Link a change request' }));
    await user.click(await screen.findByRole('option', { name: /Change 51/ }));
    await user.click(screen.getByRole('button', { name: 'Link CR-51' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith(moved);
    });
    expect(within(section()).getByText('CR-51')).toBeTruthy();
    expect(within(section()).getByText('linked by hand')).toBeTruthy();
  });

  it('unlinks a hand link from its ⋯', async () => {
    const user = userEvent.setup();
    const cr = summary(51, { status: 'design' });
    const fetch = stub((url) =>
      url.endsWith('/change-requests/unlink')
        ? Response.json({ data: { workItem: REQUEST, changeRequests: viewOf([]) } })
        : null,
    );
    renderPane(viewOf([cr]));
    await user.click(within(section()).getByRole('button', { name: 'Actions for CR-51' }));
    await user.click(screen.getByRole('menuitem', { name: /Unlink/ }));
    await waitFor(() => {
      expect(within(section()).getByText('No change requests yet.')).toBeTruthy();
    });
    const unlink = fetch.mock.calls.find(([url]) => String(url).endsWith('/unlink'));
    expect(JSON.parse(unlink?.[1]?.body as string)).toEqual({
      customerId: CUSTOMER,
      changeRequestId: cr.id,
    });
  });

  it('starts a draft from its row, shows it at once and hands the work item on', async () => {
    const user = userEvent.setup();
    const draft = summary(55, { status: 'draft' });
    const fetch = stub((url, init) => {
      // Through the chain (stage 4, 7a), with the customer in the query.
      if (
        url.includes(`/api/work-items/change-requests/${draft.id}/start?customerId=`) &&
        init.method === 'POST'
      ) {
        return Response.json({ workflowId: `cr-${draft.id}`, correlationId: 'c' }, { status: 202 });
      }
      if (url.includes(`/api/work-items/${RQ22}/change-requests?`)) {
        return Response.json({ data: viewOf([summary(55, { status: 'design' })]) });
      }
      return null;
    });
    const { onSaved } = renderPane(viewOf([draft]));
    await user.click(within(section()).getByRole('button', { name: 'Start CR-55' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith(REQUEST);
    });
    const row = within(section()).getByRole('link', { name: /CR-55/ }).closest('li');
    expect(row?.textContent).toContain('Design');
    expect(within(section()).queryByRole('button', { name: 'Start CR-55' })).toBeNull();
    expect(screen.getByText('Started CR-55')).toBeTruthy();
    expect(
      fetch.mock.calls.some(([url]) =>
        String(url).includes(`/api/work-items/change-requests/${draft.id}/start?`),
      ),
    ).toBe(true);
  });

  it('cancels a draft whose earlier CR was cancelled, through the cancel route', async () => {
    const user = userEvent.setup();
    const cr54 = summary(54, { status: 'cancelled' });
    const cr55 = summary(55, { status: 'draft' });
    const base = viewOf([cr54, cr55]);
    const view = {
      ...base,
      changeRequests: base.changeRequests.map((e) =>
        e.changeRequestId === cr55.id
          ? {
              ...e,
              after: [cr54.id],
              readiness: {
                kind: 'ended' as const,
                by: [
                  {
                    kind: 'change_request' as const,
                    id: cr54.id,
                    displayNumber: cr54.displayNumber,
                    status: 'cancelled' as const,
                    endedAt: T1,
                  },
                ],
              },
            }
          : e,
      ),
    };
    const fetch = stub((url, init) => {
      if (url.endsWith(`/api/change-requests/${cr55.id}/cancel`) && init.method === 'POST') {
        return Response.json({ data: { workflowId: 'w', signal: 'cancel' } }, { status: 202 });
      }
      if (url.includes(`/api/work-items/${RQ22}/change-requests?`)) {
        return Response.json({ data: viewOf([cr54, summary(55, { status: 'cancelled' })]) });
      }
      return null;
    });
    renderPane(view);
    expect(within(section()).getByText(/CR-54 was cancelled/)).toBeTruthy();
    await user.click(within(section()).getByRole('button', { name: 'Cancel CR-55' }));
    await waitFor(() => {
      expect(screen.getByText('Cancelled CR-55')).toBeTruthy();
    });
    expect(within(section()).queryByText(/CR-54 was cancelled/)).toBeNull();
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith(`/${cr55.id}/cancel`))).toBe(true);
  });

  it('lists its intakes in words, counts the questions waiting, and offers Continue intake', async () => {
    const user = userEvent.setup();
    const asking = intake({ id: OTHER_INTAKE, number: 2, status: 'asking' });
    const approved = intake({
      status: 'approved',
      verdict: 'proceed',
      approvedAt: '2026-09-27T12:00:00.000Z',
    });
    const cr51 = summary(51, { status: 'cancelled' });
    const base = viewOf([cr51]);
    const view = {
      ...base,
      changeRequests: base.changeRequests.map((e) => ({
        ...e,
        source: { feature: 'cr-intake', id: INTAKE_ID },
      })),
    };
    stub((url) => {
      if (url.includes('/api/cr-intake/intakes?')) {
        return Response.json({ data: [asking, approved] });
      }
      if (url.includes(`/api/cr-intake/intakes/${OTHER_INTAKE}?`)) {
        return Response.json({
          data: {
            intake: asking,
            proposal: null,
            questions: [
              question('Q1', 1, true),
              question('Q2', 2),
              question('Q3', 2),
              question('Q4', 2),
            ],
            decisions: [],
            comments: [],
            changeRequests: [],
          },
        });
      }
      return null;
    });
    renderPane(view);
    const first = await within(section()).findByRole('link', { name: /Intake 1/ });
    expect(first.textContent).toContain('Approved Sep 27, created CR-51');
    expect(first.getAttribute('href')).toBe('/work-items/RQ-22/intake/1');
    const second = await within(section()).findByRole('link', {
      name: /Intake 2 3 questions waiting for you/,
    });
    expect(second.closest('li')?.textContent).toContain('Waiting for you');
    expect(within(section()).queryByRole('link', { name: 'Continue intake' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Start intake/ })).toBeNull();

    await user.click(within(header()).getByRole('button', { name: 'Continue intake' }));
    expect(nav.push).toHaveBeenCalledWith('/work-items/RQ-22/intake/2');
    // In the header, it is not under ⋯ too.
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.queryByRole('menuitem', { name: /intake/ })).toBeNull();
  });

  it('with no change request yet, says what intake does, starts one and opens it', async () => {
    const user = userEvent.setup();
    const fetch = stub((url, init) =>
      url.endsWith('/api/cr-intake/intakes') && init.method === 'POST'
        ? Response.json({ data: intake() }, { status: 201 })
        : null,
    );
    renderPane(viewOf([]));
    const empty = await within(section()).findByText(/^Intake reads RQ-22/);
    expect(empty.textContent).toBe(
      'Intake reads RQ-22 and the code of rogo-mvp, asks what it needs, and proposes the change requests. Nothing is created until you approve. Start it with Start intake, top right.',
    );
    expect(within(section()).getByText('No change requests yet.')).toBeTruthy();
    expect(within(section()).queryByRole('button', { name: 'Start intake' })).toBeNull();
    await user.click(within(header()).getByRole('button', { name: 'Start intake' }));
    await waitFor(() => {
      expect(nav.push).toHaveBeenCalledWith('/work-items/RQ-22/intake/1');
    });
    const start = fetch.mock.calls.find(
      ([url, init]) => String(url).endsWith('/api/cr-intake/intakes') && init?.method === 'POST',
    );
    expect(JSON.parse(start?.[1]?.body as string)).toEqual({
      customerId: CUSTOMER,
      workItemId: RQ22,
    });
  });

  it('holds Start intake, saying why, while a work item it comes after is not intaken', async () => {
    const user = userEvent.setup();
    const fetch = stub(() => null);
    const row: WorkItemListRow = {
      id: RQ22,
      kind: 'request',
      number: 22,
      displayNumber: 'RQ-22',
      title: REQUEST.title,
      status: 'todo',
      cancelReason: null,
      duplicateOfId: null,
      initiativeId: null,
      projectIds: [],
      functionalAreas: [],
      severity: null,
      changeRequestIds: [],
      comesAfter: [
        { id: '00000000-0000-4000-8000-000000000015', displayNumber: 'RQ-15', intaken: false },
        { id: '00000000-0000-4000-8000-000000000016', displayNumber: 'RQ-16', intaken: true },
        { id: '00000000-0000-4000-8000-000000000017', displayNumber: 'TD-17', intaken: false },
      ],
      context: false,
      rollup: null,
      createdBy: null,
      createdAt: T1,
      updatedAt: T1,
    };
    renderPane(viewOf([]), REQUEST, [row]);
    const button = await within(header()).findByRole('button', { name: 'Start intake' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    const why =
      'Waiting for RQ-15 and TD-17: they have no change request yet. Start their intakes first.';
    expect(button.parentElement?.getAttribute('title')).toBe(why);
    expect(within(header()).getByText(why)).toBeTruthy();
    await user.click(button);
    expect(
      fetch.mock.calls.some(
        ([url, init]) => String(url).endsWith('/api/cr-intake/intakes') && init?.method === 'POST',
      ),
    ).toBe(false);
  });

  it('starts intake from the header, and opens the one already open when there is one', async () => {
    const user = userEvent.setup();
    stub((url, init) =>
      url.endsWith('/api/cr-intake/intakes') && init.method === 'POST'
        ? Response.json(
            {
              error: {
                code: 'INTAKE_OPEN',
                message: 'The work item has an open intake.',
                details: { intake: intake({ number: 3 }) },
              },
            },
            { status: 409 },
          )
        : null,
    );
    renderPane(viewOf([]));
    await user.click(await within(header()).findByRole('button', { name: 'Start intake' }));
    await waitFor(() => {
      expect(nav.push).toHaveBeenCalledWith('/work-items/RQ-22/intake/3');
    });
    // In the header, it is not under ⋯ too.
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.queryByRole('menuitem', { name: /intake/ })).toBeNull();
  });

  it('offers no intake to start while a Request has a live change request', async () => {
    const user = userEvent.setup();
    const fetch = stub(() => null);
    renderPane(viewOf([summary(51, { status: 'design' })]));
    await waitFor(() => {
      expect(fetch.mock.calls.some(([url]) => String(url).includes('/cr-intake/intakes?'))).toBe(
        true,
      );
    });
    expect(screen.queryByRole('button', { name: /Start intake/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.queryByRole('menuitem', { name: /intake/ })).toBeNull();
  });

  it('offers Close intake for an intake still open on a Canceled work item', async () => {
    const user = userEvent.setup();
    const canceled: WorkItem = { ...REQUEST, status: 'canceled', cancelReason: 'wont_do' };
    const open = intake({ status: 'submitted', verdict: 'reject' });
    let closed = false;
    const fetch = stub((url, init) => {
      if (url.endsWith(`/api/cr-intake/intakes/${INTAKE_ID}/close`) && init.method === 'POST') {
        closed = true;
        return Response.json({ data: intake({ status: 'closed', verdict: 'reject' }) });
      }
      if (url.includes('/api/cr-intake/intakes?')) {
        return Response.json({
          data: [closed ? intake({ status: 'closed', verdict: 'reject' }) : open],
        });
      }
      return null;
    });
    renderPane(viewOf([]), canceled);
    const row = (await within(section()).findByRole('link', { name: /Intake 1/ })).closest('li');
    expect(row?.textContent).toContain('Recommends not doing this now');
    expect(row?.textContent).toContain('RQ-22 is canceled');
    await user.click(within(section()).getByRole('button', { name: 'Close intake' }));
    await waitFor(() => {
      expect(screen.getByText('Intake 1 closed')).toBeTruthy();
    });
    await waitFor(() => {
      expect(within(section()).getByRole('link', { name: /Intake 1 Closed/ })).toBeTruthy();
    });
    expect(within(section()).queryByRole('button', { name: 'Close intake' })).toBeNull();
    const close = fetch.mock.calls.find(([url]) => String(url).endsWith('/close'));
    expect(JSON.parse(close?.[1]?.body as string)).toEqual({ customerId: CUSTOMER });
  });

  it('offers Go on as an Epic for a needs_epic intake on a work item already an Epic', async () => {
    const user = userEvent.setup();
    const epic: WorkItem = {
      id: RQ22,
      clientId: CLIENT,
      customerId: CUSTOMER,
      number: 22,
      displayNumber: 'E-22',
      title: 'Reopen a closed change request',
      description: 'Let an operator reopen one.',
      acceptanceCriteria: 'It reopens',
      guidance: null,
      status: 'in_progress',
      cancelReason: null,
      duplicateOfId: null,
      reporter: null,
      projectIds: [P1],
      functionalAreas: [],
      createdBy: null,
      createdAt: T1,
      updatedAt: T1,
      kind: 'epic',
      initiativeId: null,
      outOfScope: null,
    };
    const fetch = stub((url, init) => {
      if (url.includes('/api/cr-intake/intakes?')) {
        return Response.json({ data: [intake({ status: 'submitted', verdict: 'needs_epic' })] });
      }
      if (url.endsWith(`/intakes/${INTAKE_ID}/continue-as-epic`) && init.method === 'POST') {
        return Response.json({ data: intake({ status: 'drafting', verdict: 'needs_epic' }) });
      }
      return null;
    });
    renderPane(viewOf([]), epic);
    const row = (await within(section()).findByRole('link', { name: /Intake 1/ })).closest('li');
    expect(row?.textContent).toContain('Proposes making it an Epic');
    expect(row?.textContent).toContain('E-22 is an Epic now');
    await user.click(within(section()).getByRole('button', { name: 'Go on as an Epic' }));
    await waitFor(() => {
      expect(nav.push).toHaveBeenCalledWith('/work-items/E-22/intake/1');
    });
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/continue-as-epic'))).toBe(true);
  });

  it('says when its change requests could not be read', () => {
    stub(() => null);
    renderPane(null);
    expect(within(section()).getByRole('status').textContent).toContain('could not be read');
  });
});

describe('WorkItemPane — a Start refused for overlapping started work', () => {
  const draft = summary(55, { status: 'draft' });
  const cr41 = summary(41, { status: 'implementation' });

  function refusal(code: 'OVERLAP_HELD' | 'OVERLAP_WARNING'): Response {
    return Response.json(
      {
        error: {
          code,
          message: 'CR-55 overlaps started work',
          details: {
            reason: 'overlap',
            waitsFor: [
              {
                changeRequestId: cr41.id,
                ref: { displayNumber: 'CR-41' },
                functionalAreas: ['payments'],
              },
            ],
          },
        },
      },
      { status: 409 },
    );
  }

  it('warned, says so; Start anyway starts it past the warning', async () => {
    const user = userEvent.setup();
    const starts: string[] = [];
    const fetch = stub((url, init) => {
      if (
        url.includes(`/api/work-items/change-requests/${draft.id}/start?`) &&
        init.method === 'POST'
      ) {
        starts.push(url);
        return starts.length === 1
          ? refusal('OVERLAP_WARNING')
          : Response.json({ workflowId: `cr-${draft.id}`, correlationId: 'c' }, { status: 202 });
      }
      if (url.includes(`/api/work-items/${RQ22}/change-requests?`)) {
        return Response.json({ data: viewOf([summary(55, { status: 'design' })]) });
      }
      return null;
    });
    const { onSaved } = renderPane(viewOf([draft]));
    await user.click(within(section()).getByRole('button', { name: 'Start CR-55' }));
    const note = await within(section()).findByRole('status');
    expect(note.textContent).toMatch(/^Overlaps started work: CR-41 \(payments\)\./);
    expect(screen.queryByText(/was not started/)).toBeNull();
    await user.click(within(section()).getByRole('button', { name: 'Start CR-55 anyway' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith(REQUEST);
    });
    expect(starts[1]).toContain('anyway=true');
    expect(starts[0]).not.toContain('anyway');
    expect(fetch).toHaveBeenCalled();
  });

  it('held, offers Allow together, which grants the pair and reads the rows again', async () => {
    const user = userEvent.setup();
    const fetch = stub((url, init) => {
      if (
        url.includes(`/api/work-items/change-requests/${draft.id}/start?`) &&
        init.method === 'POST'
      ) {
        return refusal('OVERLAP_HELD');
      }
      if (url.endsWith('/api/dispatch/permissions') && init.method === 'POST') {
        return Response.json({ data: {} }, { status: 201 });
      }
      if (url.includes(`/api/work-items/${RQ22}/change-requests?`)) {
        return Response.json({ data: viewOf([draft]) });
      }
      return null;
    });
    renderPane(viewOf([draft]));
    await user.click(within(section()).getByRole('button', { name: 'Start CR-55' }));
    expect((await within(section()).findByRole('status')).textContent).toMatch(
      /^Not started: it waits for CR-41 \(payments\), started work it overlaps\./,
    );
    expect(within(section()).queryByRole('button', { name: /anyway/ })).toBeNull();
    await user.click(within(section()).getByRole('button', { name: 'Allow CR-55 together' }));
    expect(await screen.findByText('CR-55 may run beside CR-41')).toBeTruthy();
    const grant = fetch.mock.calls.find(([url]) =>
      String(url).endsWith('/api/dispatch/permissions'),
    );
    expect(JSON.parse(grant?.[1]?.body as string)).toEqual({
      customerId: CUSTOMER,
      earlierChangeRequestId: cr41.id,
      laterChangeRequestId: draft.id,
    });
    expect(within(section()).queryByRole('status')).toBeNull();
    expect(within(section()).getByRole('button', { name: 'Start CR-55' })).toBeTruthy();
  });
});
