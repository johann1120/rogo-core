// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProviders, fakeSocket, stubApi, stubTenant } from '../../../../test/test-kit/stub-api';
import { DeliveryNavBadge } from './DeliveryNavBadge';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock(
  '@/shared/lib/socketClient',
  async () => (await import('../../../../test/test-kit/stub-api')).socketClientMock,
);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
describe('Delivery navigation attention count', () => {
  it('counts change requests, yours and stuck, and refreshes after a room event', async () => {
    const api = stubApi()
      .on('GET /api/in-flight/count', { yours: 2, intakes: 5, stuck: 3, readyToClose: 4 })
      .install();
    render(
      <ApiProviders tenant={stubTenant()}>
        <DeliveryNavBadge />
      </ApiProviders>,
    );
    expect(await screen.findByTitle('5 wait for you')).toBeTruthy();
    api.on('GET /api/in-flight/count', { yours: 0, intakes: 0, stuck: 1, readyToClose: 1 });
    fakeSocket.push('in-flight.changed', {});
    expect(await screen.findByTitle('1 waits for you')).toBeTruthy();
  });
  it('on Work counts intakes that wait for you and work items ready to close', async () => {
    stubApi()
      .on('GET /api/in-flight/count', { yours: 2, intakes: 1, stuck: 3, readyToClose: 1 })
      .install();
    render(
      <ApiProviders tenant={stubTenant()}>
        <DeliveryNavBadge tab="work" />
      </ApiProviders>,
    );
    expect(await screen.findByTitle('2 wait for you')).toBeTruthy();
  });
  it('hides when none wait', async () => {
    const api = stubApi()
      .on('GET /api/in-flight/count', { yours: 0, intakes: 0, stuck: 0, readyToClose: 0 })
      .install();
    const rendered = render(
      <ApiProviders tenant={stubTenant()}>
        <DeliveryNavBadge />
      </ApiProviders>,
    );
    await waitFor(() => {
      expect(api.callsTo('GET /api/in-flight/count')).toHaveLength(1);
    });
    expect(rendered.container.textContent).toBe('');
  });
});
