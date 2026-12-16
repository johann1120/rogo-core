// @vitest-environment jsdom
// What a change request waits for, in one line with its way on (_plans/functional-areas/
// functional-area-hierarchy.md, Phase 5): each piece of started work a link with where they meet;
// the report's held note with Allow together, saying when the grant did not go through; a refused
// Start's note making its own calls — refused again, it says the new refusal; through, it hands
// back; failed, it says why.

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiError } from '@/shared/lib/browserApi';

import type { StartRefusal } from './startRefusal';
import { HeldNote, RefusedStart, refusedStartNote, WaitsNote } from './WaitsNote';

afterEach(cleanup);

const WAITS = [
  { changeRequestId: 'cr-5', displayNumber: 'CR-5', functionalAreas: ['Payments'] },
  { changeRequestId: 'cr-7', displayNumber: 'CR-7', functionalAreas: [] },
  { changeRequestId: 'cr-9', displayNumber: 'CR-9', functionalAreas: ['Ledger', 'Refunds'] },
];

const WARNED: StartRefusal = {
  held: false,
  reason: 'overlap',
  message: 'm',
  waitsFor: [{ changeRequestId: 'cr-5', displayNumber: 'CR-5', functionalAreas: ['payments'] }],
};

describe('WaitsNote', () => {
  it('names each piece of started work, linked, with where they meet', () => {
    render(<WaitsNote tone="held" reason="overlap" waitsFor={WAITS} />);
    const note = document.querySelector<HTMLElement>('[data-slot="waits-note"]');
    expect(note?.textContent).toBe(
      'Held: waits for CR-5 (Payments), CR-7 and CR-9 (Ledger, Refunds), started work it overlaps.',
    );
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/delivery?cr=cr-5',
      '/delivery?cr=cr-7',
      '/delivery?cr=cr-9',
    ]);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('HeldNote', () => {
  it('grants every pair, and says when it did not go through', async () => {
    const user = userEvent.setup();
    const onAllow = vi.fn(() => Promise.reject(new Error('Forbidden')));
    const pairs = [{ earlierChangeRequestId: 'cr-5', laterChangeRequestId: 'cr-1' }];
    render(
      <HeldNote
        held={{ reason: 'overlap', waitsFor: WAITS.slice(0, 1), startable: false, allow: pairs }}
        subject="CR-1"
        onAllow={onAllow}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Allow CR-1 together' }));
    expect(onAllow).toHaveBeenCalledWith(pairs);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Allow together did not go through: Forbidden. Try again.',
    );
  });

  it('offers no Allow together without a grant to make', () => {
    render(
      <HeldNote
        held={{ reason: 'code_map_invalid', waitsFor: [], startable: true, allow: [] }}
        onAllow={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('RefusedStart', () => {
  it('says a refusal again, hands back when it goes through, and says a failure', async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    const onAnyway = vi.fn<() => Promise<void>>().mockRejectedValueOnce(
      new BrowserApiError('held now', 409, 'OVERLAP_HELD', {
        reason: 'overlap',
        waitsFor: [{ changeRequestId: 'cr-5', ref: 'CR-5', functionalAreas: ['payments'] }],
      }),
    );
    const onAllow = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('Not started'))
      .mockResolvedValueOnce();
    render(
      <RefusedStart
        refusal={WARNED}
        changeRequest={{ id: 'cr-1', displayNumber: 'CR-1' }}
        areaName={(id) => (id === 'payments' ? 'Payments' : id)}
        onAnyway={onAnyway}
        onAllow={onAllow}
        onDone={onDone}
      />,
    );
    expect(screen.getByRole('status').textContent).toMatch(
      /^Overlaps started work: CR-5 \(Payments\)\./,
    );
    await user.click(screen.getByRole('button', { name: 'Start CR-1 anyway' }));
    // Switched on meanwhile: held now, Allow together the way on.
    expect((await screen.findByRole('status')).textContent).toMatch(
      /^Not started: it waits for CR-5/,
    );
    await user.click(screen.getByRole('button', { name: 'Allow CR-1 together' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Allow together did not go through: Not started. Try again.',
    );
    await user.click(screen.getByRole('button', { name: 'Allow CR-1 together' }));
    expect(onAllow).toHaveBeenLastCalledWith([
      { earlierChangeRequestId: 'cr-5', laterChangeRequestId: 'cr-1' },
    ]);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('is a note only for an overlap refusal', () => {
    const props = { changeRequest: null, onAnyway: vi.fn(() => Promise.resolve()) };
    expect(refusedStartNote(new BrowserApiError('no', 409, 'NOT_READY'), props)).toBeNull();
    expect(
      refusedStartNote(new BrowserApiError('w', 409, 'OVERLAP_WARNING', {}), props),
    ).not.toBeNull();
  });
});
