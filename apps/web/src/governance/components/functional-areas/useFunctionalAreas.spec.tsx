// @vitest-environment jsdom

// The functional areas of a set of repositories, for a screen not handed the
// catalog: one request per set of ids (in any order), answered from a small
// cache after that, the request aborted when the ids change, and a failure
// reported rather than thrown.

import type { FunctionalAreasResponse, RepositoryFunctionalAreas } from '@rogo/api-schemas';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fetchFunctionalAreas } from '@/work-tracking/lib/workItemsClient';

import { clearFunctionalAreasCache, useFunctionalAreas } from './useFunctionalAreas';

vi.mock('@/work-tracking/lib/workItemsClient', () => ({ fetchFunctionalAreas: vi.fn() }));

const fetchMock = vi.mocked(fetchFunctionalAreas);
const API = { apiUrl: 'http://api.test', accessToken: 't' };
const A = '0b6f8f6e-1d5c-4f7e-9a39-6f1f7c2a0001';
const B = '0b6f8f6e-1d5c-4f7e-9a39-6f1f7c2a0002';

function repository(repositoryId: string): RepositoryFunctionalAreas {
  return {
    repositoryId,
    repositoryName: repositoryId === A ? 'rogo' : 'audit',
    hasCodeMap: true,
    areas: [],
    warnings: [],
    refreshedAt: '2026-09-27T10:00:00.000Z',
  };
}

function answer(...ids: string[]): FunctionalAreasResponse {
  return { repositories: ids.map((id) => repository(id)), unknownRepositoryIds: [] };
}

beforeEach(() => {
  clearFunctionalAreasCache();
  fetchMock.mockReset();
});
afterEach(cleanup);

describe('useFunctionalAreas', () => {
  it('asks for nothing, and is not loading, with no repositories', () => {
    const { result } = renderHook(() => useFunctionalAreas(API, []));
    expect(result.current).toEqual({ repositories: [], loading: false, error: null });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('loads the areas of the ids, sorted, and serves the same set from its cache', async () => {
    fetchMock.mockResolvedValue(answer(A, B));
    const first = renderHook(() => useFunctionalAreas(API, [B, A, A]));
    expect(first.result.current.loading).toBe(true);
    await waitFor(() => {
      expect(first.result.current.loading).toBe(false);
    });
    expect(first.result.current.repositories.map((r) => r.repositoryName)).toEqual([
      'rogo',
      'audit',
    ]);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[1]).toEqual([A, B]);

    // Another screen over the same repositories, in another order: no request, drawn at once.
    const second = renderHook(() => useFunctionalAreas(API, [A, B]));
    expect(second.result.current.loading).toBe(false);
    expect(second.result.current.repositories).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('aborts the request for ids that changed before it answered', async () => {
    const signals: AbortSignal[] = [];
    fetchMock.mockImplementation((_api, ids, signal) => {
      if (signal !== undefined) signals.push(signal);
      // The first never answers; the second does.
      return ids.includes(A)
        ? new Promise<FunctionalAreasResponse>(() => {
            // pending until aborted
          })
        : Promise.resolve(answer(B));
    });
    const { result, rerender } = renderHook(({ ids }) => useFunctionalAreas(API, ids), {
      initialProps: { ids: [A] },
    });
    rerender({ ids: [B] });
    expect(signals[0]?.aborted).toBe(true);
    await waitFor(() => {
      expect(result.current.repositories.map((r) => r.repositoryId)).toEqual([B]);
    });
  });

  it('reports a failure as an error, with nothing to show', async () => {
    fetchMock.mockRejectedValue(new Error('Request failed (503)'));
    const { result } = renderHook(() => useFunctionalAreas(API, [A]));
    await waitFor(() => {
      expect(result.current.error).toBe('Request failed (503)');
    });
    expect(result.current).toMatchObject({ repositories: [], loading: false });
  });
});
