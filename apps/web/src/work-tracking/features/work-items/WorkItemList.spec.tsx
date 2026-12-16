// @vitest-environment jsdom
// The Work Items list: sections in order with their counts and folds, an
// Initiative's Epics indented with "Add epic", a context row muted with its
// status shown plainly, "+ New <kind>", a row's status saved at once through
// the status route (and a STALE refusal said), the ⋯ Delete, and the column
// priorities as literal classes (jsdom has no container queries).

import type { WorkItemListRow } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { listSections } from './listModel';
import { WorkItemList, type WorkItemListProps } from './WorkItemList';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/work-items',
  useSearchParams: () => new URLSearchParams(),
}));

const CUSTOMER = '00000000-0000-4000-8000-000000000002';

function row(
  over: Partial<WorkItemListRow> & Pick<WorkItemListRow, 'id' | 'kind' | 'displayNumber' | 'title'>,
): WorkItemListRow {
  return {
    number: Number(over.displayNumber.split('-')[1]),
    status: 'todo',
    cancelReason: null,
    duplicateOfId: null,
    initiativeId: null,
    projectIds: [],
    functionalAreas: [],
    severity: null,
    changeRequestIds: [],
    comesAfter: [],
    context: false,
    rollup: null,
    createdBy: null,
    createdAt: '2026-09-01T10:00:00.000Z',
    updatedAt: '2026-09-20T10:00:00.000Z',
    ...over,
  };
}

const ROLLUP = {
  epicCount: 2,
  statusCounts: { todo: 1, in_progress: 0, done: 1, canceled: 0 },
  functionalAreas: [],
  projectIds: [],
  changeRequestCount: 0,
};

const ROWS: WorkItemListRow[] = [
  row({ id: 'i3', kind: 'initiative', displayNumber: 'I-3', title: 'Audit trail', rollup: ROLLUP }),
  row({
    id: 'e7',
    kind: 'epic',
    displayNumber: 'E-7',
    title: 'Evidence events',
    initiativeId: 'i3',
  }),
  row({
    id: 'i4',
    kind: 'initiative',
    displayNumber: 'I-4',
    title: 'Tenancy',
    context: true,
    status: 'done',
    rollup: ROLLUP,
  }),
  row({
    id: 'e9',
    kind: 'epic',
    displayNumber: 'E-9',
    title: 'Tenant switcher',
    initiativeId: 'i4',
  }),
  row({ id: 'rq22', kind: 'request', displayNumber: 'RQ-22', title: 'Reopen a change request' }),
  row({ id: 'b17', kind: 'bug', displayNumber: 'B-17', title: 'Facts lost', severity: 'high' }),
];

function renderList(folded: string[] = [], props: Partial<WorkItemListProps> = {}) {
  const onToggleFold = vi.fn();
  const onNew = vi.fn();
  const onOpen = vi.fn();
  const onDeleted = vi.fn();
  render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <WorkItemList
        sections={listSections(ROWS, folded)}
        folded={folded}
        onToggleFold={onToggleFold}
        customerId={CUSTOMER}
        products={[]}
        repositories={[]}
        allItems={ROWS.filter((r) => !r.context)}
        selectedKey={null}
        cursorKey={null}
        flashKey={null}
        onOpen={onOpen}
        onCursorChange={vi.fn()}
        onNew={onNew}
        onDeleted={onDeleted}
        {...props}
      />
    </BrowserApiProvider>,
  );
  return { onToggleFold, onNew, onOpen, onDeleted };
}

// A column header's classes: where it drops out is a literal container-query class.
function header(column: string): string {
  const cell = document.querySelector(`[role="columnheader"][data-column="${column}"]`);
  if (cell === null) throw new Error(`no ${column} header`);
  return cell.className;
}

function gridRow(name: string): HTMLElement {
  return screen.getByRole('row', { name });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  refresh.mockClear();
});

