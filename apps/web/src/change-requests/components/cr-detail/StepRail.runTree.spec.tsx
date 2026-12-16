// @vitest-environment jsdom
// The rail reads each workflow step's records in the current run (_plans/activity-data-model.md
// 5.3): the final review is one step whose rows are its seats — the developer's fix, the check,
// the reviewer — each with the rounds it held a seat in (its card's Round tabs, activity-view-rework
// 3.3); an earlier run's final review is no row's.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CrSnapshot } from '../../lib/snapshotTypes';
import { designGateRuns } from './__fixtures__/designGateRuns';
import { restartedAtDesign, twoRunSnapshot, withoutRunTree } from './__fixtures__/finalReviewRuns';
import { StepRail } from './StepRail';

const noop = vi.fn();

// A row's text after its state mark.
function titleOf(row: HTMLElement): string {
  return row.textContent.slice(1);
}

// The final review's rows, its fold opened: every row after the gate's own (the last gate; phase
// 1's code review folds too).
function finalReviewRows(snap: CrSnapshot): HTMLElement[] {
  render(<StepRail snapshot={snap} selectedNodeId={null} onSelect={noop} />);
  const items = screen.getAllByTestId('step-rail-item');
  const gate = items.findLast((el) => el.getAttribute('aria-expanded') !== null);
  if (gate === undefined) throw new Error('no gate row');
  fireEvent.click(gate);
  const after = screen.getAllByTestId('step-rail-item');
  return after.slice(after.indexOf(gate) + 1);
}

function rowTitled(rows: readonly HTMLElement[], title: string): HTMLElement | undefined {
  return rows.find((el) => titleOf(el).startsWith(title));
}

describe('StepRail — the final review in the current run', () => {
  afterEach(() => {
    cleanup();
  });

  it('shows the final review as one step: its seats as rows, each with the rounds it sat in', () => {
    const rows = finalReviewRows(twoRunSnapshot());
    const titles = rows.map((el) => titleOf(el));
    expect(titles.filter((t) => t.startsWith('Developer'))).toHaveLength(1);
    // The check and the review sat in all three rounds; the developer's fix opened rounds 2 and 3.
    for (const [title, badge] of [
      ['Developer', '×2'],
      ['Local Verification', '×3'],
      ['Final Reviewer', '×3'],
    ] as const) {
      const row = rowTitled(rows, title);
      if (row === undefined) throw new Error(`no ${title} row`);
      expect(within(row).getByTestId('step-rail-cycle').textContent).toBe(badge);
    }
  });

  it('an earlier run’s final review gives the current run no rows of its', () => {
    const rows = finalReviewRows(restartedAtDesign());
    expect(rowTitled(rows, 'Developer')).toBeUndefined();
    expect(rows.flatMap((el) => within(el).queryAllByTestId('step-rail-cycle'))).toHaveLength(0);
  });

  it('a snapshot with no run tree reads the scope by type, as before: one round, no ×N', () => {
    const rows = finalReviewRows(withoutRunTree(restartedAtDesign()));
    const developer = rowTitled(rows, 'Developer');
    if (developer === undefined) throw new Error('no Developer row');
    // Its record says gate cycle 7, but the fallback groups it into one round: the count, not the
    // cycle, is the badge.
    expect(within(developer).queryByTestId('step-rail-cycle')).toBeNull();
  });
});

// Every row, each gate's fold opened.
function allRows(snap: CrSnapshot): HTMLElement[] {
  render(<StepRail snapshot={snap} selectedNodeId={null} onSelect={noop} />);
  for (const folded of screen
    .getAllByTestId('step-rail-item')
    .filter((el) => el.getAttribute('aria-expanded') === 'false')) {
    fireEvent.click(folded);
  }
  return screen.getAllByTestId('step-rail-item');
}

function cycleBadge(row: HTMLElement): string | null {
  return within(row).queryByTestId('step-rail-cycle')?.textContent ?? null;
}

describe('StepRail — a gate’s producer seat', () => {
  afterEach(() => {
    cleanup();
  });

  it('every gate shows the revise its producer made in it; the producer’s own row keeps its first', () => {
    const rows = allRows(designGateRuns());
    const architect = rows.filter((el) => titleOf(el).startsWith('Solution Architect'));
    const developer = rows.filter((el) => titleOf(el).startsWith('Developer'));
    // The step's own row, then the design review's producer seat — it sat in round 2 only, so
    // neither reads ×N.
    expect(architect).toHaveLength(2);
    expect(architect.map((el) => cycleBadge(el))).toEqual([null, null]);
    // Phase 1's developer step, then its code review's producer seat (round 2 only).
    expect(developer).toHaveLength(2);
    expect(developer.map((el) => cycleBadge(el))).toEqual([null, null]);
    // The gates and their reviewers sat in both rounds.
    for (const title of ['Design Review', 'Local Verification', 'Code Review L2']) {
      const reviewer = rows.find((el) => titleOf(el).startsWith(title));
      expect(reviewer === undefined ? null : cycleBadge(reviewer)).toBe('×2');
    }
  });

  it('with no run tree the rows are today’s: no producer seat under either gate', () => {
    const rows = allRows(withoutRunTree(designGateRuns()));
    expect(rows.filter((el) => titleOf(el).startsWith('Solution Architect'))).toHaveLength(1);
    expect(rows.filter((el) => titleOf(el).startsWith('Developer'))).toHaveLength(1);
  });
});
