// The proposals dialog (CR-9) on the Work items page, in a real browser
// (test/e2e/work-tracking/work-items/proposals-dialog.spec.ts, the layout and navigation cases,
// moved): the header's count sits beside New and opens short, selectable rows in a dialog nearly
// the whole screen; below 920px one pane at a time; with nothing to decide no count, and closing
// gives focus to New; Back and Forward arrive at a proposal afresh and leave it closed; each pane
// scrolls on its own inside the dialog; and its width is its own key, back when it opens again.
//
// The page is the real server page (`work-items/page.tsx`), awaited with its reads answered from a
// proposal store in the spec, and read again on every navigation (`test/browser/next-app.ts`, the
// App Router in this window); `ProposalsDialog.spec.tsx` covers rows, selection and keys on props.

import type { WorkItem, WorkItemListResponse, WorkItemProposalWire } from '@rogo/api-schemas';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import WorkItemsRoute from '../../../../app/(authed)/(work-tracking)/work-items/page';
import { nth, TestShell } from '../../../../test/browser/layout';
import { closeApp, renderApp } from '../../../../test/browser/next-app';
import {
  ApiProviders,
  body,
  refusal,
  type StubApi,
  type StubRequest,
  stubApi,
  stubClients,
  stubTenant,
} from '../../../../test/test-kit/stub-api';

const server = vi.hoisted(() => ({ api: null as StubApi | null }));
vi.mock('@/shared/lib/serverFetch', () => ({
  serverFetch: (path: string, init?: RequestInit) => {
    if (server.api === null) throw new Error('no api stubbed');
    return server.api.serverFetch(path, init);
  },
}));
vi.mock('@/organization/components/tenant/getTenant', async () => {
  const kit = await import('../../../../test/test-kit/stub-api');
  const tenant = kit.stubTenant();
  return {
    getTenant: () => Promise.resolve(tenant),
    getTenantState: () =>
      Promise.resolve({ tenant, clients: kit.stubClients(tenant), error: null }),
  };
});
vi.mock('@/organization/lib/auth0', () => ({ auth0: { getSession: () => Promise.resolve(null) } }));
vi.mock('@/env', () => ({ env: { authBypass: true } }));
// The server's api client reads the request's headers and node:crypto, which a browser has not;
// the page only needs its error, which the stubbed `serverFetch` throws.
vi.mock('@/shared/lib/apiClient', () => ({
  ApiError: class ApiError extends Error {
    constructor(
      message: string,
      readonly code: string,
      readonly status: number,
      readonly correlationId: string,
    ) {
      super(message);
      this.name = 'ApiError';
    }
  },
  apiFetch: () => Promise.reject(new Error('apiFetch is the server’s; serverFetch is stubbed')),
}));
vi.mock(
  'next/navigation',
  async () => (await import('../../../../test/browser/next-app')).navigationMock,
);
vi.mock(
  '@/shared/lib/socketClient',
  async () => (await import('../../../../test/test-kit/stub-api')).socketClientMock,
);

const TENANT = stubTenant();
const CUSTOMER = TENANT.customerId;
const PERSON = 'dev-requester';
const PROJECT = '00000000-0000-4000-8000-000000000111';
const STAMP = '2026-10-07T10:00:00.000Z';