describe('WorkItemList', () => {
  it('draws the sections in order, each with its count and "+ New <kind>"', async () => {
    const { onNew } = renderList();
    const headings = screen
      .getAllByRole('row')
      .filter((r) => r.getAttribute('aria-level') === '1')
      .map((r) => [r.getAttribute('aria-label'), within(r).getByText(/^\d+$/).textContent]);
    expect(headings).toEqual([
      ['Initiatives and epics', '3'],
      ['Requests', '1'],
      ['Bugs', '1'],
    ]);
    await userEvent.click(screen.getByRole('button', { name: 'New bug' }));
    expect(onNew).toHaveBeenCalledWith('bug');
  });

  it('folds a section and an Initiative through the URL’s fold keys', async () => {
    const { onToggleFold } = renderList(['bugs', 'I-3']);
    // A folded section keeps its heading; its rows go.
    expect(gridRow('Bugs').getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('row', { name: 'B-17 Facts lost' })).toBeNull();
    // A folded Initiative keeps its row; its Epics and "Add epic" go.
    expect(gridRow('I-3 Audit trail').getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('row', { name: 'E-7 Evidence events' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add epic to I-3' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Show Bugs' }));
    expect(onToggleFold).toHaveBeenCalledWith('bugs');
    await userEvent.click(screen.getByRole('button', { name: 'Show the epics of I-3' }));
    expect(onToggleFold).toHaveBeenCalledWith('I-3');
  });

  it('indents an Initiative’s Epics, with its strip, "n of m done" and "Add epic"', async () => {
    const { onNew } = renderList();
    const initiative = gridRow('I-3 Audit trail');
    expect(initiative.getAttribute('aria-level')).toBe('2');
    expect(within(initiative).getByText('1 of 2 done')).toBeTruthy();
    expect(initiative.querySelector('[data-slot="status-strip"]')).not.toBeNull();
    expect(gridRow('E-7 Evidence events').getAttribute('aria-level')).toBe('3');

    await userEvent.click(screen.getByRole('button', { name: 'Add epic to I-3' }));
    expect(onNew).toHaveBeenCalledWith('epic', 'I-3');
  });

  it('mutes a context row, says why it is there, and shows its status plainly', () => {
    renderList();
    const context = gridRow('I-4 Tenancy');
    expect(context.dataset['context']).toBe('true');
    expect(within(context).getByText('shown for its epics')).toBeTruthy();
    expect(within(context).getByText('Done')).toBeTruthy();
    expect(within(context).queryByRole('button', { name: 'Done' })).toBeNull();
    // Only a context row has no "Add epic".
    expect(screen.queryByRole('button', { name: 'Add epic to I-4' })).toBeNull();
  });

  it('marks a High bug', () => {
    renderList();
    expect(within(gridRow('B-17 Facts lost')).getByText('High')).toBeTruthy();
  });

  it('marks a work item a system filed with the system’s name, and one a person filed not', () => {
    const filed = [
      row({
        id: 'b21',
        kind: 'bug',
        displayNumber: 'B-21',
        title: 'Refund webhook retries forever',
        createdBy: { kind: 'system', name: 'Postmortems' },
      }),
      row({
        id: 'b22',
        kind: 'bug',
        displayNumber: 'B-22',
        title: 'Receipt totals round down',
        createdBy: { kind: 'person', name: 'jana@ledgerly.test' },
      }),
    ];
    renderList([], { sections: listSections(filed, []) });
    const bySystem = gridRow('B-21 Refund webhook retries forever');
    const mark = bySystem.querySelector('[data-slot="system-mark"]');
    expect(mark?.textContent).toBe('Created by Postmortems, a system');
    expect(mark?.getAttribute('title')).toBe('Created by Postmortems, a system');
    const byPerson = gridRow('B-22 Receipt totals round down');
    expect(byPerson.querySelector('[data-slot="system-mark"]')).toBeNull();
    expect(within(byPerson).queryByText(/jana/)).toBeNull();
  });

  it('saves a status from a row through the status route, then refreshes', async () => {
    const fetch = vi.fn(() => Promise.resolve(Response.json({ data: {} })));
    vi.stubGlobal('fetch', fetch);
    renderList();
    const request = gridRow('RQ-22 Reopen a change request');
    await userEvent.click(within(request).getByRole('button', { name: 'To Do' }));
    await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'In Progress' }));

    expect(fetch).toHaveBeenCalledWith(
      'http://api.test/api/work-items/rq22/status',
      expect.objectContaining({ method: 'PATCH' }),
    );
    const init = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(init.body as string)).toEqual({
      customerId: CUSTOMER,
      status: 'in_progress',
      cancelReason: null,
      duplicateOfId: null,
      updatedAt: '2026-09-20T10:00:00.000Z',
    });
    await vi.waitFor(() => {
      expect(refresh).toHaveBeenCalled();
    });
  });

  it('says a status refused as STALE was not saved, and refreshes', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          Response.json(
            { error: { code: 'STALE', message: 'Changed elsewhere', details: { current: {} } } },
            { status: 409 },
          ),
        ),
      ),
    );
    renderList();
    const request = gridRow('RQ-22 Reopen a change request');
    await userEvent.click(within(request).getByRole('button', { name: 'To Do' }));
    await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Done' }));

    expect(
      await screen.findByText(
        'RQ-22 had changed elsewhere, so its status was not saved. The list now shows the latest.',
      ),
    ).toBeTruthy();
    expect(refresh).toHaveBeenCalled();
  });

  it('opens the delete dialog from a row’s ⋯', async () => {
    renderList();
    await userEvent.click(screen.getByRole('button', { name: 'Actions for RQ-22' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }));
    expect(screen.getByRole('button', { name: 'Delete RQ-22' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel it instead' })).toBeTruthy();
  });

  it('opens a row from its title and its ⋯ Open', async () => {
    const { onOpen } = renderList();
    await userEvent.click(screen.getByRole('link', { name: 'Reopen a change request' }));
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'rq22' }));
    await userEvent.click(screen.getByRole('button', { name: 'Actions for B-17' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /^Open/ }));
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'b17' }));
  });

  it('drops Change requests and Created first, then Project, Functional areas, Updated', () => {
    renderList();
    expect(header('crs')).toContain('@max-[1100px]/list:hidden');
    expect(header('created')).toContain('@max-[1100px]/list:hidden');
    expect(header('project')).toContain('@max-[920px]/list:hidden');
    expect(header('areas')).toContain('@max-[700px]/list:hidden');
    expect(header('updated')).toContain('@max-[520px]/list:hidden');
    expect(header('title')).not.toContain(':hidden');
    expect(header('status')).not.toContain(':hidden');
  });
});
