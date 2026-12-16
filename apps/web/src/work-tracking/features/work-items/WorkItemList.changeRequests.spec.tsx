// @vitest-environment jsdom
// The Work Items list's Change requests column (stage 2, chunk 4d): a row's
// CRs as chips from the summaries that came with the page, the ones waiting
// for you first, two at most and "+n"; an Initiative counting its Epics'; a
// CR whose summary is gone left out. Canceling a row names the CRs it leaves
// running, and its ⋯ Delete says at once that a work item with CRs stays.
// Chunk 4f: an amber Intake chip first where an intake waits for the person,
// opening it, and none for one still at work.

import type { ChangeRequestSummary, WorkItemListRow } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OpenIntakeView } from '@/change-requests/lib/crIntakeClient';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { listSections } from './listModel';
import { chipsOf, WorkItemList } from './WorkItemList';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/work-items',
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const CUSTOMER = '00000000-0000-4000-8000-000000000002';

function summary(n: number, over: Partial<ChangeRequestSummary> = {}): ChangeRequestSummary {
  return {
    id: `cr-${String(n)}`,
    number: n,
    displayNumber: `CR-${String(n)}`,
    repositoryId: '00000000-0000-4000-8000-0000000000b1',
    repositoryName: 'rogo-mvp',
    title: `Change ${String(n)}`,
    status: 'implementation',
    state: 'moving',
    waitingForYou: false,
    prUrl: null,
    completedAt: null,
    projection: { generation: 0, seq: 1, updatedAt: '2026-09-27T10:00:00.000Z' },
    unreadable: null,
    updatedAt: '2026-09-27T10:00:00.000Z',
    ...over,
  };
}