let next = 0;
function proposalOf(
  title: string,
  status: WorkItemProposalWire['status'] = 'pending',
): WorkItemProposalWire {
  next += 1;
  const id = `00000000-0000-4000-8000-${String(800_000 + next).padStart(12, '0')}`;
  return {
    id,
    customerId: CUSTOMER,
    kind: 'tech_debt',
    key: `editor/dialog-${String(next)}`,
    status,
    // Its description's first line is a blank, as an editor writes one.
    draft: {
      title,
      description: `\nSummary of ${title}\nThe rest of it.\n${'More of it.\n'.repeat(30)}`,
      cost: `Cost of ${title}`,
    },
    rationale: `Rationale of ${title}`,
    changeRequestId: null,
    changeRequestRef: null,
    proposer: { kind: 'person', sub: PERSON },
    proposedBy: null,
    decidedBy: null,
    decidedAt: null,
    note: null,
    projectId: null,
    workItemId: null,
    workItemRef: null,
    filingError: null,
    link: `http://web.test/work-item-proposals/${id}`,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

const EMPTY: WorkItemListResponse = {
  data: [],
  total: 0,
  customerTotal: 0,
  counts: { kind: {}, status: {}, functionalArea: {}, project: {}, createdBy: {} },
  names: { projects: {}, functionalAreas: {}, systems: {} },
};

// The api: the page's reads, and a store of proposals the dialog reads and accepts into.
function stubPage(proposals: WorkItemProposalWire[], { nothingOpen = false } = {}) {
  const store = new Map(proposals.map((p) => [p.id, p]));
  const filed = new Map<string, WorkItem>();
  const listed = ({ query }: StubRequest) => {
    const status = query.get('status');
    if (status === 'open') {
      return nothingOpen
        ? []
        : [...store.values()].filter(
            (p) => p.status === 'pending' || (p.status === 'accepted' && p.workItemId === null),
          );
    }
    return [...store.values()].filter((p) => p.status === status);
  };
  const accept = ({ params, body: sent }: StubRequest) => {
    const proposal = store.get(params['id'] ?? '');
    if (proposal === undefined) return refusal(404, 'NOT_FOUND');
    const number = 40 + filed.size;
    const item = {
      id: `00000000-0000-4000-8000-${String(900_000 + number).padStart(12, '0')}`,
      clientId: TENANT.clientId,
      customerId: CUSTOMER,
      kind: 'tech_debt',
      number,
      displayNumber: `TD-${String(number)}`,
      title: proposal.draft.title,
      description: proposal.draft.description,
      acceptanceCriteria: null,
      status: 'todo',
      cancelReason: null,
      duplicateOfId: null,
      projectIds: [(sent as { projectId?: string }).projectId ?? PROJECT],
      functionalAreas: [],
      createdBy: { kind: 'person', name: PERSON },
      createdAt: STAMP,
      updatedAt: STAMP,
      attachmentIds: [],
    } as unknown as WorkItem;
    filed.set(item.displayNumber, item);
    const done = {
      ...proposal,
      status: 'accepted' as const,
      workItemId: item.id,
      workItemRef: item.displayNumber,
      projectId: PROJECT,
    };
    store.set(done.id, done);
    return {
      proposal: done,
      workItem: { id: item.id, displayNumber: item.displayNumber },
      filingError: null,
    };
  };
  // Anything else the page asks for is refused (404), which it must survive.
  server.api = stubApi()
    .on('GET /api/work-items', body(EMPTY))
    .on('GET /api/work-items/choices', {
      products: [
        {
          id: '00000000-0000-4000-8000-000000000101',
          name: 'Test Product',
          projects: [{ id: PROJECT, name: 'Test Project', repositories: [] }],
        },
      ],
      initiatives: [],
    })
    .on('GET /api/attachments', [])
    .on('GET /api/work-items/by-number/:ref', ({ params }) => {
      const item = filed.get(params['ref'] ?? '');
      return item ?? refusal(404, 'NOT_FOUND');
    })
    .on('GET /api/work-items/:id/change-requests', refusal(404, 'NOT_FOUND'))
    .on('GET /api/work-item-proposals', listed)
    .on('GET /api/work-item-proposals/:id', ({ params }) => {
      return store.get(params['id'] ?? '') ?? refusal(404, 'NOT_FOUND');
    })
    .on('POST /api/work-item-proposals/:id/accept', accept)
    .install();
  return server.api;
}

function wrap(node: ReactNode) {
  return (
    <ApiProviders tenant={TENANT} clients={stubClients(TENANT)}>
      <TestShell>{node}</TestShell>
    </ApiProviders>
  );
}

function open(url = '/work-items') {
  return renderApp(
    (search) => WorkItemsRoute({ searchParams: Promise.resolve(search) }),
    wrap,
    url,
  );
}

const heading = () => screen.findByRole('heading', { name: 'Work items' });

function dialog(): HTMLElement | null {
  return (
    screen
      .queryAllByRole('dialog')
      .find((d) => within(d).queryByRole('heading', { name: 'Proposed' }) !== null) ?? null
  );
}

function shownDialog(): HTMLElement {
  const found = dialog();
  if (found === null) throw new Error('no proposals dialog');
  return found;
}

const countButton = () => screen.queryByRole('button', { name: /^Proposed · \d+$/ });
const newButton = () => screen.getByRole('button', { name: 'New' });

function optionOf(scope: HTMLElement, title: string): HTMLElement | undefined {
  return within(scope)
    .queryAllByRole('option')
    .find((o) => o.textContent.includes(title));
}

function query(key: string): string | null {
  return new URLSearchParams(globalThis.location.search).get(key);
}

// A pane's scrolling box: the nearest ancestor that scrolls.
function scrollerOf(el: Element): HTMLElement {
  let node = el.parentElement;
  while (node !== null && getComputedStyle(node).overflowY !== 'auto') node = node.parentElement;
  if (node === null) throw new Error('no scroller');
  return node;
}

beforeEach(() => {
  localStorage.clear();
  next = 0;
});
afterEach(() => {
  cleanup();
  closeApp();
  server.api = null;
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('the proposals dialog', () => {
  it('the header count opens short, selectable rows over the page', async () => {
    await page.viewport(1280, 720);
    const first = proposalOf('Dialog first');
    const second = proposalOf('Dialog second');
    const declined = proposalOf('Dialog declined', 'declined');
    stubPage([first, second, declined]);
    open();
    await heading();

    // The count, beside New in the header, of what is open.
    await waitFor(() => {
      expect(countButton()?.textContent).toBe('Proposed · 2');
    });
    const count = countButton();
    if (count === null) throw new Error('no count');
    expect(
      Math.abs(count.getBoundingClientRect().y - newButton().getBoundingClientRect().y),
    ).toBeLessThan(8);
    expect(optionOf(document.body, first.draft.title)).toBeUndefined();

    // Opening writes no query; the dialog takes nearly the whole screen.
    await userEvent.click(count);
    await waitFor(() => {
      expect(dialog()).not.toBeNull();
    });
    const box = shownDialog();
    expect(query('proposal')).toBeNull();
    expect(box.getBoundingClientRect().width).toBeGreaterThan(window.innerWidth * 0.9);

    // Short rows: the description's first line and the source, no rationale, cost or action.
    const row = await waitFor(() => {
      const found = optionOf(box, first.draft.title);
      if (found === undefined) throw new Error('no row');
      return found;
    });
    expect(within(row).getByTestId('proposal-summary').textContent).toBe(
      `Summary of ${first.draft.title}`,
    );
    expect(within(row).getByTestId('proposal-source').textContent).toBe(PERSON);
    expect(row.textContent).not.toContain(`Rationale of ${first.draft.title}`);
    expect(row.textContent).not.toContain(`Cost of ${first.draft.title}`);
    expect(within(row).queryAllByRole('button')).toHaveLength(0);
    expect(optionOf(box, declined.draft.title)).toBeUndefined();

    // A click selects and shows its detail; the arrow keys move the selection.
    await userEvent.click(row);
    expect(row.getAttribute('aria-selected')).toBe('true');
    expect(within(box).getAllByRole('option', { selected: true })).toHaveLength(1);
    const detail = within(box).getByRole('article', { name: first.draft.title });
    expect(detail.textContent).toContain(`Rationale of ${first.draft.title}`);
    expect(detail.textContent).toContain(`Cost of ${first.draft.title}`);
    await userEvent.keyboard('{Home}');
    const top = nth(within(box).getAllByRole('option'), 0);
    expect(top.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(top);
    await userEvent.keyboard('{End}');
    expect(within(box).getAllByRole('option').at(-1)?.getAttribute('aria-selected')).toBe('true');
    await userEvent.click(row);

    // Declined proposals, shown and hidden.
    await userEvent.click(within(box).getByRole('button', { name: 'Show declined' }));
    await waitFor(() => {
      expect(optionOf(box, declined.draft.title)).toBeDefined();
    });
    await userEvent.click(within(box).getByRole('button', { name: 'Hide declined' }));
    expect(optionOf(box, declined.draft.title)).toBeUndefined();

    // Esc closes it, focus back on the count.
    await userEvent.keyboard('{Escape}');
    await waitFor(() => {
      expect(dialog()).toBeNull();
    });
    expect(document.activeElement).toBe(countButton());
    expect(query('proposal')).toBeNull();
  });

  it('below 920px one pane at a time, All proposals back to the list', async () => {
    await page.viewport(800, 700);
    const narrow = proposalOf('Narrow');
    stubPage([narrow]);
    open(`/work-items?proposal=${narrow.id}`);
    const detail = await screen.findByRole('article', { name: narrow.draft.title });
    const box = shownDialog();
    expect(within(box).queryByRole('listbox', { name: 'Proposals' })).toBeNull();
    await userEvent.click(within(detail).getByRole('button', { name: 'All proposals' }));
    await waitFor(() => {
      expect(within(box).getByRole('listbox', { name: 'Proposals' })).toBeTruthy();
    });
    expect(optionOf(box, narrow.draft.title)?.getAttribute('aria-selected')).toBe('true');
  });

  it('with nothing to decide there is no count, and closing gives focus to New', async () => {
    await page.viewport(1280, 720);
    const nothing = proposalOf('Nothing open');
    stubPage([nothing], { nothingOpen: true });

    // No count: New alone in the header.
    open();
    await heading();
    await waitFor(() => {
      expect(server.api?.callsTo('GET /api/work-item-proposals').length).toBeGreaterThan(0);
    });
    expect(newButton()).toBeTruthy();
    expect(countButton()).toBeNull();
    cleanup();
    closeApp();

    // A link still opens its proposal; the count stays while the dialog is open.
    open(`/work-items?proposal=${nothing.id}`);
    await waitFor(() => {
      expect(optionOf(shownDialog(), nothing.draft.title)?.getAttribute('aria-selected')).toBe(
        'true',
      );
    });
    expect(countButton()?.textContent).toBe('Proposed · 0');

    // Closed: the count goes, focus on New.
    await userEvent.keyboard('{Escape}');
    await waitFor(() => {
      expect(dialog()).toBeNull();
    });
    expect(countButton()).toBeNull();
    expect(document.activeElement).toBe(newButton());
  });

  it('Back and Forward arrive at a proposal afresh, and leave it closed', async () => {
    await page.viewport(1280, 720);
    const proposal = proposalOf('Back and forward');
    const api = stubPage([proposal]);
    const { title } = proposal.draft;

    // Arrived and accepted: the filed work item opens in the pane, a new history entry.
    open(`/work-items?proposal=${proposal.id}`);
    const detail = await screen.findByRole('article', { name: title });
    await userEvent.click(within(detail).getByRole('button', { name: 'Accept' }));
    await userEvent.selectOptions(within(detail).getByLabelText('Project'), 'Test Project');
    await userEvent.click(within(detail).getByRole('button', { name: 'Accept and file' }));
    await waitFor(() => {
      expect(dialog()).toBeNull();
    });
    const ref = 'TD-40';
    expect(api.callsTo('POST /api/work-item-proposals/:id/accept')).toHaveLength(1);
    await waitFor(() => {
      expect(query('item')).toBe(ref);
    });
    const pane = await screen.findByRole('region', { name: `${ref} ${title}` });
    expect(pane).toBeTruthy();

    // Back: the proposal query again, a fresh arrival on it, filed now.
    await act(async () => {
      globalThis.history.back();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await waitFor(() => {
      expect(query('proposal')).toBe(proposal.id);
    });
    await waitFor(() => {
      expect(optionOf(shownDialog(), title)?.getAttribute('aria-selected')).toBe('true');
    });
    await waitFor(() => {
      expect(
        within(within(shownDialog()).getByRole('article', { name: title })).getByRole('button', {
          name: ref,
        }),
      ).toBeTruthy();
    });

    // Forward: leaving the query closes the dialog, the pane is back, nothing filed again.
    await act(async () => {
      globalThis.history.forward();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await waitFor(() => {
      expect(query('proposal')).toBeNull();
    });
    await waitFor(() => {
      expect(dialog()).toBeNull();
    });
    expect(await screen.findByRole('region', { name: `${ref} ${title}` })).toBeTruthy();
    expect(api.callsTo('POST /api/work-item-proposals/:id/accept')).toHaveLength(1);
  });

  it('each pane scrolls on its own, inside the dialog', async () => {
    // Short enough that the list and the detail both outgrow the dialog's body.
    await page.viewport(1280, 360);
    const six = [1, 2, 3, 4, 5, 6].map((n) => proposalOf(`Scroll ${String(n)}`));
    const last = nth(six, 5);
    stubPage(six);
    open(`/work-items?proposal=${last.id}`);
    const detail = await screen.findByRole('article', { name: last.draft.title });
    const box = shownDialog();
    const listbox = await within(box).findByRole('listbox', { name: 'Proposals' });
    const dialogBody = box.querySelector('[data-proposals]')?.parentElement;
    if (dialogBody === null || dialogBody === undefined) throw new Error('no dialog body');
    expect(dialogBody.scrollHeight).toBe(dialogBody.clientHeight);
    const before = JSON.stringify(box.getBoundingClientRect());

    // The detail scrolls; the list, the dialog and the page stay where they were.
    const detailPane = scrollerOf(detail);
    const listPane = scrollerOf(listbox);
    expect(detailPane.scrollHeight).toBeGreaterThan(detailPane.clientHeight);
    expect(listPane.scrollHeight).toBeGreaterThan(listPane.clientHeight);
    const detailTop = detailPane.scrollTop;
    const listTop = listPane.scrollTop;
    await userEvent.wheel(detailPane, { delta: { y: 400 } });
    await waitFor(() => {
      expect(detailPane.scrollTop).toBeGreaterThan(detailTop);
    });
    expect(listPane.scrollTop).toBe(listTop);
    expect(window.scrollY).toBe(0);
    expect(JSON.stringify(box.getBoundingClientRect())).toBe(before);

    // The list scrolls without moving the detail.
    const detailNow = detailPane.scrollTop;
    await userEvent.wheel(listPane, { delta: { y: listTop > 0 ? -400 : 400 } });
    await waitFor(() => {
      expect(listPane.scrollTop).not.toBe(listTop);
    });
    expect(detailPane.scrollTop).toBe(detailNow);
    expect(window.scrollY).toBe(0);
  });

  it('its width is its own, and comes back when it opens again', async () => {
    await page.viewport(1280, 720);
    const proposal = proposalOf('Width');
    stubPage([proposal]);
    open();
    await heading();
    const paneWidth = localStorage.getItem('work-items');
    const count = await waitFor(() => {
      const found = countButton();
      if (found === null) throw new Error('no count');
      return found;
    });
    await userEvent.click(count);
    const row = await waitFor(() => {
      const found = optionOf(shownDialog(), proposal.draft.title);
      if (found === undefined) throw new Error('no row');
      return found;
    });
    await userEvent.click(row);
    const separator = within(shownDialog()).getByRole('separator', {
      name: 'Resize the proposal detail',
    });
    separator.focus();
    await userEvent.keyboard('{ArrowLeft}');
    await userEvent.keyboard('{ArrowLeft}');
    const stored = localStorage.getItem('work-item-proposals');
    expect(stored).not.toBeNull();
    expect(localStorage.getItem('work-items')).toBe(paneWidth);

    await userEvent.keyboard('{Escape}');
    await waitFor(() => {
      expect(dialog()).toBeNull();
    });
    const countAgain = countButton();
    if (countAgain === null) throw new Error('no count');
    await userEvent.click(countAgain);
    const again = await waitFor(() => {
      const found = optionOf(shownDialog(), proposal.draft.title);
      if (found === undefined) throw new Error('no row');
      return found;
    });
    await userEvent.click(again);
    expect(
      within(shownDialog())
        .getByRole('separator', { name: 'Resize the proposal detail' })
        .getAttribute('aria-valuenow'),
    ).toBe(String(Math.round(Number(stored))));
  });
});
