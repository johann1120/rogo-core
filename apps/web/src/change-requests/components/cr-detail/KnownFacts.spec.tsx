// @vitest-environment jsdom
// The change request's known facts in its page header (verified-review-cycle 10.1, 10.3): each
// fact a document gave when it showed one of the change request's claims wrong — status, area,
// the fact, its source and the claim — with Accept / Decline on a proposed one (its statement and
// area editable first), Retire / Keep on one a run flagged; nothing at all while there is none.

import type { KnownFactWire } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { knownFactStatusChip } from '@/shared/lib/status';

import { KnownFactList } from './KnownFacts';

afterEach(() => {
  cleanup();
});

const AT = '2026-11-04T10:00:00.000Z';

function fact(patch: Partial<KnownFactWire> = {}): KnownFactWire {
  return {
    id: 'f1',
    repositoryId: 'repo',
    functionalArea: 'migrations',
    factKey: 'deploy-md-1a2b3c4d',
    statement: 'A failed migration refuses every later deploy with P3009.',
    source: { path: '_docs/deploy.md', line: 448, quote: 'refuses with **P3009**' },
    origin: {
      changeRequestId: 'cr-14',
      claimId: 'k01',
      claimStatement: 'the next container start runs it again',
    },
    status: 'proposed',
    decidedBy: null,
    decidedAt: null,
    retirement: null,
    handoff: {
      state: 'none',
      changeRequestId: null,
      claimedAt: null,
      persistedSha: null,
      persistedAt: null,
      inFile: false,
      branchHolds: null,
      claims: 0,
    },
    documentPath: '_rogo/facts/migrations.md',
    createdAt: AT,
    updatedAt: AT,
    ...patch,
  };
}

describe('KnownFactList', () => {
  it('renders nothing with no fact', () => {
    const { container } = render(<KnownFactList facts={[]} onDecide={vi.fn()} />);
    expect(container.innerHTML).toBe('');
  });

  it('shows a proposed fact with its source and the claim it showed wrong', () => {
    render(<KnownFactList facts={[fact()]} onDecide={vi.fn()} />);
    const item = screen.getByTestId('known-fact');
    expect(item.dataset['status']).toBe('proposed');
    expect(within(item).getByText('proposed').className).toContain(knownFactStatusChip('proposed'));
    expect(within(item).getByText('migrations')).toBeTruthy();
    expect(within(item).getByText(fact().statement)).toBeTruthy();
    expect(within(item).getByText('_docs/deploy.md:448')).toBeTruthy();
    expect(item.textContent).toContain(
      'which showed wrong: “the next container start runs it again”',
    );
    expect(screen.getByText(/1 waiting on you/u)).toBeTruthy();
  });

  it('accepts as proposed, or with the statement and area corrected first', () => {
    const onDecide = vi.fn(() => Promise.resolve());
    render(<KnownFactList facts={[fact()]} onDecide={onDecide} />);
    fireEvent.click(screen.getByTestId('known-fact-accept'));
    expect(onDecide).toHaveBeenLastCalledWith(fact(), { kind: 'decision', decision: 'accept' });

    fireEvent.click(screen.getByText('Edit before accepting'));
    fireEvent.change(screen.getByLabelText('Fact'), {
      target: { value: 'A failed migration is never re-applied.' },
    });
    fireEvent.change(screen.getByLabelText('Functional area'), { target: { value: 'database' } });
    fireEvent.click(screen.getByTestId('known-fact-accept'));
    expect(onDecide).toHaveBeenLastCalledWith(fact(), {
      kind: 'decision',
      decision: 'accept',
      statement: 'A failed migration is never re-applied.',
      area: 'database',
    });

    fireEvent.click(screen.getByTestId('known-fact-decline'));
    expect(onDecide).toHaveBeenLastCalledWith(fact(), { kind: 'decision', decision: 'decline' });
  });

  it('a flagged fact shows why, with Retire and Keep', () => {
    const flagged = fact({
      status: 'retirement_flagged',
      retirement: {
        flaggedAt: AT,
        changeRequestId: 'cr-20',
        reason: 'its source no longer says it: the quote is not in "A failed migration"',
        evidence: { path: '_docs/deploy.md', found: 'the quote is not in "A failed migration"' },
      },
    });
    const onDecide = vi.fn(() => Promise.resolve());
    render(<KnownFactList facts={[flagged]} onDecide={onDecide} />);
    expect(screen.getByTestId('known-fact-retirement').textContent).toContain(
      'its source no longer says it',
    );
    expect(screen.queryByTestId('known-fact-accept')).toBeNull();
    fireEvent.click(screen.getByTestId('known-fact-retire'));
    expect(onDecide).toHaveBeenLastCalledWith(flagged, { kind: 'retirement', decision: 'retire' });
    fireEvent.click(screen.getByTestId('known-fact-keep'));
    expect(onDecide).toHaveBeenLastCalledWith(flagged, { kind: 'retirement', decision: 'keep' });
  });

  it('an accepted fact says where its write stands, and offers no decision', () => {
    render(
      <KnownFactList
        facts={[fact({ status: 'accepted', handoff: { ...fact().handoff, state: 'pending' } })]}
        onDecide={vi.fn()}
      />,
    );
    expect(screen.getByText(/waiting for the next change request in its area/u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(screen.queryByText(/waiting on you/u)).toBeNull();
  });

  it('shows a failed decision under its fact', () => {
    render(
      <KnownFactList
        facts={[fact()]}
        onDecide={vi.fn()}
        errors={{ f1: 'deciding the fact failed (409): the fact is accepted, not proposed' }}
      />,
    );
    expect(screen.getByText(/deciding the fact failed \(409\)/u)).toBeTruthy();
  });
});
