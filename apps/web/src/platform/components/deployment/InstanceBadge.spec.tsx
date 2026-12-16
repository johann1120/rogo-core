// @vitest-environment jsdom
// The instance badge (_plans/deploy-instances.md, 3.3, 4.1-4.2): the browser reads the route with
// the web's own SHA as `webSha`; the name shows before the answer and through a failed one; the
// update marker only for a confirmed update; a re-read on navigation, every minute while visible
// and on coming back; the dialog opens from the button and gives focus back on close.

import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { deploymentInfo, noSnapshot, SHA_OLD } from './__fixtures__/deploymentInfo';
import { DEPLOYMENT_REFRESH_MS, InstanceBadge } from './InstanceBadge';

const nav = vi.hoisted(() => ({ pathname: '/dashboard' }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));

// Each read answers the next scripted body (the last repeats); `null` is a failed read.
const api = { bodies: [] as unknown[], urls: [] as string[] };

beforeEach(() => {
  api.bodies = [];
  api.urls = [];
  nav.pathname = '/dashboard';
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      api.urls.push(url);
      const body = api.bodies.length > 1 ? api.bodies.shift() : api.bodies[0];
      if (body === null) {
        return Promise.resolve({ ok: false, status: 502, json: () => Promise.resolve({}) });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ data: body }),
      } as Response);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function wrapper({ children }: { readonly children: ReactNode }) {
  return (
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      {children}
    </BrowserApiProvider>
  );
}

function badge(): HTMLElement {
  return screen.getByTestId('instance-badge');
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

describe('InstanceBadge', () => {
  it('reads the route with the web SHA and marks a confirmed update in words', async () => {
    api.bodies = [deploymentInfo()];
    render(<InstanceBadge webSha={SHA_OLD} initialName={undefined} />, { wrapper });
    await screen.findByText('prod-1');
    expect(api.urls[0]).toBe(
      `http://api.test/api/deployment?page=1&size=20&tracks=own&webSha=${SHA_OLD}`,
    );
    expect(badge().getAttribute('aria-label')).toBe(
      'Instance prod-1, update available. Open image history',
    );
    expect(badge().getAttribute('title')).toBe(
      'Update available: “Newest change” is ready on main.',
    );
    expect(screen.getByTestId('update-marker')).toBeTruthy();
  });

  it('shows the configured name before the answer, and keeps it through a failed read', async () => {
    api.bodies = [null];
    render(<InstanceBadge webSha={undefined} initialName="prod-1" />, { wrapper });
    expect(screen.getByText('prod-1')).toBeTruthy();
    await settle();
    expect(api.urls[0]).toBe('http://api.test/api/deployment?page=1&size=20&tracks=own');
    await vi.waitFor(() => {
      expect(badge().dataset['marker']).toBe('uncertain');
    });
    expect(screen.getByText('prod-1')).toBeTruthy();
    expect(screen.queryByTestId('update-marker')).toBeNull();
    expect(badge().getAttribute('aria-label')).toContain('update status unavailable');
  });

  it('shows the uncertain marker, not the update marker, without a snapshot', async () => {
    api.bodies = [noSnapshot()];
    render(<InstanceBadge webSha={undefined} initialName={undefined} />, { wrapper });
    await screen.findByText('prod-1');
    expect(screen.getByTestId('uncertain-marker')).toBeTruthy();
    expect(screen.queryByTestId('update-marker')).toBeNull();
  });

  it('re-reads on navigation, every minute while visible, and on coming back', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.bodies = [deploymentInfo({ status: 'current' }), deploymentInfo()];
    const { rerender } = render(<InstanceBadge webSha={undefined} initialName={undefined} />, {
      wrapper,
    });
    await vi.waitFor(() => {
      expect(badge().dataset['marker']).toBe('none');
    });
    expect(api.urls).toHaveLength(1);

    nav.pathname = '/work-items';
    rerender(<InstanceBadge webSha={undefined} initialName={undefined} />);
    await vi.waitFor(() => {
      expect(badge().dataset['marker']).toBe('update');
    });
    expect(api.urls).toHaveLength(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEPLOYMENT_REFRESH_MS);
    });
    expect(api.urls).toHaveLength(3);

    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await settle();
    expect(api.urls).toHaveLength(4);
  });

  it('opens the image history from the keyboard and gives focus back on close', async () => {
    api.bodies = [deploymentInfo()];
    render(<InstanceBadge webSha={undefined} initialName={undefined} />, { wrapper });
    await screen.findByText('prod-1');
    const user = userEvent.setup();
    badge().focus();
    await user.keyboard('{Enter}');
    await screen.findByText('Newest change');
    expect(screen.getByText('Running here')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(document.activeElement).toBe(badge());
    expect(screen.queryByText('Newest change')).toBeNull();
  });
});
