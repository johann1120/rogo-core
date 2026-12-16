// The header's notification bell in a real browser (test/e2e/platform/notifications/bell.spec.ts,
// its browser-only half): opened in the shell's header — which scrolls sideways, so it clips what
// overflows it — the panel is on top of the page and not clipped: what the browser hits at the
// notification's title is the panel. What the bell reads, lists and marks is
// `NotificationBell.spec.tsx`.

import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { Shell } from '@/shared/components/layout/Shell';
import { fakeSocket, STUB_API_URL, stubApi } from '../../../test/test-kit/stub-api';

import { NotificationBell } from './NotificationBell';

vi.mock(
  '@/shared/lib/socketClient',
  async () => (await import('../../../test/test-kit/stub-api')).socketClientMock,
);

const TITLE = 'E2E bell notification';
const NOTIFICATION = {
  id: '00000000-0000-4000-8000-0000000fbe11',
  changeRequestId: '00000000-0000-4000-8000-000000000001',
  severity: 'warning',
  title: TITLE,
  message: 'a human task is waiting',
  createdAt: '2026-11-08T10:00:00.000Z',
};

afterEach(() => {
  vi.unstubAllGlobals();
  fakeSocket.reset();
});

describe('notification bell', () => {
  it('opens on top of the page, not clipped by the header', async () => {
    await page.viewport(1440, 900);
    stubApi()
      .install()
      .on('GET /api/notifications/unread-count', { count: 1 })
      .on('GET /api/notifications', [NOTIFICATION]);
    render(
      <Shell
        start={<span>Dashboard</span>}
        end={
          <>
            <NotificationBell apiUrl={STUB_API_URL} accessToken="t" />
            <span className="text-muted-foreground">operator@shyfox.ai</span>
          </>
        }
      >
        <p>A page under the header.</p>
      </Shell>,
    );
    expect((await screen.findByTestId('notification-count')).textContent).toBe('1');
    await userEvent.click(screen.getByTestId('notification-bell'));
    const title = await screen.findByText(TITLE);
    const box = title.getBoundingClientRect();
    expect(box.width).toBeGreaterThan(0);
    // Below the header's box: where a header that clipped it would show nothing.
    const header = document.querySelector('header');
    expect(box.top).toBeGreaterThan(header?.getBoundingClientRect().bottom ?? Infinity);
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    expect(hit?.closest('[data-testid="notification-panel"]')).not.toBeNull();
  });
});
