// @vitest-environment jsdom
// The Dispatcher's mark: ink, beside a state; named for a screen reader; hover and keyboard focus
// both show the bubble with the finding's name and its why, and leaving or Esc hides it; a tap
// shows it without opening the row it sits in. The marks of one change request, picked out of a
// report: out of date with the judgement in brief (none when judged unaffected, none for a base
// that cannot be read), overlaps with every other piece and how strongly; and all of them at once.
// Held (_plans/functional-areas/functional-area-hierarchy.md, Phase 5): a draft Next holds, or the
// later-started of two that came to overlap, marked first with what it waits for and the facts a
// surface offers Allow together from; an invalid code map said as such.

import type { OutOfDate } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  DRAFT_52,
  dispatchReport,
  heldNextItem,
  heldReport,
  REFS,
} from '@/dispatch/features/in-flight/__fixtures__/dispatchReport';
import { CR } from '@/dispatch/features/in-flight/__fixtures__/inFlightView';

import type { DispatchLookups } from './dispatchWords';
import {
  FindingMark,
  FindingMarks,
  findingMarksByChangeRequest,
  findingMarksOf,
  heldOf,
} from './FindingMark';

afterEach(cleanup);

const NAMES = new Map<string, string>(
  Object.entries({
    orchestration: 'Orchestration',
    workflow: 'Workflow',
    'change-requests': 'Change requests',
    projections: 'Projections',
  }),
);
const LOOKUPS: DispatchLookups = {
  functionalAreaName: (_repositoryId, id) => NAMES.get(id) ?? id,
  repositoryName: () => 'rogo-mvp',
  waitsOn: (id) => (id === CR[42] ? ['CR-41'] : []),
};

function tip(): HTMLElement | null {
  return document.querySelector('[data-slot="finding-mark-tip"]');
}

describe('FindingMark', () => {
  it('is an ink mark named for the finding', () => {
    render(<FindingMark kind="out_of_date" why="CR-9 landed in Payments (3 files)." />);
    const mark = screen.getByRole('button', {
      name: 'Out of date: CR-9 landed in Payments (3 files).',
    });
    expect(mark.dataset['kind']).toBe('out_of_date');
    expect(mark.className).toContain('text-foreground');
    expect(mark.className).not.toContain('accent');
    expect(tip()).toBeNull();
  });

  it('names the finding on hover, and hides it on leaving', async () => {
    const user = userEvent.setup();
    render(<FindingMark kind="overlap" why="With CR-13 in Payments: both changed." />);
    await user.hover(screen.getByRole('button', { name: /^Overlaps:/ }));
    expect(tip()?.textContent).toBe('Overlaps With CR-13 in Payments: both changed.');
    await user.unhover(screen.getByRole('button', { name: /^Overlaps:/ }));
    expect(tip()).toBeNull();
  });

  it('names the finding on keyboard focus, and Esc hides it without reaching the page', async () => {
    const user = userEvent.setup();
    // The page's keys (`useShortcuts`) listen on the document: Esc there closes the open card.
    const escapes = vi.fn();
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') escapes();
    };
    document.addEventListener('keydown', onKey);
    render(<FindingMark kind="out_of_date" why="Its Epic’s plan moved to v2." />);
    await user.tab();
    expect(tip()?.textContent).toContain('Its Epic’s plan moved to v2.');
    await user.keyboard('{Escape}');
    expect(tip()).toBeNull();
    expect(escapes).not.toHaveBeenCalled();
    await user.tab();
    expect(tip()).toBeNull();
    document.removeEventListener('keydown', onKey);
  });

  it('shows on a tap, and the click goes no further than the mark', () => {
    const onClick = vi.fn();
    document.addEventListener('click', onClick);
    render(<FindingMark kind="out_of_date" why="x" />);
    fireEvent.click(screen.getByRole('button', { name: 'Out of date: x' }));
    expect(onClick).not.toHaveBeenCalled();
    expect(tip()).not.toBeNull();
    document.removeEventListener('click', onClick);
  });

  it('shows nothing for no marks, and each mark side by side', () => {
    const { container, rerender } = render(<FindingMarks marks={[]} />);
    expect(container.innerHTML).toBe('');
    rerender(
      <FindingMarks
        marks={[
          { kind: 'out_of_date', why: 'a' },
          { kind: 'overlap', why: 'b' },
        ]}
      />,
    );
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      'Out of date: a',
      'Overlaps: b',
    ]);
  });
});

function byId(a: string, b: string): number {
  return a.localeCompare(b);
}

