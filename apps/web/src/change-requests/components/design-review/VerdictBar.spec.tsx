// @vitest-environment jsdom

// The bar's real logic is the gate: which verbs are live, what a disabled one
// says about itself, and that each editor sends the structured payload rather
// than a free-text blob.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { VerdictGates } from './reviewReducer';
import { VerdictBar } from './VerdictBar';

afterEach(cleanup);

const OPEN: VerdictGates = {
  allDispositioned: true,
  mustAnswered: true,
  canApprove: true,
  canApproveWithConditions: true,
  canRevise: false,
  blockedReasons: [],
};

const OBJECTED: VerdictGates = { ...OPEN, canApprove: false, canRevise: true };

const COMMENTS = [
  {
    id: 'c1',
    doc: 'design.md',
    sectionId: 'design#approach',
    comment: ['name the retry budget'],
    kind: 'must_fix' as const,
  },
];

const CONDITIONS = [
  { id: 'cond-1', condition: 'name the retry budget', checkAt: 'final_review' as const },
];

function renderBar(over: Partial<React.ComponentProps<typeof VerdictBar>> = {}) {
  const onSubmit = vi.fn();
  render(
    <VerdictBar
      revisionId={3}
      gates={OPEN}
      prefilledConditions={CONDITIONS}
      prefilledComments={COMMENTS}
      busy={false}
      posted={false}
      error={null}
      onSubmit={onSubmit}
      {...over}
    />,
  );
  return onSubmit;
}

describe('VerdictBar gating', () => {
  it('names the consequence and the revision on approve', () => {
    renderBar();
    expect(screen.getByTestId('verdict-approve').textContent).toContain(
      'starts planning against revision 3',
    );
  });

  it('disables the verbs the gate closed and prints the reasons inline', () => {
    renderBar({
      gates: {
        ...OPEN,
        canApprove: false,
        canApproveWithConditions: false,
        canRevise: false,
        blockedReasons: ['2 section(s) not yet reviewed'],
      },
    });
    expect(screen.getByTestId('verdict-approve')).toHaveProperty('disabled', true);
    expect(screen.getByTestId('verdict-revise')).toHaveProperty('disabled', true);
    expect(screen.getByTestId('verdict-blocked').textContent).toBe('2 section(s) not yet reviewed');
  });

  it('submits a bare approve', () => {
    const onSubmit = renderBar();
    fireEvent.click(screen.getByTestId('verdict-approve'));
    expect(onSubmit).toHaveBeenCalledWith('approve', {});
  });

  it('shows a receipt instead of verbs once the verdict is posted', () => {
    renderBar({ posted: true });
    expect(screen.getByTestId('verdict-receipt').textContent).toContain('revision 3');
    expect(screen.queryByTestId('verdict-approve')).toBeNull();
  });
});

describe('approve with conditions', () => {
  it('opens prefilled from the objection notes and submits tracked items', () => {
    const onSubmit = renderBar();
    fireEvent.click(screen.getByTestId('verdict-conditions'));
    expect(screen.getByTestId('condition-editor')).toBeDefined();
    fireEvent.click(screen.getByTestId('condition-confirm'));
    expect(onSubmit).toHaveBeenCalledWith('approve_with_conditions', {
      conditions: CONDITIONS,
    });
  });

  it('refuses to confirm with nothing written — that is just an approval', () => {
    renderBar({ prefilledConditions: [] });
    fireEvent.click(screen.getByTestId('verdict-conditions'));
    expect(screen.getByTestId('condition-confirm')).toHaveProperty('disabled', true);
  });
});

describe('revise', () => {
  it('lists the section-anchored comments before sending them (req §23)', () => {
    const onSubmit = renderBar({ gates: OBJECTED });
    fireEvent.click(screen.getByTestId('verdict-revise'));
    expect(screen.getByText('name the retry budget')).toBeDefined();
    expect(screen.getByTestId('revise-confirm').textContent).toContain('design#approach');
    fireEvent.click(screen.getByTestId('revise-confirm-submit'));
    expect(onSubmit).toHaveBeenCalledWith('revise', { comments: COMMENTS });
  });
});
