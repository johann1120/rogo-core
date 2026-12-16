// Pages in flow (test/e2e/layout/page-height.spec.ts, "grows only for its flow content", moved):
// /capabilities and /org are not fitted, so the document is as tall as their
// content and no taller — either nothing overflows, or nothing is below main's last child but
// main's own padding. Each server page is awaited with its reads answered from fixtures, then
// rendered in the shell.

import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import { documentOverflow, flowPageGap, TestShell } from '../../test/browser/layout';
import { answerCapabilities, answerOrg } from '../../test/browser/routes';
import { serverRender } from '../../test/browser/server';
import {
  ApiProviders,
  type StubApi,
  stubApi,
  stubClients,
  stubTenant,
} from '../../test/test-kit/stub-api';
import OrgPage from './(admin)/(organization)/org/page';
import CapabilitiesRoute from './(dispatch)/capabilities/page';

const server = vi.hoisted(() => ({ api: null as StubApi | null }));
vi.mock('@/shared/lib/serverFetch', () => ({
  serverFetch: (path: string, init?: RequestInit) => {
    if (server.api === null) throw new Error('no api stubbed');
    return server.api.serverFetch(path, init);
  },
}));
vi.mock('@/organization/components/tenant/getTenant', async () => {
  const kit = await import('../../test/test-kit/stub-api');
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

interface Route {
  readonly route: string;
  readonly answer: (api: StubApi) => StubApi;
  readonly page: () => Promise<ReactNode>;
}

const ROUTES: Route[] = [
  { route: '/capabilities', answer: answerCapabilities, page: () => CapabilitiesRoute() },
  { route: '/org', answer: answerOrg, page: () => OrgPage() },
];

afterEach(() => {
  server.api = null;
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('shared shell page height — pages in flow', () => {
  it.each(ROUTES)('$route grows only for its flow content', async ({ answer, page: load }) => {
    await page.viewport(1440, 900);
    server.api = answer(stubApi().on('GET /*', null)).install();
    const element = await serverRender(load());
    const tenant = stubTenant();
    render(
      <ApiProviders tenant={tenant} clients={stubClients(tenant)}>
        <TestShell>{element}</TestShell>
      </ApiProviders>,
    );
    const overflow = await documentOverflow();
    expect(overflow <= 1 || (await flowPageGap()) <= 1).toBe(true);
    expect(server.api.unanswered.filter((call) => call.pathname !== '/')).toEqual([]);
  });
});
