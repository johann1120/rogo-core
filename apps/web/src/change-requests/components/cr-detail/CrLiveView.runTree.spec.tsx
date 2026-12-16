// @vitest-environment jsdom
// The card a rail row opens reads the same workflow step's records as the row
// (_plans/activity-data-model.md 5.3): the architect's own row opens its own design, the design
// review's producer row opens the revise it made in the gate's round — never the other's.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CrSnapshot } from '../../lib/snapshotTypes';
import { designGateRuns } from './__fixtures__/designGateRuns';
import { withoutRunTree } from './__fixtures__/finalReviewRuns';
import { CrLiveView } from './CrLiveView';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

vi.mock('../../../shared/lib/socketClient', () => {
  const socket = {
    connected: false,
    connect: vi.fn(),
    emit: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    onAny: vi.fn(),
    offAny: vi.fn(),
  };
  return { getSocket: () => socket };
});

vi.mock('../../../platform/lib/clientTelemetry', () => ({ reportClientEvent: vi.fn() }));

function renderView(snap: CrSnapshot) {
  render(
    <CrLiveView snapshot={snap} accessToken="t" apiUrl="http://api.test" executionData={null} />,
  );
}

// A row's text after its state mark.
function titleOf(row: HTMLElement): string {
  return row.textContent.slice(1);
}

// The rows titled so, every gate's fold opened.
function rowsTitled(title: string): HTMLElement[] {
  for (const folded of screen
    .getAllByTestId('step-rail-item')
    .filter((el) => el.getAttribute('aria-expanded') === 'false')) {
    fireEvent.click(folded);
  }
  return screen.getAllByTestId('step-rail-item').filter((el) => titleOf(el).startsWith(title));
}

// The card's Detail tab, where the run's attempt is named.
function cardText(): string {
  if (screen.queryByTestId('step-detail') === null) {
    fireEvent.click(screen.getByTestId('step-tab-detail'));
  }
  return screen.getByTestId('step-detail').textContent;
}

describe('CrLiveView — the card reads its row’s workflow step', () => {
  beforeEach(() => {
    // The Steps view: the page opens on the overview when nothing is stored.
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'rogo.cr.view' ? 'rail' : null),
      setItem: vi.fn(),
    });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('the architect’s own row opens its own design, not the gate’s revise', () => {
    renderView(designGateRuns());
    const [own] = rowsTitled('Solution Architect');
    if (own === undefined) throw new Error('no architect row');
    fireEvent.click(own);
    // The revise is a fourth attempt; the step's own design its first.
    expect(cardText()).not.toContain('attempt 4');
  });

  it('the design review’s producer row opens the revise it made in the gate', () => {
    renderView(designGateRuns());
    const seat = rowsTitled('Solution Architect')[1];
    if (seat === undefined) throw new Error('no producer seat row');
    fireEvent.click(seat);
    expect(cardText()).toContain('attempt 4');
  });

  it('phase 1’s developer row and its code review’s fixer row open their own runs', () => {
    renderView(designGateRuns());
    const [own, seat] = rowsTitled('Developer');
    if (own === undefined || seat === undefined) throw new Error('no developer rows');
    fireEvent.click(own);
    expect(cardText()).not.toContain('attempt 4');
    fireEvent.click(seat);
    expect(cardText()).toContain('attempt 4');
  });

  it('with no run tree the architect’s row opens the latest of its type, as before', () => {
    renderView(withoutRunTree(designGateRuns()));
    const [own] = rowsTitled('Solution Architect');
    if (own === undefined) throw new Error('no architect row');
    fireEvent.click(own);
    expect(cardText()).toContain('attempt 4');
  });
});
