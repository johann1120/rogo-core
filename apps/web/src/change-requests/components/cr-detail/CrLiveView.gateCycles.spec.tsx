// @vitest-environment jsdom
// The bottom panel's `Gate cycles` tab on the CR page (in-session-doer-validation 11.3): absent
// before any gate ran; once one did, a gate card's "Show cycle N" opens the tab at that gate and
// cycle, and a stage in the tab opens its card above.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  changeRequest,
  definition,
  record,
  snapshot,
} from '../../../shared/lib/__fixtures__/snapshot';
import { designGate, gateSnapshot, PRODUCER, SECURITY } from './__fixtures__/gateCycle';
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

// Every read the page makes fails, which it must survive; nothing here needs one.
function stubBrowser(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL) =>
      Promise.resolve(
        Response.json({ error: { code: 'NOT_STUBBED', message: String(input) } }, { status: 500 }),
      ),
    ),
  );
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
    clear: () => {
      store.clear();
    },
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {
        // no layout in jsdom
      }
      unobserve(): void {
        // no layout in jsdom
      }
      disconnect(): void {
        // no layout in jsdom
      }
    },
  );
}

function renderView(snap: Parameters<typeof CrLiveView>[0]['snapshot'], initialStep: string) {
  return render(
    <CrLiveView
      snapshot={snap}
      accessToken="t"
      apiUrl="http://api.test"
      executionData={null}
      initialStep={initialStep}
    />,
  );
}

function bottomTabIds(): string[] {
  const list = screen.getByRole('tablist', { name: 'Bottom panel' });
  return within(list)
    .getAllByRole('tab')
    .map((t) => t.id);
}

describe('CrLiveView — the gate cycles tab', () => {
  beforeEach(() => {
    stubBrowser();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('is absent before any gate ran', () => {
    renderView(
      snapshot({
        changeRequest: changeRequest({ status: 'design' }),
        workflowDefinition: definition([designGate]),
        crActivityRecords: [record({ activityType: PRODUCER, status: 'in_progress' })],
      }),
      PRODUCER,
    );
    expect(bottomTabIds()).not.toContain('bottom-tab-gate-cycles');
    expect(screen.queryByTestId('gate-summary-show-cycle')).toBeNull();
  });

  it('is there once a gate ran, last in the bar', () => {
    renderView(gateSnapshot({ changeRequest: changeRequest({ status: 'design' }) }), PRODUCER);
    expect(bottomTabIds().at(-1)).toBe('bottom-tab-gate-cycles');
  });

  it('"Show cycle N" on a gate card opens the tab at that gate and cycle', () => {
    renderView(gateSnapshot({ changeRequest: changeRequest({ status: 'design' }) }), SECURITY);
    // The card is on the security lens's latest cycle; go to its first.
    const card = screen.getByTestId('step-card');
    // The picker and the gate summary are on the card's Detail tab.
    fireEvent.click(within(card).getByTestId('step-tab-detail'));
    const [first] = within(card).getAllByTestId('cycle-chip');
    if (first === undefined) throw new Error('no cycle chip');
    fireEvent.click(first);
    const show = screen.getByTestId('gate-summary-show-cycle');
    expect(show.textContent).toBe('Show cycle 1');
    expect(screen.queryByTestId('gate-cycle-view')).toBeNull();

    fireEvent.click(show);
    expect(screen.getByTestId('bottom-tab-gate-cycles').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('gate-cycle-title').textContent).toBe(
      'Design gate · attempt 1 · reviews 1/3 · local check failures 0/5',
    );
  });

  it('a stage in the tab opens its card', () => {
    renderView(gateSnapshot({ changeRequest: changeRequest({ status: 'design' }) }), SECURITY);
    fireEvent.click(screen.getByTestId('bottom-tab-gate-cycles'));
    expect(
      within(screen.getByTestId('step-card')).getByRole('heading', { level: 2 }).textContent,
    ).toBe('Design Review — Security');
    fireEvent.click(screen.getByTestId('gate-stage-doer-open'));
    expect(
      within(screen.getByTestId('step-card')).getByRole('heading', { level: 2 }).textContent,
    ).toBe('Solution Architect');
  });
});
