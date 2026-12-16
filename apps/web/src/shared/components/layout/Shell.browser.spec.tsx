// The authed shell in a real browser (test/e2e/layout/page-height.spec.ts and long-content.spec.ts,
// moved): content wider than the window scrolls inside its own pane, main and the header stay as
// wide as the window and the document never scrolls sideways; and a page longer than the window
// scrolls the document, so its last row is reached with the shell's header scrolled away. The
// server pages are awaited with their reads answered from fixtures, then rendered in the shell.

import { render, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import CapabilitiesRoute from '../../../../app/(authed)/(dispatch)/capabilities/page';
import {
  documentOverflow,
  header,
  inViewport,
  main,
  TestShell,
  waitForSteadyHeight,
} from '../../../../test/browser/layout';
import { answerCapabilities } from '../../../../test/browser/routes';
import { serverRender } from '../../../../test/browser/server';
import {
  ApiProviders,
  type StubApi,
  stubApi,
  stubTenant,
} from '../../../../test/test-kit/stub-api';

const server = vi.hoisted(() => ({ api: null as StubApi | null }));
vi.mock('@/shared/lib/serverFetch', () => ({
  serverFetch: (path: string, init?: RequestInit) => {
    if (server.api === null) throw new Error('no api stubbed');
    return server.api.serverFetch(path, init);
  },
}));
vi.mock('@/organization/components/tenant/getTenant', async () => {
  const kit = await import('../../../../test/test-kit/stub-api');
  const tenant = kit.stubTenant();
  return {
    getTenant: () => Promise.resolve(tenant),
    getTenantState: () =>
      Promise.resolve({ tenant, clients: kit.stubClients(tenant), error: null }),
  };
});
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  unstable_rethrow: vi.fn(),
}));

async function renderPage(answer: (api: StubApi) => StubApi, load: () => Promise<unknown>) {
  server.api = answer(stubApi().on('GET /*', null)).install();
  const element = await serverRender(load() as Promise<ReactNode>);
  render(
    <ApiProviders tenant={stubTenant()}>
      <TestShell>{element}</TestShell>
    </ApiProviders>,
  );
}

afterEach(() => {
  server.api = null;
  vi.unstubAllGlobals();
  localStorage.clear();
  window.scrollTo(0, 0);
});

describe('shared shell page height', () => {
  it('wide flow content scrolls inside main without widening the shell', async () => {
    await page.viewport(1440, 900);
    await renderPage(answerCapabilities, () => CapabilitiesRoute());
    await waitFor(() => {
      expect(main().lastElementChild).not.toBeNull();
    });
    const pane = document.createElement('div');
    pane.style.overflowX = 'auto';
    const content = document.createElement('div');
    content.style.width = '2000px';
    content.textContent = 'Wide content';
    pane.append(content);
    main().append(pane);
    await waitForSteadyHeight();
    expect(document.documentElement.scrollWidth - window.innerWidth).toBeLessThanOrEqual(1);
    expect(main().getBoundingClientRect().width).toBe(1440);
    expect(header().getBoundingClientRect().width).toBe(1440);
    expect(pane.scrollWidth - pane.clientWidth).toBeGreaterThan(0);
    pane.remove();
  });
});

describe('long flow content', () => {
  it('reaches the last row with the shell header scrolled away', async () => {
    await page.viewport(1440, 900);
    await renderPage(answerCapabilities, () => CapabilitiesRoute());
    const rows = Array.from({ length: 100 }, (_, n) => {
      const row = document.createElement('p');
      row.textContent = `long-content ${String(n)}`;
      return row;
    });
    const content = document.createElement('section');
    content.append(...rows);
    main().append(content);
    const last = rows.at(-1);
    if (last === undefined) throw new Error('No last row');
    expect(await documentOverflow()).toBeGreaterThan(1);
    last.scrollIntoView({ block: 'nearest' });
    await waitForSteadyHeight();
    expect(inViewport(last)).toBe(true);
    expect(inViewport(header())).toBe(false);
  });
});
