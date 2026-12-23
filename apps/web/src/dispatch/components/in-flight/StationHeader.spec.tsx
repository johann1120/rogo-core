// @vitest-environment jsdom
// The station header: a count and a stack of marks per station, twelve at
// most; a click picks a station and a second click lets it go; the mark the
// pointer is on elsewhere is ringed.

import type { InFlightState, StationId } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { StationHeader } from './StationHeader';

afterEach(cleanup);

function marks(n: number, state: InFlightState, prefix: string) {
  return Array.from({ length: n }, (_, i) => ({ id: `${prefix}${String(i)}`, state }));
}

const STATIONS: { station: StationId; marks: { id: string; state: InFlightState }[] }[] = [
  { station: 'intake', marks: [...marks(2, 'yours', 'i'), ...marks(1, 'moving', 'm')] },
  { station: 'build', marks: [...marks(1, 'stuck', 's'), ...marks(14, 'moving', 'b')] },
];

describe('StationHeader', () => {
  it('counts each station, zero included', () => {
    render(<StationHeader stations={STATIONS} selected={null} onSelect={vi.fn()} />);
    expect(screen.getByRole('button', { name: '3 at Intake' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '15 at Build' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '0 at Final checks' })).toBeTruthy();
  });

  it('stacks each station’s marks, twelve at most, in their states', () => {
    render(<StationHeader stations={STATIONS} selected={null} onSelect={vi.fn()} />);
    const build = screen.getByRole('button', { name: '15 at Build' });
    const stack = [...build.querySelectorAll<HTMLElement>('[data-slot="state-mark"]')];
    expect(stack).toHaveLength(12);
    expect(stack[0]?.dataset['state']).toBe('stuck');
    const intake = screen.getByRole('button', { name: '3 at Intake' });
    expect(
      [...intake.querySelectorAll<HTMLElement>('[data-slot="state-mark"]')].map(
        (m) => m.dataset['state'],
      ),
    ).toEqual(['yours', 'yours', 'moving']);
  });

  it('picks a station on a click, and lets it go on a second', async () => {
    const onSelect = vi.fn();
    const { rerender } = render(
      <StationHeader stations={STATIONS} selected={null} onSelect={onSelect} />,
    );
    await userEvent.click(screen.getByRole('button', { name: '15 at Build' }));
    expect(onSelect).toHaveBeenLastCalledWith('build');
    rerender(<StationHeader stations={STATIONS} selected="build" onSelect={onSelect} />);
    const build = screen.getByRole('button', { name: '15 at Build' });
    expect(build.getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(build);
    expect(onSelect).toHaveBeenLastCalledWith(null);
  });

  it('rings the mark the pointer is on elsewhere', () => {
    render(<StationHeader stations={STATIONS} selected={null} onSelect={vi.fn()} hotId="s0" />);
    const build = screen.getByRole('button', { name: '15 at Build' });
    const hot = build.querySelector<HTMLElement>('[data-state="stuck"]');
    expect(hot?.className).toContain('ring-2');
  });
});
