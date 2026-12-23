// The Matrix's layout in a real browser (_plans/delivery-list-and-cr-monitor.md, 3.7): every
// station label sits over the same cell of every rail, a long title never pushes the rail or the
// time out of their columns, and many rows scroll inside the monitor, not the page.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { documentOverflow, elementOverflow } from '../../../../test/browser/layout';
import { ApiProviders, stubApi, stubTenant } from '../../../../test/test-kit/stub-api';
import { CUSTOMER, cr, inFlightView, uid } from '../in-flight/__fixtures__/inFlightView';
import { MonitorPage } from './MonitorPage';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/windows/delivery-monitor',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock(
  '@/shared/lib/socketClient',
  async () => (await import('../../../../test/test-kit/stub-api')).socketClientMock,
);

const TENANT = stubTenant({ customerId: CUSTOMER });
const STATIONS = ['design', 'plan', 'build', 'final_review'] as const;
const VIEW = inFlightView({
  items: Array.from({ length: 60 }, (_, n) =>
    cr({
      id: uid(5000 + n),
      number: 5000 + n,
      station: STATIONS[n % STATIONS.length] ?? 'design',
      title: `Monitor row ${String(n)} ${'with a very long title that would push the columns '.repeat(n % 3 === 0 ? 4 : 0)}`,
    }),
  ),
});

function show(): void {
  stubApi().on('GET /api/in-flight', VIEW).install();
  render(
    <div style={{ height: '100dvh' }}>
      <ApiProviders tenant={TENANT}>
        <MonitorPage tenant={TENANT} customerName="Acme" initial={VIEW} />
      </ApiProviders>
    </div>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('Matrix layout', () => {
  it.each([1280, 900])('lines each station label up over its rail cell at %ipx', async (width) => {
    await page.viewport(width, 760);
    show();
    const title = document.querySelector('[data-slot="matrix-row"] button span:last-child');
    expect(title?.clientWidth).toBeGreaterThanOrEqual(360);
    expect(title?.scrollWidth).toBeGreaterThan(title?.clientWidth ?? 0);
    const labels = [
      ...document.querySelectorAll<HTMLElement>('[data-slot="matrix-stations"] [data-station]'),
    ].map((label) => label.getBoundingClientRect());
    expect(labels).toHaveLength(9);
    const rails = [...document.querySelectorAll<HTMLElement>('[data-slot="station-rail"]')];
    expect(rails.length).toBe(60);
    for (const rail of rails.slice(0, 8)) {
      const box = rail.getBoundingClientRect();
      expect(Math.abs(box.left - (labels[0]?.left ?? 0))).toBeLessThanOrEqual(1);
      expect(Math.abs(box.right - (labels[8]?.right ?? 0))).toBeLessThanOrEqual(1);
    }
    const times = [
      ...document.querySelectorAll<HTMLElement>('[data-slot="matrix-row"] td:last-child'),
    ].map((cell) => Math.round(cell.getBoundingClientRect().left));
    expect(new Set(times).size).toBe(1);
    expect(await documentOverflow()).toBeLessThanOrEqual(1);
  });
  it('scrolls many rows inside the monitor and keeps the header in place', async () => {
    await page.viewport(1280, 600);
    show();
    const scroll = screen.getByTestId('monitor-scroll');
    expect(await elementOverflow(scroll)).toBeGreaterThan(0);
    const head = document.querySelector<HTMLElement>('[data-slot="matrix-stations"]');
    const before = head?.getBoundingClientRect().top ?? 0;
    scroll.scrollTop = 400;
    expect(scroll.scrollTop).toBe(400);
    expect(Math.abs((head?.getBoundingClientRect().top ?? 0) - before)).toBeLessThanOrEqual(1);
    expect(await documentOverflow()).toBeLessThanOrEqual(1);
  });
});
