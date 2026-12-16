// @vitest-environment jsdom

// One proposal in the proposals dialog's list (CR-9): an option with its kind, title, status, the
// description's first line and its source — the change request, else who proposed it — and
// nothing else: no rationale, no draft field, no action.

import type { WorkItemProposalWire } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProposalListRow } from './ProposalListRow';

function proposal(over: Partial<WorkItemProposalWire> = {}): WorkItemProposalWire {
  return {
    id: '00000000-0000-4000-8000-0000000000f1',
    customerId: '00000000-0000-4000-8000-0000000000a1',
    kind: 'bug',
    key: 'cr-reviewer/f1',
    status: 'pending',
    draft: {
      title: 'Facts are lost on restart',
      description: '\nThe worker drops them.\nSecond line.',
      expected: 'Facts kept',
      steps: '1. Restart the worker',
    },
    rationale: 'Seen on three runs.',
    changeRequestId: '00000000-0000-4000-8000-0000000000e1',
    changeRequestRef: 'CR-12',
    proposer: { kind: 'system', id: '00000000-0000-4000-8000-0000000000c1', name: 'cr-reviewer' },
    proposedBy: 'models',
    decidedBy: null,
    decidedAt: null,
    note: null,
    projectId: null,
    workItemId: null,
    workItemRef: null,
    filingError: null,
    link: 'http://web.test/work-item-proposals/f1',
    createdAt: '2026-10-07T10:00:00.000Z',
    updatedAt: '2026-10-07T10:00:00.000Z',
    ...over,
  };
}

function renderRow(row: WorkItemProposalWire, selected = false, onSelect = vi.fn()) {
  render(
    <div role="listbox" aria-label="Proposals">
      <ProposalListRow
        proposal={row}
        selected={selected}
        focusable={selected}
        onSelect={onSelect}
      />
    </div>,
  );
  return screen.getByRole('option');
}

afterEach(cleanup);

describe('ProposalListRow', () => {
  it.each([
    ['request', 'Request'],
    ['bug', 'Bug'],
    ['tech_debt', 'Tech debt'],
  ] as const)('shows a %s’s kind, title, status, first line and change request', (kind, label) => {
    const option = renderRow(proposal({ kind }));
    expect(within(option).getByText(label)).toBeTruthy();
    expect(within(option).getByText('Facts are lost on restart')).toBeTruthy();
    expect(within(option).getByText('Proposed')).toBeTruthy();
    expect(within(option).getByTestId('proposal-summary').textContent).toBe(
      'The worker drops them.',
    );
    expect(within(option).getByTestId('proposal-source').textContent).toBe('CR-12');
  });

  it.each([
    ['pending', 'Proposed'],
    ['accepted', 'Accepted'],
    ['declined', 'Declined'],
  ] as const)('says a %s one is %s', (status, word) => {
    const option = renderRow(proposal({ status }));
    expect(within(option).getByText(word)).toBeTruthy();
  });

  it('names who proposed it when it came from no change request', () => {
    const option = renderRow(
      proposal({
        changeRequestId: null,
        changeRequestRef: null,
        proposer: { kind: 'person', sub: 'auth0|ada:editor' },
      }),
    );
    expect(within(option).getByTestId('proposal-source').textContent).toBe('auth0|ada:editor');
  });

  it('carries no rationale, no other draft field and no action', () => {
    const option = renderRow(proposal({ status: 'accepted', workItemRef: 'B-4' }));
    expect(within(option).queryByText('Seen on three runs.')).toBeNull();
    expect(within(option).queryByText('Second line.', { exact: false })).toBeNull();
    expect(within(option).queryByText('Facts kept')).toBeNull();
    expect(within(option).queryByText('1. Restart the worker')).toBeNull();
    expect(within(option).queryByText('models')).toBeNull();
    expect(within(option).queryAllByRole('button')).toEqual([]);
    expect(within(option).queryAllByRole('link')).toEqual([]);
  });

  it('is selected, and the Tab stop, when it is the selection; a click or Enter selects it', async () => {
    const onSelect = vi.fn();
    const option = renderRow(proposal(), true, onSelect);
    expect(option.getAttribute('aria-selected')).toBe('true');
    expect(option.tabIndex).toBe(0);
    expect(option.className).toContain('bg-accent/10');
    await userEvent.click(option);
    option.focus();
    await userEvent.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it('is not selected, and out of the Tab order, otherwise', () => {
    const option = renderRow(proposal());
    expect(option.getAttribute('aria-selected')).toBe('false');
    expect(option.tabIndex).toBe(-1);
    expect(option.className).not.toContain('bg-accent/10');
  });
});
