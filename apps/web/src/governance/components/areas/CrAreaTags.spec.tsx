// @vitest-environment jsdom

// A change request's functional area chips (15-functional-domain-gates, 15.4): its list's
// projection on `metadata.areas`, with what the code map does not have yet marked — a new
// functional area this change creates, and one it amends.

import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/work-tracking/lib/workItemsClient', () => ({
  fetchFunctionalAreas: vi.fn(() => Promise.resolve([])),
}));

import { CrAreaTags } from './CrAreaTags';

afterEach(cleanup);

const REPO = '0b6f8f6e-1d5c-4f7e-9a39-6f1f7c2a0004';

function cr(areas: unknown[]) {
  return { id: 'cr-1', repositoryId: REPO, metadata: { areas } };
}

describe('CrAreaTags', () => {
  it('marks a new functional area and an amended one, with the reason on hover', () => {
    render(
      <CrAreaTags
        cr={cr([
          { area: 'invoicing', role: 'primary', reason: 'invoices', status: 'existing' },
          {
            area: 'payments',
            role: 'touched',
            reason: 'recording a payment',
            status: 'new',
            parent: 'invoicing',
          },
          { area: 'reports', role: 'touched', reason: 'a new total', status: 'amend' },
        ])}
        apiUrl="https://api.test"
        accessToken="t"
      />,
    );
    const marks = screen.getByTestId('area-status-marks');
    expect(within(marks).getByText('new · payments')).toHaveProperty(
      'title',
      'recording a payment',
    );
    expect(within(marks).getByText('amend · reports')).toBeTruthy();
    expect(within(marks).queryByText(/invoicing/)).toBeNull();
  });

  it('marks nothing for a list of existing functional areas, or a CR from before the list', () => {
    render(
      <CrAreaTags
        cr={cr([
          { area: 'invoicing', role: 'primary', reason: 'invoices', status: 'existing' },
          { area: 'reports', role: 'touched', reason: 'r' },
        ])}
        apiUrl="https://api.test"
        accessToken="t"
      />,
    );
    expect(screen.queryByTestId('area-status-marks')).toBeNull();
    expect(screen.getByTestId('area-tags')).toBeTruthy();
  });
});