function row(
  over: Partial<WorkItemListRow> & Pick<WorkItemListRow, 'id' | 'kind' | 'displayNumber' | 'title'>,
): WorkItemListRow {
  return {
    number: Number(over.displayNumber.split('-')[1]),
    status: 'in_progress',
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

const SUMMARIES = Object.fromEntries(
  [
    summary(41, { status: 'completed' }),
    summary(42),
    summary(43, { waitingForYou: true, status: 'design_review' }),
    summary(51, { status: 'design' }),
  ].map((s) => [s.id, s]),
);

const ROWS: WorkItemListRow[] = [
  row({
    id: 'i3',
    kind: 'initiative',
    displayNumber: 'I-3',
    title: 'Audit trail',
    rollup: {
      epicCount: 1,
      statusCounts: { todo: 0, in_progress: 1, done: 0, canceled: 0 },
      functionalAreas: [],
      projectIds: [],
      changeRequestCount: 3,
    },
  }),
  row({
    id: 'e7',
    kind: 'epic',
    displayNumber: 'E-7',
    title: 'Evidence events',
    initiativeId: 'i3',
    changeRequestIds: ['cr-41', 'cr-42', 'cr-43'],
  }),
  row({
    id: 'rq22',
    kind: 'request',
    displayNumber: 'RQ-22',
    title: 'Reopen a change request',
    // cr-99's summary is gone: left out.
    changeRequestIds: ['cr-51', 'cr-99'],
  }),
  row({ id: 'b17', kind: 'bug', displayNumber: 'B-17', title: 'Facts lost', status: 'todo' }),
];

function renderList(openIntakes?: OpenIntakeView[], rows: WorkItemListRow[] = ROWS) {
  render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <WorkItemList
        sections={listSections(rows, [])}
        folded={[]}
        onToggleFold={vi.fn()}
        customerId={CUSTOMER}
        products={[]}
        repositories={[]}
        allItems={rows}
        changeRequests={SUMMARIES}
        openIntakes={openIntakes}
        selectedKey={null}
        cursorKey={null}
        flashKey={null}
        onOpen={vi.fn()}
        onCursorChange={vi.fn()}
        onNew={vi.fn()}
        onDeleted={vi.fn()}
      />
    </BrowserApiProvider>,
  );
}

function crsCell(name: string): HTMLElement {
  const cell = screen
    .getByRole('row', { name })
    .querySelector<HTMLElement>('[role="gridcell"][data-column="crs"]');
  if (cell === null) throw new Error(`no Change requests cell on ${name}`);
  return cell;
}

describe('the Change requests column', () => {
  it('shows chips, the one waiting for you first, two at most and +n', () => {
    renderList();
    const chips = within(crsCell('E-7 Evidence events')).getAllByRole('link');
    expect(chips.map((chip) => chip.textContent)).toEqual(['CR-43, waiting for you', 'CR-41']);
    expect(crsCell('E-7 Evidence events').textContent).toContain('+1');
    expect(chips[0]?.getAttribute('href')).toBe('/delivery?cr=cr-43');
    expect(chips[0]?.getAttribute('title')).toBe('rogo-mvp CR-43: Change 43. Waiting for you.');
  });

  it('leaves out a CR whose summary is gone, and says — with none', () => {
    renderList();
    expect(
      within(crsCell('RQ-22 Reopen a change request'))
        .getAllByRole('link')
        .map((chip) => chip.textContent),
    ).toEqual(['CR-51']);
    expect(crsCell('B-17 Facts lost').textContent).toBe('—');
  });

  it("counts an Initiative's CRs through its Epics", () => {
    renderList();
    expect(crsCell('I-3 Audit trail').textContent).toBe('3 through epics');
  });

  it('names the CRs canceling leaves running', async () => {
    const user = userEvent.setup();
    renderList();
    const status = within(screen.getByRole('row', { name: 'E-7 Evidence events' })).getByRole(
      'button',
      { name: /In Progress/ },
    );
    await user.click(status);
    await user.click(screen.getByRole('menuitemcheckbox', { name: /Canceled/ }));
    expect(
      screen.getByText('Canceling does not stop its change requests: CR-43, CR-42 go on.'),
    ).toBeTruthy();
  });

  it('says at once that a work item with CRs cannot be deleted', async () => {
    const user = userEvent.setup();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    renderList();
    await user.click(screen.getByRole('button', { name: 'Actions for RQ-22' }));
    await user.click(screen.getByRole('menuitem', { name: /Delete/ }));
    const dialog = screen.getByRole('alertdialog', { name: 'RQ-22 cannot be deleted' });
    expect(dialog.textContent).toContain('CR-51');
    expect(within(dialog).getByRole('button', { name: 'Cancel it instead' })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /Delete/ })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

function open(over: Partial<OpenIntakeView>): OpenIntakeView {
  return {
    id: 'intake-1',
    workItemId: 'rq22',
    number: 1,
    status: 'asking',
    verdict: null,
    ...over,
  };
}

describe('the Intake chip', () => {
  it('comes first where an intake waits for the person, opening it, with one CR chip fewer', () => {
    renderList([
      open({ id: 'i-e7', workItemId: 'e7', number: 2, status: 'submitted', verdict: 'proceed' }),
    ]);
    const cell = crsCell('E-7 Evidence events');
    const chips = within(cell).getAllByRole('link');
    expect(chips.map((chip) => chip.textContent)).toEqual([
      'Intake 2, waiting for you',
      'CR-43, waiting for you',
    ]);
    expect(chips[0]?.getAttribute('href')).toBe('/work-items/E-7/intake/2');
    expect(chips[0]?.getAttribute('title')).toBe('Intake 2: Ready for your review');
    expect(chips[0]?.className).toContain('text-warning');
    expect(cell.textContent).toContain('+2');
  });

  it('shows where a work item has no CR yet, and not for an intake still at work', () => {
    renderList([
      open({ workItemId: 'b17' }),
      open({ id: 'intake-2', workItemId: 'rq22', status: 'reading' }),
    ]);
    const bug = within(crsCell('B-17 Facts lost')).getByRole('link');
    expect(bug.textContent).toBe('Intake 1, waiting for you');
    expect(bug.getAttribute('title')).toBe('Intake 1: Questions waiting for you');
    expect(
      within(crsCell('RQ-22 Reopen a change request'))
        .getAllByRole('link')
        .map((chip) => chip.textContent),
    ).toEqual(['CR-51']);
  });
});

describe('the Ready to close chip', () => {
  it('marks a work item ready to close in amber, first, and no other', () => {
    renderList(undefined, [
      ...ROWS,
      row({
        id: 'rq3',
        kind: 'request',
        displayNumber: 'RQ-3',
        title: 'Turn slots',
        changeRequestIds: ['cr-41'],
        readyToClose: true,
      }),
    ]);
    const cell = crsCell('RQ-3 Turn slots');
    const chip = cell.querySelector('[data-slot="ready-chip"]');
    expect(chip?.textContent).toBe('Ready to close, waiting for you');
    expect(chip?.className).toContain('text-warning');
    expect(cell.firstElementChild?.firstElementChild).toBe(chip);
    expect(
      crsCell('RQ-22 Reopen a change request').querySelector('[data-slot="ready-chip"]'),
    ).toBeNull();
  });
});

describe('chipsOf', () => {
  it('keeps the row order within the waiting and the rest', () => {
    const summaries = new Map(Object.entries(SUMMARIES));
    expect(
      chipsOf(
        row({
          id: 'x',
          kind: 'epic',
          displayNumber: 'E-1',
          title: 'x',
          changeRequestIds: ['cr-42', 'cr-43', 'cr-41'],
        }),
        summaries,
      ).map((s) => s.id),
    ).toEqual(['cr-43', 'cr-42', 'cr-41']);
  });
});
