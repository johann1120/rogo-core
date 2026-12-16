// @vitest-environment jsdom
// The rail: the stations passed in ink, the one it is at with its state's
// mark, the rest faint; Build with a tick per phase and the mark on its
// phase; a review's cycle past the first; a queued row dashed to Queued with
// its note; a stuck row stopping at its mark; an intake with only its own
// cell; a finished one checked at Done.

import type { InFlightState, StationId } from '@rogo/api-schemas';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { StationRail, type StationRailProps } from './StationRail';

afterEach(cleanup);

function rail(props: StationRailProps) {
  const { container } = render(<StationRail {...props} />);
  const root = container.querySelector('[data-slot="station-rail"]');
  if (root === null) throw new Error('no rail');
  const cell = (station: StationId) => {
    const found = root.querySelector(`[data-station="${station}"]`);
    if (found === null) throw new Error(station);
    return found as HTMLElement;
  };
  const kinds = () =>
    [...root.querySelectorAll<HTMLElement>('[data-station]')].map((c) => c.dataset['cell']);
  const lines = (station: StationId) =>
    [...cell(station).querySelectorAll<HTMLElement>('[data-line]')].map((l) => l.dataset['line']);
  return { root, cell, kinds, lines };
}

describe('StationRail', () => {
  it.each<[InFlightState]>([
    ['moving'],
    ['yours'],
    ['stuck'],
    ['queued'],
    ['held'],
    ['paused'],
  ])('draws the %s mark at the station it is at', (state) => {
    const { cell } = rail({ station: 'design', state });
    const mark = cell('design').querySelector<HTMLElement>('[data-slot="state-mark"]');
    expect(mark?.dataset['state']).toBe(state);
  });

  it('inks the stations passed and leaves the rest faint', () => {
    const { kinds, lines } = rail({ station: 'plan', state: 'moving' });
    expect(kinds()).toEqual([
      'done',
      'done',
      'done',
      'done',
      'cur',
      'ahead',
      'ahead',
      'ahead',
      'ahead',
    ]);
    expect(lines('design')).toEqual(['done', 'done']);
    expect(lines('plan')).toEqual(['done', 'ahead']);
    expect(lines('build')).toEqual(['ahead', 'ahead']);
    expect(lines('done')).toEqual(['ahead', 'none']);
  });

  it('puts one tick per phase in Build, the mark on its phase', () => {
    const { cell } = rail({ station: 'build', state: 'moving', phase: { number: 2, of: 3 } });
    const ticks = [...cell('build').querySelectorAll<HTMLElement>('[data-tick]')];
    expect(ticks.map((t) => t.dataset['tick'])).toEqual(['done', 'ahead']);
    const mark = cell('build').querySelector('[data-slot="state-mark"]')?.parentElement;
    expect(mark?.style.left).toBe('50%');
    const first = rail({ station: 'build', state: 'moving', phase: { number: 1, of: 4 } });
    const at = first.cell('build').querySelector('[data-slot="state-mark"]')?.parentElement;
    expect(at?.style.left).toBe('12.5%');
  });

  it('shows a review’s cycle past the first, and not the first', () => {
    const second = rail({ station: 'plan_review', state: 'moving', cycle: { number: 2, of: 3 } });
    expect(second.root.querySelector('[data-cycle]')?.textContent).toBe('2/3');
    const first = rail({ station: 'plan_review', state: 'moving', cycle: { number: 1, of: 3 } });
    expect(first.root.querySelector('[data-cycle]')).toBeNull();
  });

  it('dashes a queued row to Queued and says what it starts after', () => {
    const { lines, kinds, root } = rail({
      station: 'queued',
      state: 'queued',
      note: 'starts when CR-41 finishes',
    });
    expect(lines('intake')).toEqual(['none', 'wait']);
    expect(lines('queued')).toEqual(['wait', 'none']);
    // The note takes the cells after it.
    expect(
      kinds()
        .slice(2)
        .every((kind) => kind === 'none'),
    ).toBe(true);
    expect(root.querySelector('[data-slot="station-rail-note"]')?.textContent).toBe(
      'starts when CR-41 finishes',
    );
  });

  it('stops a stuck row at its mark', () => {
    const { lines } = rail({
      station: 'design_review',
      state: 'stuck',
      cycle: { number: 3, of: 3 },
    });
    expect(lines('design_review')).toEqual(['done', 'none']);
  });

  it('gives an intake only its own cell, and a note of what it is doing', () => {
    const { kinds, lines, root } = rail({
      station: 'intake',
      state: 'yours',
      intake: true,
      note: '3 questions before it can propose',
    });
    expect(kinds()).toEqual([
      'cur',
      'none',
      'none',
      'none',
      'none',
      'none',
      'none',
      'none',
      'none',
    ]);
    expect(lines('intake')).toEqual(['none', 'none']);
    expect(root.textContent).toContain('3 questions before it can propose');
  });

  it('checks a finished one at Done', () => {
    const { kinds, cell } = rail({ station: 'done', state: 'done' });
    expect(kinds().at(-1)).toBe('cur');
    expect(
      kinds()
        .slice(0, -1)
        .every((kind) => kind === 'done'),
    ).toBe(true);
    expect(cell('done').querySelector('svg')).not.toBeNull();
  });

  it('is hidden from assistive tech: the row says where it is in words', () => {
    const { root } = rail({ station: 'build', state: 'moving' });
    expect(root.getAttribute('aria-hidden')).toBe('true');
  });
});
