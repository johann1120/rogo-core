// @vitest-environment jsdom
// The offer on a failed or cancelled CR (run-retrospective-service 7.4, operator 2026-10-04):
// the offered types it has not run, once; a click runs one from the offer, not now hides it.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { page, retro } from './__fixtures__/page';
import { RetrospectiveOffer } from './RetrospectiveOffer';

const props = { crId: 'cr-1', apiUrl: 'https://api', accessToken: 't' };

describe('RetrospectiveOffer', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    globalThis.localStorage.clear();
  });

  it('offers the types on a failed CR, and runs the one picked from the offer', async () => {
    const fetchMock = vi.fn((_url: string, init?: RequestInit) =>
      Promise.resolve(
        Response.json({
          data: init?.method === 'POST' ? retro() : page({ crStatus: 'failed', offer: ['cost@1'] }),
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(<RetrospectiveOffer {...props} status="failed" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cost' }));
    await screen.findByRole('status');
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(post?.[0]).toBe('https://api/api/change-requests/cr-1/run-retrospectives');
    expect(post?.[1]?.body).toBe(JSON.stringify({ typeId: 'cost@1', offered: true }));
  });

  it('is not shown on a completed or running CR, nor when nothing is offered', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(Response.json({ data: page({ offer: [] }) })));
    vi.stubGlobal('fetch', fetchMock);
    const { rerender } = render(<RetrospectiveOffer {...props} status="completed" />);
    expect(fetchMock).not.toHaveBeenCalled();
    rerender(<RetrospectiveOffer {...props} status="cancelled" />);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId('retro-offer')).toBeNull();
  });

  it('hides on not now, and stays hidden for this CR', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(Response.json({ data: page({ crStatus: 'failed', offer: ['cost@1'] }) })),
      ),
    );
    const { unmount } = render(<RetrospectiveOffer {...props} status="failed" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    expect(screen.queryByTestId('retro-offer')).toBeNull();
    unmount();
    render(<RetrospectiveOffer {...props} status="failed" />);
    expect(screen.queryByTestId('retro-offer')).toBeNull();
  });
});
