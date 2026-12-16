// @vitest-environment jsdom

// The toolbar's Created by filter (stage 4, 11): People first, then each system
// that filed work items under Systems, each with its count; a pick hands the
// whole view back with the value; the chip names what it holds; Reset shows.

import type { WorkItemListResponse } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ListView } from './listModel';
import { WorkItemsToolbar } from './WorkItemsToolbar';

afterEach(cleanup);

const POSTMORTEMS = '00000000-0000-4000-8000-0000000000c1';
const PAGER = '00000000-0000-4000-8000-0000000000c2';

const LIST: WorkItemListResponse = {
  data: [],
  total: 9,
  customerTotal: 9,
  counts: {
    kind: {},
    status: {},
    functionalArea: {},
    project: {},
    createdBy: { people: 6, [POSTMORTEMS]: 2, [PAGER]: 1 },
  },
  names: {
    projects: {},
    functionalAreas: {},
    systems: { [POSTMORTEMS]: { name: 'Postmortems' }, [PAGER]: { name: 'Pager alerts' } },
  },
};

const OPEN_VIEW: ListView = {
  statuses: ['todo', 'in_progress'],
  kinds: [],
  functionalAreas: [],
  projectIds: [],
  createdBy: [],
  q: '',
  folded: [],
};

function renderToolbar(view: ListView = OPEN_VIEW) {
  const onViewChange = vi.fn();
  render(
    <WorkItemsToolbar
      view={view}
      list={LIST}
      repositories={[]}
      products={[]}
      allItems={[]}
      onViewChange={onViewChange}
      onReset={vi.fn()}
      onSubmitSearch={vi.fn()}
    />,
  );
  return { onViewChange };
}

describe('WorkItemsToolbar — Created by', () => {
  it('lists People, then each system under Systems, each with its count', async () => {
    renderToolbar();
    await userEvent.click(screen.getByRole('button', { name: 'Created by' }));

    const options = screen.getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      'People6',
      'Pager alerts1',
      'Postmortems2',
    ]);
    const systems = screen.getByRole('group', { name: 'Systems' });
    expect(within(systems).getAllByRole('option')).toHaveLength(2);
    expect(
      within(systems).getAllByRole('option')[0]?.querySelector('[data-slot="system-icon"]'),
    ).not.toBeNull();
    expect(screen.getByText('Systems file work items with their own Auth0 client.')).toBeTruthy();
  });

  it('hands the view back with the system picked', async () => {
    const { onViewChange } = renderToolbar();
    await userEvent.click(screen.getByRole('button', { name: 'Created by' }));
    await userEvent.click(screen.getByRole('option', { name: /Postmortems/ }));
    expect(onViewChange).toHaveBeenCalledWith({ ...OPEN_VIEW, createdBy: [POSTMORTEMS] });
  });

  it('names what it holds, clears with its ×, and lets Reset show', async () => {
    const { onViewChange } = renderToolbar({ ...OPEN_VIEW, createdBy: [POSTMORTEMS, PAGER] });
    expect(screen.getByRole('button', { name: 'Created by: Systems' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reset' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Clear the Created by filter' }));
    expect(onViewChange).toHaveBeenCalledWith({ ...OPEN_VIEW, createdBy: [] });
  });

  it('says People when only people are chosen', () => {
    renderToolbar({ ...OPEN_VIEW, createdBy: ['people'] });
    expect(screen.getByRole('button', { name: 'Created by: People' })).toBeTruthy();
  });
});
