// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AdminTabs } from './AdminTabs';

const { pathname } = vi.hoisted(() => ({ pathname: { current: '/agents' } }));
vi.mock('next/navigation', () => ({ usePathname: () => pathname.current }));

afterEach(cleanup);

describe('AdminTabs', () => {
  it('links every Admin page, in order, at its top-level URL', () => {
    render(<AdminTabs />);
    const links = screen.getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual([
      'Org',
      'Activities',
      'Agents',
      'Providers',
      'Model uses',
      'Subscriptions',
      'Systems',
      'Settings',
    ]);
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/org',
      '/activities',
      '/agents',
      '/providers',
      '/model-uses',
      '/subscriptions',
      '/systems',
      '/settings',
    ]);
  });

  it('marks the current page, nested routes included', () => {
    pathname.current = '/agents/abc';
    render(<AdminTabs />);
    expect(screen.getByRole('link', { name: 'Agents' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Org' }).getAttribute('aria-current')).toBeNull();
  });
});
