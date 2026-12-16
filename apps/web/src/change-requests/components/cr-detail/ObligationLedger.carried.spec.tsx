// @vitest-environment jsdom
// Carried words on the obligation ledger (obligation-list-review-and-scoped-revision 3.2, 4.3): a
// reviewer's confirm carried from an earlier round of its gate run is its word on the row —
// confirmed, marked "carried from round N", naming the record that made it, with that record's
// reason — never "—"; a revise's answer carried unchanged from its base is marked "carried from"
// that record, a changed answer is not. A record without the stamps reads as it did.

import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { ActivityRecordRow } from '../../lib/snapshotTypes';
import { OBLIGATION } from './__fixtures__/gateCycle';
import {
  designOne,
  designTwo,
  l3Two,
  NAMING,
  NAMING_REASON,
  RECORDS,
  reviseSnapshot,
  unstamped,
} from './__fixtures__/reviseStamps';
import { DoerObligationLedger, ReviewObligationLedgers } from './ObligationLedger';
import {
  doerOf,
  isReasonlessConfirm,
  ledgerCounts,
  ledgerRows,
  reviewersFor,
} from './obligationLedgerModel';

afterEach(cleanup);

const label = (type: string) => type;

function rowEl(id: string): HTMLElement {
  const row = screen
    .getAllByTestId('obligation-row')
    .find((el) => el.dataset['obligationId'] === id);
  if (row === undefined) throw new Error(`no row ${id}`);
  return row;
}

function rowsOf(record: ActivityRecordRow, records = RECORDS) {
  const snap = reviseSnapshot(records);
  const doer = doerOf(record);
  if (doer === null) throw new Error('fixture is a doer');
  return ledgerRows(doer, reviewersFor(record, snap, label));
}

describe('the ledger model', () => {
  it('reads a carried confirm as the reviewer’s confirm, with its round, record and reason', () => {
    const [reviewer] = reviewersFor(designTwo, reviseSnapshot(), label);
    expect(reviewer?.carried).toEqual([
      { obligationId: NAMING, fromRecordId: 'rec-l3-1', round: 1, reason: NAMING_REASON },
    ]);
    const naming = rowsOf(designTwo).find((r) => r.id === NAMING);
    expect(naming?.verdicts.get(l3Two.id)).toEqual({
      assessment: 'confirmed',
      reason: NAMING_REASON,
      carried: { fromRecordId: 'rec-l3-1', round: 1 },
    });
    expect(naming?.confirmed).toBe(true);
  });

  it('counts a carried confirm as confirmed, never as a confirm with no reason', () => {
    // Its source record off the page: no reason to show, still not flagged.
    const rows = rowsOf(designTwo, [designOne, designTwo, l3Two]);
    const verdict = rows.find((r) => r.id === NAMING)?.verdicts.get(l3Two.id);
    expect(verdict?.reason).toBeUndefined();
    expect(verdict !== undefined && isReasonlessConfirm(verdict)).toBe(false);
    expect(ledgerCounts(rows)).toMatchObject({ items: 2, confirmed: 2, disputed: 0, noReason: 0 });
  });

  it('marks only the answers the revise carried unchanged', () => {
    const rows = rowsOf(designTwo);
    expect(rows.map((r) => [r.id, r.answerCarriedFrom])).toEqual([
      [OBLIGATION, null],
      [NAMING, 'rec-design-1'],
    ]);
  });

  it('reads records without the stamps as before: no carried word', () => {
    const records = RECORDS.map((r) => unstamped(r));
    const two = records.find((r) => r.id === designTwo.id);
    if (two === undefined) throw new Error('no design two');
    const rows = rowsOf(two, records);
    expect(rows.find((r) => r.id === NAMING)?.verdicts.has(l3Two.id)).toBe(false);
    expect(rows.every((r) => r.answerCarriedFrom === null)).toBe(true);
  });
});

describe('DoerObligationLedger — carried words', () => {
  it('shows the carried confirm in the reviewer’s column and the carried answer', () => {
    render(<DoerObligationLedger record={designTwo} snapshot={reviseSnapshot()} />);
    expect(screen.getByTestId('obligation-ledger-counts').textContent).toBe(
      '2 items · 2 confirmed · 0 disputed',
    );
    const naming = rowEl(NAMING);
    const verdict = within(naming).getByTestId('obligation-verdict');
    expect(within(verdict).getByText('confirmed')).toBeTruthy();
    const carried = within(verdict).getByTestId('obligation-verdict-carried');
    expect(carried.textContent).toBe('carried from round 1');
    expect(carried.dataset['from']).toBe('rec-l3-1');
    expect(carried.getAttribute('title')).toContain('rec-l3-1');
    expect(within(naming).getByTestId('obligation-verdict-detail').textContent).toContain(
      NAMING_REASON,
    );
    expect(within(verdict).queryByTestId('obligation-no-reason')).toBeNull();
    expect(within(naming).getByTestId('obligation-answer-carried').textContent).toBe(
      'carried from rec-design-1',
    );

    // The fresh answer and the reviewer's own confirm: unmarked.
    const ten = rowEl(OBLIGATION);
    expect(within(ten).queryByTestId('obligation-answer-carried')).toBeNull();
    expect(within(ten).queryByTestId('obligation-verdict-carried')).toBeNull();
  });

  it('a record without the stamps renders as it did: "—" where nothing was attested', () => {
    const records = RECORDS.map((r) => unstamped(r));
    const two = records.find((r) => r.id === designTwo.id) ?? null;
    render(<DoerObligationLedger record={two} snapshot={reviseSnapshot(records)} />);
    expect(screen.getByTestId('obligation-ledger-counts').textContent).toBe(
      '2 items · 1 confirmed · 0 disputed',
    );
    const verdict = within(rowEl(NAMING)).getByTestId('obligation-verdict');
    expect(verdict.textContent).toBe('—');
    expect(screen.queryByTestId('obligation-answer-carried')).toBeNull();
    expect(screen.queryByTestId('obligation-verdict-carried')).toBeNull();
  });
});

describe('ReviewObligationLedgers — inside the review that carried', () => {
  it('shows its carried confirm on the producer’s list it re-checked', () => {
    render(<ReviewObligationLedgers record={l3Two} snapshot={reviseSnapshot()} />);
    const ledger = screen.getByTestId('obligation-ledger');
    expect(ledger.textContent).toContain('Obligations attested — Solution Architect');
    const carried = within(rowEl(NAMING)).getByTestId('obligation-verdict-carried');
    expect(carried.textContent).toBe('carried from round 1');
    expect(within(rowEl(NAMING)).getByTestId('obligation-verdict-detail').textContent).toContain(
      NAMING_REASON,
    );
  });

  it('a review that carried nothing on a producer shows no carried mark', () => {
    render(<ReviewObligationLedgers record={unstamped(l3Two)} snapshot={reviseSnapshot()} />);
    expect(screen.queryByTestId('obligation-verdict-carried')).toBeNull();
  });
});
