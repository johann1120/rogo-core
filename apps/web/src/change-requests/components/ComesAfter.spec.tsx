// @vitest-environment jsdom
// What a change request or a work item comes after (stage 4, 7a): read from the work item's
// order, never worked out here; each chip its number, its work item when that is another, and
// its note's first words; a click edits the link while the later one is a draft, Add adds one,
// and a started one's chips only show. The flight card's list: each earlier one with its whole
// note, and — for a change request in its work item's first wave — what its work item comes
// after, "through" it, with "no change request yet" when the wire says so.

import type { ChangeRequestSummary, WorkItemOrderView, WorkItemRef } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ComesAfterChips,
  ComesAfterList,
  changeRequestsComeAfter,
  firstWords,
  flightComesAfter,
  workItemComesAfter,
} from './ComesAfter';

afterEach(cleanup);

const uid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T = '2026-09-29T10:00:00.000Z';

const E3: WorkItemRef = {
  id: uid(3),
  kind: 'epic',
  number: 3,
  displayNumber: 'E-3',
  title: 'Partial refunds',
  status: 'in_progress',
};
const B7: WorkItemRef = {
  id: uid(7),
  kind: 'bug',
  number: 7,
  displayNumber: 'B-7',
  title: 'Refund rounding',
  status: 'in_progress',
};
const B11: WorkItemRef = {
  id: uid(11),
  kind: 'bug',
  number: 11,
  displayNumber: 'B-11',
  title: 'Ledger drift',
  status: 'todo',
};

function summary(n: number, over: Partial<ChangeRequestSummary> = {}): ChangeRequestSummary {
  return {
    id: uid(100 + n),
    number: n,
    displayNumber: `CR-${String(n)}`,
    repositoryId: uid(50),
    repositoryName: 'ledgerly-api',
    title: `Change ${String(n)}`,
    status: 'implementation',
    state: 'moving',
    waitingForYou: false,
    prUrl: null,
    completedAt: null,
    projection: { generation: 0, seq: 1, updatedAt: T },
    unreadable: null,
    updatedAt: T,
    ...over,
  };
}

const CR5 = summary(5, { status: 'completed', state: 'done' });
const CR8 = summary(8, { status: 'draft', state: 'queued' });
const CR9 = summary(9);

// E-3's order: CR-8 comes after CR-5 of E-3 (the plan's) and CR-9 of B-7 (a person's, with a
// note); E-3 itself comes after B-11.
function order(over: Partial<WorkItemOrderView> = {}): WorkItemOrderView {
  return {
    changeRequests: [
      {
        changeRequestId: CR5.id,
        comesAfter: [],
        comesBefore: [],
        readiness: { kind: 'ready', since: T },
      },
      {
        changeRequestId: CR8.id,
        comesAfter: [
          {
            changeRequest: CR5,
            workItem: E3,
            note: null,
            source: 'plan',
            createdBy: null,
            updatedAt: T,
          },
          {
            changeRequest: CR9,
            workItem: B7,
            note: 'Read what CR-9 changed in the refund rounding and adapt the amounts',
            source: 'manual',
            createdBy: 'jana@ledgerly',
            updatedAt: T,
          },
        ],
        comesBefore: [],
        readiness: {
          kind: 'waits',
          on: [
            { kind: 'change_request', id: CR9.id, displayNumber: 'CR-9', status: 'implementation' },
          ],
        },
      },
    ],
    comesAfter: [{ workItem: B11, note: 'Settle the ledger first', createdBy: null, updatedAt: T }],
    comesBefore: [],
    ...over,
  };
}

