// @vitest-environment jsdom
// Done by the Dispatcher: each start it tried and each change of its switch, newest first, with
// its time, who switched it, and why a start was refused; a row that arrives while the page is
// open slides in once; an empty log says what will show there.

import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { actedRows } from '@/dispatch/features/in-flight/__fixtures__/dispatchReport';
import { CR, minutesAgo, uid } from '@/dispatch/features/in-flight/__fixtures__/inFlightView';

import { ActedLog } from './ActedLog';

afterEach(cleanup);

function rows(): HTMLElement[] {
  return screen.getAllByRole('listitem');
}

describe('ActedLog', () => {
  it('lists what it did, newest first, with who switched it and why a start was refused', () => {
    render(<ActedLog acted={actedRows()} />);
    const [off, started, refused, on] = rows();
    if (off === undefined || started === undefined || refused === undefined || on === undefined) {
      throw new Error('four rows');
    }
    expect(within(off).getByText('Switched off')).toBeTruthy();
    expect(within(off).getByText('by jana@ledgerly')).toBeTruthy();
    expect(within(started).getByText('Started CR-48')).toBeTruthy();
    expect(within(started).getByText('Its turn had come.')).toBeTruthy();
    expect(refused.dataset['outcome']).toBe('refused');
    expect(within(refused).getByText('Start of CR-46 refused')).toBeTruthy();
    expect(within(refused).getByText('CR-46 was started by someone else first.')).toBeTruthy();
    expect(within(on).getByText('Switched on')).toBeTruthy();
    // The time, in the viewer's timezone once hydrated.
    expect(off.textContent).toMatch(/\d{1,2}:\d{2}/);
  });

  it('slides in a row that arrives, once', () => {
    const { rerender } = render(<ActedLog acted={actedRows()} />);
    expect(rows().some((row) => row.dataset['fresh'] !== undefined)).toBe(false);
    rerender(
      <ActedLog
        acted={[
          {
            id: uid(805),
            kind: 'start',
            changeRequest: { id: CR[47], displayNumber: 'CR-47' },
            outcome: 'done',
            reason: null,
            by: 'system:dispatcher',
            at: minutesAgo(0),
          },
          ...actedRows(),
        ]}
      />,
    );
    const fresh = rows().filter((row) => row.dataset['fresh'] !== undefined);
    expect(fresh.map((row) => row.textContent)).toEqual([expect.stringContaining('Started CR-47')]);
  });

  it('says what will show when it has done nothing', () => {
    render(<ActedLog acted={[]} />);
    expect(
      screen.getByText('Nothing in the last 24 hours. Switched on, what it starts shows here.'),
    ).toBeTruthy();
  });
});
