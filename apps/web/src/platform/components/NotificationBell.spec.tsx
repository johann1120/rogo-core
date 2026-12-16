// @vitest-environment jsdom
// The header's notification bell (frozen notifications feature), moved from the web e2e
// `platform/notifications/bell.spec.ts` (_plans/e2e-to-integration-tests.md, 5.2): the badge shows
// the unread count read on mount, the bell lists the unread notifications, and "mark read" posts the
// read and reads the count again — the notification gone, the badge cleared. A pushed
// `notification.created` counts and lists at once.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fakeSocket, STUB_API_URL, type StubApi, stubApi } from '../../../test/test-kit/stub-api';
import { NotificationBell } from './NotificationBell';

vi.mock(
  '../../shared/lib/socketClient',
  async () => (await import('../../../test/test-kit/stub-api')).socketClientMock,
);

const ID = '00000000-0000-4000-8000-0000000fbe11';
const CR = '00000000-0000-4000-8000-000000000001';
const NOTIFICATION = {
  id: ID,
  changeRequestId: CR,
  severity: 'warning',
  title: 'E2E bell notification',
  message: 'a human task is waiting',
  createdAt: '2026-11-08T10:00:00.000Z',
};

let api: StubApi;
let unread: (typeof NOTIFICATION)[];

beforeEach(() => {
  unread = [NOTIFICATION];
  api = stubApi()
    .install()
    .on('GET /api/notifications/unread-count', () => ({ count: unread.length }))
    .on('GET /api/notifications', () => unread)
    .on('POST /api/notifications/:id/read', ({ params: { id } }) => {
      unread = unread.filter((n) => n.id !== id);
      return { read: true };
    });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fakeSocket.reset();
});

describe('NotificationBell', () => {
  it('shows the unread count, lists it, and mark-read clears it', async () => {
    render(<NotificationBell apiUrl={STUB_API_URL} accessToken="t" />);
    expect((await screen.findByTestId('notification-count')).textContent).toBe('1');

    fireEvent.click(screen.getByTestId('notification-bell'));
    expect(await screen.findByText('E2E bell notification')).toBeTruthy();
    expect(screen.getByTestId('notification-panel').textContent).toContain(
      'a human task is waiting',
    );
    expect(api.last('GET /api/notifications')?.path).toBe(
      '/api/notifications?unreadOnly=true&limit=20',
    );

    fireEvent.click(screen.getByRole('button', { name: 'mark read' }));
    await waitFor(() => {
      expect(screen.queryByText('E2E bell notification')).toBeNull();
    });
    await waitFor(() => {
      expect(screen.queryByTestId('notification-count')).toBeNull();
    });
    expect(api.callsTo('POST /api/notifications/:id/read').map((c) => c.path)).toEqual([
      `/api/notifications/${ID}/read`,
    ]);
    expect(api.unanswered).toEqual([]);
  });

  it('counts and lists a pushed notification at once', async () => {
    unread = [];
    render(<NotificationBell apiUrl={STUB_API_URL} accessToken="t" />);
    await waitFor(() => {
      expect(api.callsTo('GET /api/notifications/unread-count')).toHaveLength(1);
    });
    expect(screen.queryByTestId('notification-count')).toBeNull();
    fakeSocket.push('notification.created', { ...NOTIFICATION, title: 'Pushed' });
    expect(screen.getByTestId('notification-count').textContent).toBe('1');
  });
});
