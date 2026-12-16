// @vitest-environment jsdom
// The overview is the CR page's first view and its default (activity-view-rework 6.3): it takes the
// row in place of the step view, the detail aside hidden; the last view picked is remembered in
// `rogo.cr.view`, the overview included; a link to a step opens on the Steps view; an earlier run's
// step opens in the Steps view with that step in the card. The baselines are read once, by the page.

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CrLiveView } from './CrLiveView';
import { BASELINES, journeySnapshot } from './overview/__fixtures__/journeyRuns';
import { VIEW_STORAGE_KEY } from './ViewSwitch';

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

const store = new Map<string, string>();
const fetchMock = vi.fn((input: unknown) => {
  const url = typeof input === 'string' ? input : String(input);
  if (url.includes('/api/run-baselines')) {
    return Promise.resolve(Response.json({ data: BASELINES }));
  }
  return Promise.resolve(new Response('{}', { status: 404 }));
});

function renderView(initialStep: string | null = null) {
  return render(
    <CrLiveView
      snapshot={journeySnapshot()}
      accessToken="t"
      apiUrl="http://api.test"
      executionData={null}
      initialStep={initialStep}
    />,
  );
}

function detail(): HTMLElement {
  const aside = document.querySelector<HTMLElement>('aside[aria-label="Detail"]');
  if (aside === null) throw new Error('no detail aside');
  return aside;
}

describe('CrLiveView — the overview view', () => {
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    });
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('opens on the overview with nothing stored, the first view, the detail aside hidden', async () => {
    renderView();
    const views = [...document.querySelectorAll('[data-testid^="view-"]')];
    expect(views.map((b) => b.textContent)).toEqual(['Overview', 'Steps', 'Graph', 'Focus']);
    expect(screen.getByTestId('cr-overview')).toBeTruthy();
    expect(screen.getByTestId('view-overview').getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByTestId('step-rail')).toBeNull();
    expect(detail().hidden).toBe(true);
    // The page's one baselines read reaches the overview: each step against its usual.
    await waitFor(() => {
      expect(screen.getByTestId('overview-vs-usual')).toBeTruthy();
    });
    expect(
      fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/run-baselines')),
    ).toHaveLength(1);
  });

  it('remembers the last view picked, the overview included', () => {
    const first = renderView();
    fireEvent.click(screen.getByTestId('view-focus'));
    expect(store.get(VIEW_STORAGE_KEY)).toBe('focus');
    first.unmount();
    const second = renderView();
    expect(screen.queryByTestId('cr-overview')).toBeNull();
    expect(screen.getByTestId('view-focus').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('view-overview'));
    expect(store.get(VIEW_STORAGE_KEY)).toBe('overview');
    second.unmount();
    renderView();
    expect(screen.getByTestId('cr-overview')).toBeTruthy();
  });

  it('a link to a step opens on the Steps view, until another view is picked', () => {
    renderView('solution_architect');
    expect(screen.queryByTestId('cr-overview')).toBeNull();
    expect(screen.getByTestId('view-rail').getAttribute('aria-pressed')).toBe('true');
    expect(detail().hidden).toBe(false);
    fireEvent.click(screen.getByTestId('view-overview'));
    expect(screen.getByTestId('cr-overview')).toBeTruthy();
  });

  it('an earlier run’s step opens in the Steps view, its run named on the card', () => {
    renderView();
    const [run1] = screen.getAllByTestId('overview-earlier-run');
    if (run1 === undefined) throw new Error('no earlier run');
    const review = within(run1)
      .getAllByTestId('overview-open-step')
      .find((b) => b.textContent === 'Local Verification + Final Reviewer');
    if (review === undefined) throw new Error('no final review step');
    fireEvent.click(review);
    expect(screen.queryByTestId('cr-overview')).toBeNull();
    expect(screen.getByTestId('step-rail')).toBeTruthy();
    expect(store.get(VIEW_STORAGE_KEY)).toBe('rail');
    expect(detail().hidden).toBe(false);
    expect(screen.getByTestId('earlier-run-note').textContent).toContain('Run 1');
    // A step picked in the rail is the run shown again.
    fireEvent.click(screen.getByText('Back to the run shown'));
    expect(screen.queryByTestId('earlier-run-note')).toBeNull();
  });
});
