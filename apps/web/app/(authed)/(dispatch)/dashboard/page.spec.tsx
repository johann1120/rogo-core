import { redirect } from 'next/navigation';
import { expect, it, vi } from 'vitest';
import DashboardRedirect from './page';

vi.mock('next/navigation', () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));
it('redirects the old Dashboard URL to Delivery', () => {
  expect(() => {
    DashboardRedirect();
  }).toThrow('redirect:/delivery');
  expect(redirect).toHaveBeenCalledWith('/delivery');
});
