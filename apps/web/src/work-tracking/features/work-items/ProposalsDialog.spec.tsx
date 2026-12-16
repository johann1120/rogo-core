// @vitest-environment jsdom

// The proposals dialog (CR-9), drawn from a workspace the spec hands it: full size and titled
// Proposed; a listbox with one selected option, one Tab stop and ↑/↓/Home/End moving the
// selection; Show / Hide declined; the empty, loading, retry and not-found states; the list
// shown instead of the detail by All proposals, kept through refreshed props; and its width
// remembered under its own key, in a body as tall as New's.

import type { WorkItemProposalWire } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProposalsDialog } from './ProposalsDialog';
import { IDLE_ENTRY, type Proposals } from './useProposals';

const CUSTOMER = '00000000-0000-4000-8000-0000000000a1';

function proposal(
  over: Partial<WorkItemProposalWire> & Pick<WorkItemProposalWire, 'id'>,
): WorkItemProposalWire {
  return {
    customerId: CUSTOMER,
    kind: 'bug',
    key: `cr-reviewer/${over.id.slice(-2)}`,
    status: 'pending',
    draft: { title: `Proposal ${over.id.slice(-2)}`, description: 'It loops.' },
    rationale: 'Seen twice.',
    changeRequestId: '00000000-0000-4000-8000-0000000000e1',
    changeRequestRef: 'CR-12',
    proposer: { kind: 'system', id: '00000000-0000-4000-8000-0000000000c1', name: 'cr-reviewer' },
    proposedBy: null,
    decidedBy: null,
    decidedAt: null,
    note: null,
    projectId: null,
    workItemId: null,
    workItemRef: null,
    filingError: null,
    link: `http://web.test/work-item-proposals/${over.id}`,
    createdAt: '2026-10-07T10:00:00.000Z',
    updatedAt: '2026-10-07T10:00:00.000Z',
    ...over,
  };
}

const P1 = proposal({ id: '00000000-0000-4000-8000-0000000000f1' });
const P2 = proposal({ id: '00000000-0000-4000-8000-0000000000f2' });
const P3 = proposal({ id: '00000000-0000-4000-8000-0000000000f3' });

// The list's entry at `index`, which the spec knows is there.
function nth<T>(list: readonly T[], index: number): T {
  const found = list.at(index);
  if (found === undefined) throw new Error(`nothing at ${String(index)}`);
  return found;
}

// jsdom lays nothing out: the focused option asks to be scrolled into view.
const scrolled = vi.fn();
Element.prototype.scrollIntoView = scrolled;

function workspace(over: Partial<Proposals> = {}): Proposals {
  const rows = over.rows ?? [P1, P2, P3];
  const selectedId = over.selectedId === undefined ? (rows[0]?.id ?? null) : over.selectedId;
  const shown = rows.find((row) => row.id === selectedId) ?? null;
  return {
    count: rows.length,
    rows,
    loading: false,
    noneDeclined: false,
    failed: { open: false, declined: false, selected: false },
    retry: vi.fn(),
    dialogOpen: true,
    open: vi.fn(),
    close: vi.fn(),
    selectedId,
    selected: selectedId === null ? null : { id: selectedId, state: 'shown', proposal: shown },
    select: vi.fn(),
    listShown: false,
    showList: vi.fn(),
    declinedShown: false,
    showDeclined: vi.fn(),
    entry: () => IDLE_ENTRY,
    editEntry: vi.fn(),
    cancelEntry: vi.fn(),
    accept: vi.fn(),
    fileIt: vi.fn(),
    decline: vi.fn(),
    reconsider: vi.fn(),
    visit: 1,
    isCurrent: () => true,
    isShowing: () => true,
    releaseArrival: vi.fn(),
    ...over,
  };
}

function renderDialog(ws: Proposals, onSelect = vi.fn()) {
  const view = render(
    <ProposalsDialog
      workspace={ws}
      products={[]}
      onClose={vi.fn()}
      onSelect={onSelect}
      onFiled={vi.fn()}
    />,
  );
  return { ...view, onSelect };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  scrolled.mockClear();
});

