// @vitest-environment jsdom
import type { RunBaselinesWire } from '@rogo/api-schemas';
import { cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CrProvider } from '@/change-requests/components/CrContext';

import { fetchRunBaselines, RunBaselinesProvider, stepBaselineOf, useRunBaselines } from './api';

const WIRE: RunBaselinesWire = {
  from: '2026-10-02T00:00:00.000Z',
  to: '2026-11-01T00:00:00.000Z',
  runs: 3,
  averageRun: {
    costUsd: 4.5,
    chargedUsd: 4,
    estimatedUsd: 0.5,
    estimatedRuns: 3,
    unpricedRecords: 0,
    wallMs: 3_600_000,
    timedRuns: 3,
  },
  steps: [
    {
      scope: 'cr',
      stepKey: 'final-review',
      runs: 2,
      avgCostUsd: 1,
      avgChargedUsd: 1,
      avgEstimatedUsd: 0,
      estimatedRuns: 2,
      unpricedRecords: 0,
      avgWallMs: 60_000,
      timedRuns: 2,
      avgRounds: 1.5,
    },
    {
      scope: 'phase',
      stepKey: 'developer',
      runs: 3,
      avgCostUsd: 2,
      // A subscription step: its usual estimate apart, over the two fully priced runs (CR-17).
      avgChargedUsd: 0,
      avgEstimatedUsd: 2.5,
      estimatedRuns: 2,
      unpricedRecords: 1,
      avgWallMs: null,
      timedRuns: 0,
      avgRounds: 2,
    },
  ],
};

function serve(): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(() =>
    Promise.resolve({ ok: true, json: () => Promise.resolve({ data: WIRE }) }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function Cr({ children }: { readonly children: ReactNode }) {
  return (
    <CrProvider crId="cr-1" apiUrl="https://api.test" accessToken="tok">
      {children}
    </CrProvider>
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('fetchRunBaselines', () => {
  it('reads the route and parses the envelope', async () => {
    const fetchMock = serve();
    const result = await fetchRunBaselines('https://api.test', 'tok');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.test/api/run-baselines');
    expect(result.runs).toBe(3);
    // The split usuals are kept as the server sent them.
    expect(result.steps[1]).toMatchObject({
      avgChargedUsd: 0,
      avgEstimatedUsd: 2.5,
      estimatedRuns: 2,
    });
    expect(result.averageRun).toMatchObject({ chargedUsd: 4, estimatedUsd: 0.5 });
  });

  it('refuses a payload from a server that sends no split usual', async () => {
    const { steps, ...rest } = WIRE;
    const old = {
      ...rest,
      averageRun: null,
      steps: steps.map(({ avgChargedUsd: _c, avgEstimatedUsd: _e, estimatedRuns: _r, ...s }) => s),
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ data: old }) })),
    );
    // No baseline, so no comparison — never the combined usual standing in for charged.
    await expect(fetchRunBaselines('https://api.test', 'tok')).rejects.toThrow();
  });

  it('surfaces a refused read as an error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 403, text: () => Promise.resolve('no') }),
    );
    await expect(fetchRunBaselines('https://api.test', 'tok')).rejects.toThrow(
      /run-baselines failed \(403\)/,
    );
  });
});

describe('stepBaselineOf', () => {
  it('finds a step by its scope and step id, and nothing for another scope', () => {
    expect(stepBaselineOf(WIRE, 'phase', 'developer')?.avgCostUsd).toBe(2);
    expect(stepBaselineOf(WIRE, 'cr', 'developer')).toBeNull();
    expect(stepBaselineOf(null, 'cr', 'final-review')).toBeNull();
  });
});

function Card({ name }: { readonly name: string }) {
  const { baselines } = useRunBaselines();
  return <p>{`${name}: ${String(baselines?.runs ?? 'none')}`}</p>;
}

describe('useRunBaselines', () => {
  it('reads once per page: every card under the provider shares one read', async () => {
    const fetchMock = serve();
    render(
      <Cr>
        <RunBaselinesProvider>
          <Card name="a" />
          <Card name="b" />
        </RunBaselinesProvider>
      </Cr>,
    );
    await waitFor(() => {
      expect(screen.getByText('a: 3')).toBeTruthy();
      expect(screen.getByText('b: 3')).toBeTruthy();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reads its own without a provider, and says when the read failed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 500, text: () => Promise.resolve('boom') }),
    );
    const { result } = renderHook(() => useRunBaselines(), { wrapper: Cr });
    await waitFor(() => {
      expect(result.current.error).toMatch(/run-baselines failed/);
    });
    expect(result.current.baselines).toBeNull();
  });
});
