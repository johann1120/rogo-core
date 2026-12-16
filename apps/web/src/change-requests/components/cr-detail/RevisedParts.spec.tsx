// @vitest-environment jsdom
// What a revise changed (obligation-list-review-and-scoped-revision 3.4): on the doer's card, a
// "Revised" section — each `fixes` row (part, the failed entries it fixes, reason) and the part
// outside the failed list with its reason and what it re-owes; under the gate cycles tab's doer
// stage, the same lines. A run that is no revise, or a record from before, shows none.

import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CrSnapshot } from '../../lib/snapshotTypes';
import { OBLIGATION } from './__fixtures__/gateCycle';
import {
  designOne,
  designTwo,
  GATE_ID,
  IN_BOUND_PART,
  IN_BOUND_REASON,
  NAMING,
  OUTSIDE_PART,
  OUTSIDE_REASON,
  RECORDS,
  reviseSnapshot,
  unstamped,
} from './__fixtures__/reviseStamps';
import { GateCycleView } from './GateCycleView';
import { deriveGateCycle, gatesWithCycles } from './gateCycleModel';
import { RevisedSection } from './RevisedParts';

afterEach(cleanup);

function part(name: string): HTMLElement {
  const el = screen.getAllByTestId('revised-part').find((p) => p.dataset['part'] === name);
  if (el === undefined) throw new Error(`no part ${name}`);
  return el;
}

describe('RevisedSection — on the doer’s card', () => {
  it('lists each changed part, what it fixes and why, and the part outside the failed list', () => {
    render(<RevisedSection record={designTwo} />);
    const section = screen.getByTestId('revised-section');
    expect(within(section).getByTestId('revised-count').textContent).toBe(
      '2 parts changed · 1 outside the failed list',
    );
    expect(within(section).getByTestId('revised-base').textContent).toBe('on top of rec-design-1');

    const inside = part(IN_BOUND_PART);
    expect(inside.dataset['outOfBounds']).toBe('false');
    expect(within(inside).getByTestId('revised-part-fixes').textContent).toBe(
      `fixes ${OBLIGATION}`,
    );
    expect(within(inside).getByTestId('revised-part-reason').textContent).toBe(IN_BOUND_REASON);
    expect(within(inside).queryByTestId('revised-part-outside')).toBeNull();

    const outside = part(OUTSIDE_PART);
    expect(outside.dataset['outOfBounds']).toBe('true');
    expect(within(outside).getByTestId('revised-part-outside').textContent).toBe(
      'outside the failed list',
    );
    expect(within(outside).getByTestId('revised-part-reason').textContent).toBe(OUTSIDE_REASON);
    expect(within(outside).getByTestId('revised-part-reowes').textContent).toBe(
      `owed again: ${NAMING}`,
    );
  });

  it('shows nothing for a first run, a record from before, or no record', () => {
    const { container } = render(
      <>
        <RevisedSection record={designOne} />
        <RevisedSection record={unstamped(designTwo)} />
        <RevisedSection record={null} />
      </>,
    );
    expect(container.textContent).toBe('');
  });
});

function renderCycle(snap: CrSnapshot, cycle: number) {
  render(
    <GateCycleView
      snapshot={snap}
      gates={gatesWithCycles(snap)}
      pick={{ gateKey: GATE_ID, cycle }}
      onPick={vi.fn()}
      onSelect={vi.fn()}
      onSelectMember={vi.fn()}
    />,
  );
}

describe('the gate cycles tab’s doer stage', () => {
  it('carries the revise’s changed parts on the model, none on cycle 1', () => {
    const snap = reviseSnapshot();
    const gate = gatesWithCycles(snap)[0];
    if (gate === undefined) throw new Error('no gate');
    expect(deriveGateCycle(snap, gate, 1)?.doer.revised).toBeNull();
    expect(deriveGateCycle(snap, gate, 2)?.doer.revised).toEqual({
      base: 'rec-design-1',
      parts: [
        {
          part: IN_BOUND_PART,
          entries: [`reviewer:solution_architect:${OBLIGATION}`],
          reason: IN_BOUND_REASON,
          outOfBounds: null,
        },
        {
          part: OUTSIDE_PART,
          entries: [`reviewer:solution_architect:${OBLIGATION}`],
          reason: OUTSIDE_REASON,
          outOfBounds: { reowes: [NAMING] },
        },
      ],
    });
  });

  it('lists what the revise changed under cycle 2’s doer run', () => {
    renderCycle(reviseSnapshot(), 2);
    const doer = screen.getByTestId('gate-stage-doer');
    const line = within(doer).getByTestId('gate-doer-revised');
    expect(line.textContent).toContain('revised — 2 parts changed');
    expect(line.textContent).toContain('on top of rec-design-1');
    expect(
      within(line)
        .getAllByTestId('revised-part')
        .map((p) => p.dataset['part']),
    ).toEqual([IN_BOUND_PART, OUTSIDE_PART]);
    expect(within(part(OUTSIDE_PART)).getByTestId('revised-part-reowes').textContent).toBe(
      `owed again: ${NAMING}`,
    );
  });

  it('shows no revised line on cycle 1, nor on records from before', () => {
    renderCycle(reviseSnapshot(), 1);
    expect(screen.queryByTestId('gate-doer-revised')).toBeNull();
    cleanup();
    renderCycle(reviseSnapshot(RECORDS.map((r) => unstamped(r))), 2);
    expect(screen.getByTestId('gate-stage-doer')).toBeTruthy();
    expect(screen.queryByTestId('gate-doer-revised')).toBeNull();
  });
});
