import { redirect } from 'next/navigation';
import { expect, it, vi } from 'vitest';
import ChangeRequestsRedirect from './page';

vi.mock('next/navigation', () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));
it('redirects the CR list to Delivery', () => {
  expect(() => {
    ChangeRequestsRedirect();
  }).toThrow('redirect:/delivery');
  expect(redirect).toHaveBeenCalledWith('/delivery');
});
