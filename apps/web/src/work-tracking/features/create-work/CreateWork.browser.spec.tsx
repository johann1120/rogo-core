import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { ApiProviders, fakeSocket, stubApi, stubTenant } from '../../../../test/test-kit/stub-api';
import { CUSTOMER, PRODUCT, PROJECT, productArea, productTree } from './__fixtures__/product';
import { CreateWork } from './CreateWork';

const nav = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => nav,
  usePathname: () => '/change-requests/new',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock(
  '@/shared/lib/socketClient',
  async () => (await import('../../../../test/test-kit/stub-api')).socketClientMock,
);

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  nav.replace.mockReset();
});

async function start() {
  const tenant = stubTenant({ customerId: CUSTOMER, productId: PRODUCT });
  fakeSocket.connected = true;
  const api = stubApi()
    .on('GET /api/work-items/choices', {
      products: [
        {
          id: PRODUCT,
          name: 'Rogo',
          projects: [{ id: PROJECT, name: 'Pipeline', repositories: [] }],
        },
      ],
      initiatives: [],
    })
    .on('GET /api/attachments', [])
    .on('GET /api/work-item-proposals', [])
    .on('GET /api/work-items/aids/*', { suggestions: [] })
    .on('GET /api/product/products/:id/work-area-options', { areas: [] })
    .on('POST /api/product/products/:id/work-item-attachments', [])
    .on('POST /api/product/products/:id/work-items', { displayNumber: 'RQ-19' })
    .install();
  render(
    <ApiProviders tenant={tenant}>
      <CreateWork tenant={tenant} tree={productTree({ areas: [productArea()] })} me="ada" />
    </ApiProviders>,
  );
  await screen.findByRole('region', { name: 'New Request' });
  return api;
}
async function submitDraft() {
  await userEvent.fill(screen.getByRole('textbox', { name: 'Title' }), 'A new request');
  await userEvent.fill(screen.getByLabelText("What's needed"), 'Show a progress summary');
  await userEvent.click(screen.getByRole('button', { name: /^Create request/ }));
  await screen.findByRole('dialog', { name: 'Review product areas' });
}
async function confirm() {
  const button = screen.getByRole('button', { name: 'Create work item' });
  await waitFor(() => {
    expect(button).not.toHaveProperty('disabled', true);
  });
  await userEvent.click(button);
}
it('returns to Delivery on close', async () => {
  await start();
  const [close] = screen.getAllByRole('button', { name: 'Close' });
  if (close === undefined) throw new Error('No close button');
  await userEvent.click(close);
  await waitFor(() => {
    expect(nav.replace).toHaveBeenCalledExactlyOnceWith('/delivery');
  });
});
it('opens only the saved work item after confirmation', async () => {
  const api = await start();
  await submitDraft();
  await confirm();
  await waitFor(() => {
    expect(nav.replace).toHaveBeenCalledExactlyOnceWith('/work-items?item=RQ-19');
  });
  expect(api.callsTo('POST /api/product/products/:id/work-items')).toHaveLength(1);
});
it('starts a fresh draft and clears prior choices even with identical text', async () => {
  await start();
  await userEvent.click(screen.getByText('Create another'));
  await submitDraft();
  await userEvent.click(screen.getByText('Payments'));
  await confirm();
  await screen.findByText('Created RQ-19');
  expect(screen.getByRole('textbox', { name: 'Title' })).toHaveProperty('value', '');
  expect(nav.replace).not.toHaveBeenCalled();
  await submitDraft();
  expect(screen.getByRole('checkbox', { name: 'Payments' })).toHaveProperty('checked', false);
});