describe('findingMarksOf', () => {
  const report = dispatchReport();

  it('marks an out-of-date change request with its judgement in brief, and its overlaps', () => {
    expect(findingMarksOf(report, CR[41], LOOKUPS)).toEqual([
      {
        kind: 'out_of_date',
        why: 'Since its base: CR-40 landed in Orchestration (3 files), and 2 commits outside Rogo in Workflow. Judged: affects.',
      },
      { kind: 'overlap', why: 'With CR-43 in Workflow: one changed.' },
    ]);
  });

  it('says why one is not judged yet', () => {
    expect(findingMarksOf(report, CR[42], LOOKUPS)).toEqual([
      {
        kind: 'out_of_date',
        why: 'Since it was written: 1 commit outside Rogo in Projections. Not judged yet: it waits on CR-41; it is judged when its turn comes.',
      },
    ]);
  });

  it('does not mark one judged unaffected, nor one whose base cannot be read', () => {
    expect(findingMarksOf(report, CR[44], LOOKUPS)).toEqual([]);
    const unknown: OutOfDate = {
      kind: 'basis_unknown',
      key: 'basis_unknown:x',
      changeRequest: REFS[48],
      basis: { kind: 'base', sha: 'a', at: null },
      why: 'no_checkout',
      proposes: null,
    };
    const marks = findingMarksOf(
      dispatchReport({ outOfDate: [unknown], overlaps: [] }),
      CR[48],
      LOOKUPS,
    );
    expect(marks).toEqual([]);
  });

  it('marks nothing without a report, and falls back to ids without lookups', () => {
    expect(findingMarksOf(null, CR[41])).toEqual([]);
    expect(findingMarksOf(report, CR[43])).toEqual([
      { kind: 'overlap', why: 'With CR-41 in workflow: one changed.' },
    ]);
  });

  it('picks every change request’s marks at once', () => {
    const all = findingMarksByChangeRequest(report, LOOKUPS);
    expect([...all.keys()].toSorted(byId)).toEqual(
      [CR[41], CR[42], CR[43], CR[48], DRAFT_52].toSorted(byId),
    );
    expect(all.get(CR[48])).toEqual([
      { kind: 'overlap', why: 'With CR-52 in Change requests: declared or targeted only.' },
    ]);
    expect(findingMarksByChangeRequest(null).size).toBe(0);
  });

  // A report without Next (an older api, a stub that passed the pane's shape check) never throws:
  // it holds nothing, and the other marks stand.
  it('reads a report without Next as no held marks', () => {
    const bare = { ...report } as Partial<typeof report>;
    delete bare.next;
    expect(heldOf(bare as typeof report, DRAFT_52, LOOKUPS)).toBeNull();
    const all = findingMarksByChangeRequest(bare as typeof report, LOOKUPS);
    expect([...all.values()].flat().some((mark) => mark.kind === 'held')).toBe(false);
    expect(all.get(CR[48])).toEqual([
      { kind: 'overlap', why: 'With CR-52 in Change requests: declared or targeted only.' },
    ]);
  });
});

describe('held', () => {
  const report = heldReport();

  it('says what a held draft waits for, and what Allow together grants', () => {
    expect(heldOf(report, DRAFT_52, LOOKUPS)).toEqual({
      reason: 'overlap',
      waitsFor: [
        { changeRequestId: CR[48], displayNumber: 'CR-48', functionalAreas: ['Change requests'] },
      ],
      // Switched off, Next offers its Start: a person may start it, warned.
      startable: true,
      allow: [
        {
          earlierChangeRequestId: CR[48],
          laterChangeRequestId: DRAFT_52,
          declared: ['change-requests'],
        },
      ],
    });
    const [first] = findingMarksOf(report, DRAFT_52, LOOKUPS);
    expect(first?.kind).toBe('held');
    expect(first?.why).toBe('waits for CR-48 (Change requests), started work it overlaps.');
  });

  it('holds the later-started of two that came to overlap, beside its overlap mark', () => {
    const marks = findingMarksOf(report, CR[43], LOOKUPS);
    expect(marks.map((mark) => mark.kind)).toEqual(['held', 'overlap']);
    expect(marks[0]?.held).toEqual({
      reason: 'overlap',
      waitsFor: [
        { changeRequestId: CR[41], displayNumber: 'CR-41', functionalAreas: ['Workflow'] },
      ],
      startable: false,
      allow: [
        { earlierChangeRequestId: CR[41], laterChangeRequestId: CR[43], declared: ['workflow'] },
      ],
    });
    // The earlier one waits for nothing.
    expect(heldOf(report, CR[41], LOOKUPS)).toBeNull();
  });

  it('says an invalid code map, and nothing is held without a reason to', () => {
    const invalid = heldReport({
      next: [heldNextItem({ held: 'code_map_invalid', waitsFor: [] })],
      overlaps: [],
    });
    expect(findingMarksOf(invalid, DRAFT_52, LOOKUPS)[0]).toEqual({
      kind: 'held',
      why: 'its repository’s code map is invalid, so whether it overlaps started work cannot be told.',
      held: { reason: 'code_map_invalid', waitsFor: [], startable: true, allow: [] },
    });
    // Held only by the switch: no held mark.
    expect(heldOf(dispatchReport(), DRAFT_52, LOOKUPS)).toBeNull();
    expect(heldOf(null, DRAFT_52)).toBeNull();
  });

  it('is an ink mark named Held, among every change request’s marks', () => {
    const all = findingMarksByChangeRequest(report, LOOKUPS);
    const marks = all.get(DRAFT_52) ?? [];
    render(<FindingMarks marks={marks} />);
    const mark = screen.getByRole('button', { name: /^Held:/ });
    expect(mark.dataset['kind']).toBe('held');
    expect(mark.getAttribute('aria-label')).toBe(
      'Held: waits for CR-48 (Change requests), started work it overlaps.',
    );
  });
});
