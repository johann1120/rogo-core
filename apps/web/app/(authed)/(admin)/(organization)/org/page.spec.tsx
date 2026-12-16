// @vitest-environment jsdom
// The /org page (frozen org feature), moved from the web e2e `organization/org/tree.spec.ts`: the
// server page reads the clients, then each one's customers, products, projects and repositories,
// and draws the tree under the "Organisation" heading; each client's header says what its delete
// would cascade to, from the api's delete preview. The page and its client sections are async
// server components, so it is rendered to HTML as the server would (`react-dom/static`, which
// awaits them), and read from the document.

import { screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { prerenderToNodeStream } from 'react-dom/static';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiProviders, body, stubApi } from '../../../../../test/test-kit/stub-api';

const { api } = vi.hoisted(() => ({ api: { current: null as ReturnType<typeof stubApi> | null } }));

vi.mock('@/shared/lib/serverFetch', () => ({
  serverFetch: (path: string, init?: RequestInit) => {
    if (api.current === null) throw new Error('no stub api');
    return api.current.serverFetch(path, init);
  },
}));

// A repository's Git settings button refreshes the page after a save.
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const T = '2026-01-01T00:00:00.000Z';
const CLIENT = '00000000-0000-4000-8000-0000000000c1';
const OTHER_CLIENT = '00000000-0000-4000-8000-0000000000c2';
const CUSTOMER = '00000000-0000-4000-8000-0000000000d1';
const PRODUCT = '00000000-0000-4000-8000-0000000000e1';
const PROJECT = '00000000-0000-4000-8000-0000000000f1';
const REPO = '00000000-0000-4000-8000-0000000000a1';

const list = (data: unknown[]) => body({ data, nextCursor: null });

// The seed's tree (`apps/api/prisma/seed.ts`: Test Client → Test Customer → Test Product → Test
// Project), with one repository, and a second client with nothing under it.
function seededTree(): ReturnType<typeof stubApi> {
  return stubApi()
    .on(
      'GET /api/clients',
      list([
        { id: CLIENT, name: 'Test Client', createdAt: T, updatedAt: T },
        { id: OTHER_CLIENT, name: 'Manual Client', createdAt: T, updatedAt: T },
      ]),
    )
    .on('GET /api/clients/:id/customers', ({ params: { id } }) =>
      list(id === CLIENT ? [{ id: CUSTOMER, clientId: CLIENT, name: 'Test Customer' }] : []),
    )
    .on('GET /api/customers/:id/products', list([{ id: PRODUCT, name: 'Test Product' }]))
    .on('GET /api/products/:id/projects', list([{ id: PROJECT, name: 'Test Project' }]))
    .on(
      'GET /api/projects/:id/repositories',
      list([{ id: REPO, name: 'sample-repo', defaultBranch: 'develop' }]),
    )
    .on('GET /api/clients/:id/delete-preview', ({ params: { id } }) =>
      id === CLIENT
        ? { customers: 1, products: 1, projects: 1, repositories: 1, activityAgents: 0 }
        : {},
    );
}

async function renderPage(): Promise<void> {
  const { default: OrgPage } = await import('./page');
  // As an element, not a call: the React Compiler gives the page a hook, so only a render may run it.
  // Inside the browser api the authed layout provides: a repository's Git settings reads it.
  const { prelude } = await prerenderToNodeStream(
    createElement(ApiProviders, null, createElement(OrgPage)),
  );
  let html = '';
  for await (const chunk of prelude) html += String(chunk);
  document.body.innerHTML = html;
}

beforeEach(() => {
  api.current = seededTree();
});

afterEach(() => {
  api.current = null;
  document.body.innerHTML = '';
});

describe('/org', () => {
  it('renders the full seeded org tree', async () => {
    await renderPage();
    expect(screen.getByRole('heading', { name: 'Organisation' })).toBeTruthy();
    for (const name of ['Test Client', 'Test Customer', 'Test Product', 'Test Project']) {
      expect(screen.getAllByText(name, { exact: false }).length).toBeGreaterThan(0);
    }
    const repo = screen.getByText(/sample-repo/);
    expect(repo.textContent).toContain('(merges into develop)');
    expect(within(repo).getByRole('button', { name: 'Git settings' })).toBeTruthy();
    expect(api.current?.unanswered).toEqual([]);
  });

  it('shows the cascade-delete preview in the client header', async () => {
    await renderPage();
    const sections = [...document.querySelectorAll('section')];
    const testClient = sections.find((s) => s.textContent.includes('Test Client'));
    if (testClient === undefined) throw new Error('no Test Client section');
    expect(
      within(testClient).getByText(/delete would cascade:.*1 customers.*1 products.*1 projects/)
        .textContent,
    ).toBe('delete would cascade: 1 customers, 1 products, 1 projects, 1 repositories');
    const other = sections.find((s) => s.textContent.includes('Manual Client'));
    expect(other?.textContent).toContain('delete would cascade: no descendants');
  });
});
