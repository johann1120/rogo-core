// @vitest-environment jsdom
// The banner is the whole point of Phase 3: a `down` system has to SAY so, on
// every page, and name where each failure is fixed. An operator who has to go
// looking is back to the failure this plan exists to end.

import type { SystemStatusReport } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import { SystemStatusBannerView } from './SystemStatusBannerView';

afterEach(cleanup);

function report(overrides: Partial<SystemStatusReport> = {}): SystemStatusReport {
  return {
    status: 'operational',
    version: 'test',
    uptimeSeconds: 1,
    checks: [],
    ...overrides,
  };
}

describe('SystemStatusBannerView', () => {
  it('says nothing when every check passes', () => {
    const { container } = render(
      <SystemStatusBannerView
        report={report({
          checks: [
            {
              id: 'probe.db',
              title: 'Database reachable',
              blocking: false,
              passed: true,
              latencyMs: 1,
            },
          ],
        })}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('names each failure and links to its fix when the system is down', () => {
    render(
      <SystemStatusBannerView
        report={report({
          status: 'down',
          checks: [
            {
              id: 'assignments.global',
              title: 'Every activity has a global assignment',
              blocking: true,
              passed: false,
              detail: '2 activities have no global assignment: developer, cr_closer',
              fix: { label: 'Activities (global)', href: '/activities?scope=global' },
              latencyMs: 3,
            },
            {
              id: 'probe.db',
              title: 'Database reachable',
              blocking: false,
              passed: true,
              latencyMs: 1,
            },
          ],
        })}
      />,
    );

    expect(screen.getByText('This system cannot start new work.')).toBeTruthy();
    expect(screen.getByText('Every activity has a global assignment')).toBeTruthy();
    expect(screen.getByText(/developer, cr_closer/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Activities (global)' }).getAttribute('href')).toBe(
      '/activities?scope=global',
    );
    // The passing check is not noise on the banner.
    expect(screen.queryByText('Database reachable')).toBeNull();
  });

  // A Redis blip must not read as a stopped pipeline.
  it('words a degraded system as still working', () => {
    render(
      <SystemStatusBannerView
        report={report({
          status: 'degraded',
          checks: [
            {
              id: 'probe.redis',
              title: 'Redis reachable',
              blocking: false,
              passed: false,
              detail: 'connection refused',
              latencyMs: 1000,
            },
          ],
        })}
      />,
    );

    expect(screen.getByText('This system is degraded — work still flows.')).toBeTruthy();
    expect(screen.queryByText('This system cannot start new work.')).toBeNull();
  });

  it('renders a failure that carries no fix link', () => {
    render(
      <SystemStatusBannerView
        report={report({
          status: 'degraded',
          checks: [
            {
              id: 'probe.redis',
              title: 'Redis reachable',
              blocking: false,
              passed: false,
              latencyMs: 1,
            },
          ],
        })}
      />,
    );
    expect(screen.getByText('Redis reachable')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('keeps non-blocking repo diagnostics in a compact disclosure that opens on request', async () => {
    const user = userEvent.setup();
    render(
      <SystemStatusBannerView
        report={report({
          status: 'degraded',
          checks: [
            {
              id: 'repos.env',
              title: 'Repository checks environments are ready',
              blocking: false,
              passed: false,
              detail: 'sample-repo: empty keys: HEALTH_TOKEN',
              latencyMs: 1,
            },
          ],
        })}
      />,
    );
    const summary = screen.getByText('This system is degraded — work still flows.');
    const disclosure = summary.closest('details');
    expect(disclosure?.open).toBe(false);
    await user.click(summary);
    expect(disclosure?.open).toBe(true);
    expect(screen.getByText('— sample-repo: empty keys: HEALTH_TOKEN')).toBeTruthy();
  });
});