describe('the model', () => {
  it('reads what each change request comes after, and marks one of another work item', () => {
    const items = changeRequestsComeAfter(order(), E3.id).get(CR8.id) ?? [];
    expect(items.map((item) => [item.displayNumber, item.elsewhere, item.source])).toEqual([
      ['CR-5', false, 'plan'],
      ['CR-9', true, 'manual'],
    ]);
    expect(changeRequestsComeAfter(order(), E3.id).get(CR5.id)).toEqual([]);
  });

  it('reads what the work item comes after', () => {
    expect(workItemComesAfter(order()).map((item) => [item.displayNumber, item.note])).toEqual([
      ['B-11', 'Settle the ledger first'],
    ]);
  });

  it("adds its work item's order for a change request with nothing before it in its own work item", () => {
    const first = flightComesAfter(order(), CR5.id, E3.id);
    expect(first.own).toEqual([]);
    expect(first.through.map((item) => item.displayNumber)).toEqual(['B-11']);
    // CR-8 comes after CR-5 of its own work item: it is not in the first wave.
    expect(flightComesAfter(order(), CR8.id, E3.id).through).toEqual([]);
  });

  it("says a note's first words, or that there is none", () => {
    expect(firstWords('Read what CR-9 changed in the refund rounding and adapt')).toBe(
      'Read what CR-9 changed in the…',
    );
    expect(firstWords('Settle it', 7)).toBe('Settle it');
    expect(firstWords(null)).toBe('no note');
    expect(firstWords('  ')).toBe('no note');
  });
});

describe('ComesAfterChips', () => {
  it("shows each chip with its number, another work item's number and the note's first words", () => {
    const items = changeRequestsComeAfter(order(), E3.id).get(CR8.id) ?? [];
    render(
      <ComesAfterChips
        items={items}
        subject="CR-8"
        editable
        label="Comes after"
        onEdit={vi.fn()}
        onAdd={vi.fn()}
      />,
    );
    const chip = screen.getByRole('button', { name: /CR-9/ });
    expect(chip.textContent).toContain('B-7');
    expect(chip.textContent).toContain('Read what CR-9 changed in the…');
    expect(chip.getAttribute('title')).toBe(
      'CR-9 of B-7 Change 9: Read what CR-9 changed in the refund rounding and adapt the amounts',
    );
    const plan = screen.getByRole('button', { name: /CR-5/ });
    expect(plan.textContent).toContain('no note');
    expect(plan.textContent).not.toContain('E-3');
    expect(plan.getAttribute('title')).toContain('(from the plan)');
  });

  it("only shows a started one's links: its order is history", () => {
    const items = changeRequestsComeAfter(order(), E3.id).get(CR8.id) ?? [];
    render(
      <ComesAfterChips
        items={items}
        subject="CR-8"
        editable={false}
        onEdit={vi.fn()}
        onAdd={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('CR-9').closest('[title]')?.getAttribute('title')).toContain(
      'CR-8 has started: what it comes after is history now.',
    );
  });

  it('says nothing is before it, beside its label', () => {
    render(
      <ComesAfterChips items={[]} subject="CR-10" editable label="Comes after" onAdd={vi.fn()} />,
    );
    expect(screen.getByText('nothing')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add what CR-10 comes after' })).toBeTruthy();
  });
});

describe('ComesAfterList', () => {
  it('lists each earlier change request with its state, its work item and its whole note', () => {
    const { own, through } = flightComesAfter(order(), CR8.id, E3.id);
    render(<ComesAfterList own={own} through={through} workItemNumber="E-3" waitsOn={[]} />);
    const [first, second] = screen.getAllByRole('listitem');
    if (first === undefined || second === undefined) throw new Error('two items');
    expect(first.textContent).toContain('CR-5');
    expect(first.textContent).toContain('Completed');
    expect(within(first).getByText('No note.')).toBeTruthy();
    expect(second.textContent).toContain('Implementation, B-7');
    expect(
      within(second).getByText(
        'Read what CR-9 changed in the refund rounding and adapt the amounts',
      ),
    ).toBeTruthy();
  });

  it('lists what its work item comes after, through it, and one with no change request yet', () => {
    const { own, through } = flightComesAfter(order(), CR5.id, E3.id);
    render(
      <ComesAfterList
        own={own}
        through={through}
        workItemNumber="E-3"
        waitsOn={[{ kind: 'work_item', id: B11.id, displayNumber: 'B-11', status: 'todo' }]}
      />,
    );
    const item = screen.getByRole('listitem');
    expect(item.textContent).toContain('B-11');
    expect(item.textContent).toContain('no change request yet');
    expect(item.textContent).toContain('Settle the ledger first');
    expect(item.textContent).toContain('through E-3, which comes after B-11');
  });

  it('shows nothing when it comes after nothing', () => {
    const { container } = render(
      <ComesAfterList own={[]} through={[]} workItemNumber="E-3" waitsOn={[]} />,
    );
    expect(container.textContent).toBe('');
  });
});