describe('ProposalsDialog', () => {
  it('lists one selected option, the Tab stop, and shows its detail', () => {
    renderDialog(workspace({ selectedId: P2.id }));
    const options = screen.getAllByRole('option', { hidden: true });
    expect(options.map((o) => o.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
    expect(options.map((o) => o.tabIndex)).toEqual([-1, 0, -1]);
    expect(screen.getByRole('article', { name: P2.draft.title, hidden: true })).toBeTruthy();
  });

  it('moves the selection with ↑/↓, Home and End, keeping a narrow list shown', async () => {
    const { onSelect } = renderDialog(workspace({ selectedId: P2.id }));
    const selected = nth(screen.getAllByRole('option', { hidden: true }), 1);
    selected.focus();
    await userEvent.keyboard('{ArrowDown}');
    await userEvent.keyboard('{ArrowUp}');
    await userEvent.keyboard('{Home}');
    await userEvent.keyboard('{End}');
    expect(onSelect.mock.calls).toEqual([
      [P3.id, { keepList: true }],
      [P1.id, { keepList: true }],
      [P1.id, { keepList: true }],
      [P3.id, { keepList: true }],
    ]);
  });

  it('focuses and scrolls to the option the keys moved to', async () => {
    const ws = workspace({ selectedId: P1.id });
    const { rerender, onSelect } = renderDialog(ws);
    nth(screen.getAllByRole('option', { hidden: true }), 0).focus();
    await userEvent.keyboard('{ArrowDown}');
    rerender(
      <ProposalsDialog
        workspace={{
          ...ws,
          selectedId: P2.id,
          selected: { id: P2.id, state: 'shown', proposal: P2 },
        }}
        products={[]}
        onClose={vi.fn()}
        onSelect={onSelect}
        onFiled={vi.fn()}
      />,
    );
    const second = nth(screen.getAllByRole('option', { hidden: true }), 1);
    expect(document.activeElement).toBe(second);
    expect(scrolled).toHaveBeenCalled();
  });

  it('offers Show declined, and Hide declined once shown', async () => {
    const ws = workspace();
    const { unmount } = renderDialog(ws);
    await userEvent.click(screen.getByRole('button', { name: 'Show declined', hidden: true }));
    expect(ws.showDeclined).toHaveBeenCalledWith(true);
    unmount();
    const shown = workspace({ declinedShown: true, noneDeclined: true });
    renderDialog(shown);
    expect(screen.getByText('Nothing was declined.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Hide declined', hidden: true }));
    expect(shown.showDeclined).toHaveBeenCalledWith(false);
  });

  it('says there are no open proposals, and that it is reading them', () => {
    const { unmount } = renderDialog(workspace({ rows: [], selectedId: null }));
    expect(screen.getByText('No open proposals.')).toBeTruthy();
    expect(screen.queryByRole('listbox', { hidden: true })).toBeNull();
    unmount();
    renderDialog(workspace({ rows: [], selectedId: null, loading: true }));
    expect(screen.getByText('Reading the proposals…')).toBeTruthy();
  });

  it('offers a retry for a list that failed, and for a selection that failed', async () => {
    const ws = workspace({
      failed: { open: true, declined: false, selected: false },
      selectedId: 'x',
      selected: { id: 'x', state: 'failed', proposal: null },
    });
    renderDialog(ws);
    const retries = screen.getAllByRole('button', { name: 'Retry', hidden: true });
    await userEvent.click(nth(retries, 0));
    await userEvent.click(nth(retries, 1));
    expect(ws.retry).toHaveBeenNthCalledWith(1, 'open');
    expect(ws.retry).toHaveBeenNthCalledWith(2, 'selected');
  });

  it('says a linked proposal is not this customer’s', () => {
    const id = '00000000-0000-4000-8000-0000000000ff';
    renderDialog(workspace({ selectedId: id, selected: { id, state: 'missing', proposal: null } }));
    expect(screen.getByRole('status').textContent).toContain(
      `No proposal ${id} for this customer.`,
    );
  });

  it('shows the list instead of the detail once All proposals is asked, through refreshed props', () => {
    const ws = workspace({ selectedId: P2.id, listShown: true });
    const { rerender } = renderDialog(ws);
    expect(screen.queryByRole('article', { hidden: true })).toBeNull();
    rerender(
      <ProposalsDialog
        workspace={{ ...ws, rows: [P3, P1, P2] }}
        products={[]}
        onClose={vi.fn()}
        onSelect={vi.fn()}
        onFiled={vi.fn()}
      />,
    );
    expect(screen.queryByRole('article', { hidden: true })).toBeNull();
    const selected = screen
      .getAllByRole('option', { hidden: true })
      .find((o) => o.getAttribute('aria-selected') === 'true');
    expect(selected?.dataset['proposalId']).toBe(P2.id);
  });
});
