// @vitest-environment jsdom
// The round's failed list on the obligation ledger (obligation-list-review-and-scoped-revision
// 2.2): a disputed obligation on the list is a failed row with its reason and what it must hold
// to; a failed verification, a person's comment and a dispute of another producer's list are rows
// of their own; a record from before the failed list reads as it did.

import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  failedSnapshot,
  L3_REASON,
  L3_TO_HOLD,
  PERSON_COMMENT,
  SECURITY_REASON,
  siblingSnapshot,
  UPSTREAM_REASON,
  VERIFY_OUTPUT,
} from './__fixtures__/failedList';
import { designOne, gateSnapshot, l3One, OBLIGATION } from './__fixtures__/gateCycle';
import { DoerObligationLedger, ReviewObligationLedgers } from './ObligationLedger';

afterEach(cleanup);

function rowFor(id: string): HTMLElement {
  const row = screen.getAllByTestId('obligation-row').find((r) => r.dataset['obligationId'] === id);
  if (row === undefined) throw new Error(`no row ${id}`);
  return row;
}

function failedRows(source: string): HTMLElement[] {
  return screen.queryAllByTestId('failed-entry-row').filter((r) => r.dataset['source'] === source);
}

describe("the doer's ledger with its round's failed list", () => {
  it('marks a disputed obligation on the list failed, with each reason and what it must hold to', () => {
    render(<DoerObligationLedger record={designOne} snapshot={failedSnapshot()} />);
    const row = rowFor(OBLIGATION);
    expect(row.dataset['failed']).toBe('true');
    expect(row.dataset['disputed']).toBe('true');
    const cell = within(row).getByTestId('obligation-failed');
    expect(within(cell).getAllByTestId('obligation-failed-pill')).toHaveLength(2);
    expect(within(cell).getByText('Design Review L3')).toBeTruthy();
    // Each reason and what it must hold to are the row's detail, beneath it.
    const detail = within(row).getByTestId('obligation-failed-detail');
    expect(
      within(detail)
        .getAllByTestId('failed-reason')
        .map((n) => n.textContent),
    ).toEqual([L3_REASON, SECURITY_REASON]);
    expect(within(detail).getByTestId('failed-to-hold').textContent).toBe(`To hold: ${L3_TO_HOLD}`);
    expect(screen.getByTestId('obligation-failed-header').textContent).toBe('Failed list');
    // The obligation no one disputed is no failed row.
    expect(rowFor('std.naming#1').dataset['failed']).toBe('false');
  });

  it('shows the verification, the person and the upstream dispute as rows of their own', () => {
    render(<DoerObligationLedger record={designOne} snapshot={failedSnapshot()} />);
    const [verifier] = failedRows('verifier');
    if (verifier === undefined) throw new Error('no verifier row');
    // The failing output is folded until opened.
    const output = within(verifier).getByTestId('failed-output');
    expect(output.tagName).toBe('DETAILS');
    expect(output.hasAttribute('open')).toBe(false);
    expect(output.textContent).toContain(VERIFY_OUTPUT);
    expect(within(verifier).getByTestId('failed-files').textContent).toBe('src/harness.spec.ts');

    const [person] = failedRows('person');
    expect(person?.textContent).toContain(PERSON_COMMENT);
    expect(person?.textContent).toContain('Design Review — Security');

    const [upstream] = failedRows('reviewer');
    expect(upstream?.textContent).toContain('plan.migration#1');
    expect(upstream?.textContent).toContain(UPSTREAM_REASON);

    expect(screen.getByTestId('obligation-ledger-counts').textContent).toContain(
      '5 on the failed list',
    );
  });

  it('reads as before on records from before the failed list', () => {
    render(<DoerObligationLedger record={designOne} snapshot={gateSnapshot()} />);
    expect(screen.queryByTestId('obligation-failed-header')).toBeNull();
    expect(screen.queryAllByTestId('failed-entry-row')).toHaveLength(0);
    expect(rowFor(OBLIGATION).dataset['failed']).toBe('false');
    expect(screen.getByTestId('obligation-ledger-counts').textContent).not.toContain('failed');
  });
});

describe("a review's ledger with its own stamped disputes", () => {
  it('marks the obligation it disputed failed, and nothing of another producer', () => {
    const snap = failedSnapshot();
    const review = snap.crActivityRecords.find((r) => r.id === l3One.id) ?? null;
    render(<ReviewObligationLedgers record={review} snapshot={snap} />);
    const row = rowFor(OBLIGATION);
    expect(row.dataset['failed']).toBe('true');
    expect(within(row).getByTestId('failed-reason').textContent).toBe(L3_REASON);
    expect(screen.queryAllByTestId('failed-entry-row')).toHaveLength(0);
  });
});

it.each([
  false,
  true,
])('keeps sibling proof and pending owner before and after handoff (%s)', (revised) => {
  render(<DoerObligationLedger record={designOne} snapshot={siblingSnapshot(revised)} />);
  const rows = within(rowFor(OBLIGATION)).getAllByTestId('finding-history');
  expect(rows).toHaveLength(2);
  expect(rows[0]?.textContent).toContain('guarded at entry');
  expect(rows[0]?.textContent).toContain('handler:3');
  expect(rows[1]?.textContent).toContain('Waiting for person');
});
