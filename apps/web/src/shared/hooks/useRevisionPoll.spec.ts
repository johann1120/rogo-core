// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useRevisionPoll } from './useRevisionPoll';

function revisionResponse(revision: number): Response {
  return { ok: true, status: 200, json: () => Promise.resolve({ data: { revision } }) } as Response;
}

function errorResponse(status: number): Response {
  return { ok: false, status, json: () => Promise.reject(new Error('no body')) } as Response;
}

function setVisibility(value: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { value, configurable: true });
}

const fetchMock = vi.fn();
const onHigher = vi.fn();
const onUnauthorized = vi.fn();
const highest = { current: 5 };

function poll(over?: Partial<Parameters<typeof useRevisionPoll>[0]>) {
  return renderHook(
    (props: Parameters<typeof useRevisionPoll>[0]) => {
      useRevisionPoll(props);
    },
    {
      initialProps: {
        apiUrl: 'http://api.test',
        accessToken: 't',
        crId: 'cr-1',
        active: true,
        intervalMs: 20_000,
        highest,
        onHigher,
        onUnauthorized,
        ...over,
      },
    },
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  onHigher.mockReset();
  onUnauthorized.mockReset();
  highest.current = 5;
  setVisibility('visible');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('useRevisionPoll', () => {
  it('reads the revision every interval and reports one that is higher', async () => {
    fetchMock.mockResolvedValue(revisionResponse(6));
    poll();
    expect(fetchMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://api.test/api/change-requests/cr-1');
    expect(onHigher).toHaveBeenCalledWith(6);
  });

  it('says nothing for a revision at or below the one held', async () => {
    fetchMock.mockResolvedValueOnce(revisionResponse(5)).mockResolvedValueOnce(revisionResponse(4));
    poll();
    await vi.advanceTimersByTimeAsync(40_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onHigher).not.toHaveBeenCalled();
  });

  it('skips the read while the tab is hidden', async () => {
    fetchMock.mockResolvedValue(revisionResponse(9));
    setVisibility('hidden');
    poll();
    await vi.advanceTimersByTimeAsync(40_000);
    expect(fetchMock).not.toHaveBeenCalled();
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not run at all once the CR cannot move', async () => {
    fetchMock.mockResolvedValue(revisionResponse(9));
    poll({ active: false });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('re-arms at the new cadence when the interval changes', async () => {
    fetchMock.mockResolvedValue(revisionResponse(5));
    const { rerender } = poll();
    rerender({
      apiUrl: 'http://api.test',
      accessToken: 't',
      crId: 'cr-1',
      active: true,
      intervalMs: 5000,
      highest,
      onHigher,
      onUnauthorized,
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('hands a 401 to the caller and swallows everything else', async () => {
    fetchMock.mockResolvedValueOnce(errorResponse(500)).mockResolvedValueOnce(errorResponse(401));
    poll();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(onUnauthorized).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(onHigher).not.toHaveBeenCalled();
  });

  it('stops on unmount, even with a read in flight', async () => {
    let resolveRead!: (r: Response) => void;
    const inFlight = new Promise<Response>((resolve) => {
      resolveRead = resolve;
    });
    fetchMock.mockReturnValue(inFlight);
    const { unmount } = poll();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    unmount();
    resolveRead(revisionResponse(99));
    await vi.advanceTimersByTimeAsync(0);
    expect(onHigher).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(40_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
