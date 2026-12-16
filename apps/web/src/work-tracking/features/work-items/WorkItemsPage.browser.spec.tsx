// The Work items page's fitted page in a real browser (test/e2e/layout/page-height.spec.ts, moved):
// with 80 work items the list scrolls inside its region and the document never does, at 1440x900
// and 1024x768, the last row reachable inside the list's box; the page follows a taller header;
// and in a short window it keeps its 28rem floor and the document scrolls to its bottom. The
// readings are pageHeight.ts's (test/browser/layout.ts).

import type { WorkItemListResponse, WorkItemListRow } from '@rogo/api-schemas';
import { render, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import {
  bottomEdge,
  documentOverflow,
  elementHeight,
  elementOverflow,
  fittedPage,
  fittedRegions,
  header,
  inViewport,
  mainPaddingBottom,
  nth,
  rem,
  TestShell,
} from '../../../../test/browser/layout';
import { ApiProviders, stubApi, stubTenant } from '../../../../test/test-kit/stub-api';

import type { WorkItemsPageData } from './pageData';
import { WorkItemsPage } from './WorkItemsPage';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/work-items',
  useSearchParams: () => new URLSearchParams('q=page-height&status=todo'),
}));
vi.mock(
  '@/shared/lib/socketClient',
  async () => (await import('../../../../test/test-kit/stub-api')).socketClientMock,
);

const TENANT = stubTenant();
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
];

// 80 requests, as the e2e seeded them: "page-height 0" (newest) … "page-height 79".
const ROWS: WorkItemListRow[] = Array.from({ length: 80 }, (_, n) => ({
  id: `00000000-0000-4000-8000-${String(600_000 + n).padStart(12, '0')}`,
  kind: 'request',
  number: 990_600 + n,
  displayNumber: `RQ-${String(990_600 + n)}`,
  title: `page-height ${String(n)}`,
  status: 'todo',
  cancelReason: null,
  duplicateOfId: null,
  initiativeId: null,
  projectIds: [],
  functionalAreas: [],
  severity: null,
  changeRequestIds: [],
  comesAfter: [],
  context: false,
  rollup: null,
  createdBy: null,
  createdAt: new Date(Date.UTC(2026, 9, 1, 12, 0, 0) - n * 1000).toISOString(),
  updatedAt: new Date(Date.UTC(2026, 9, 1, 12, 0, 0) - n * 1000).toISOString(),
}));

const LIST: WorkItemListResponse = {
  data: ROWS,
  total: ROWS.length,
  customerTotal: ROWS.length,
  counts: {
    kind: { request: ROWS.length },
    status: { todo: ROWS.length },
    functionalArea: {},
    project: {},
    createdBy: {},
  },
  names: { projects: {}, functionalAreas: {}, systems: {} },
};

function renderPage() {
  stubApi()
    .on('GET /*', null)
    .on('GET /api/work-item-proposals', [])
    .on('GET /api/intakes', [])
    .install();
  const props: WorkItemsPageData = {
    tenant: TENANT,
    me: 'operator@shyfox.ai',
    filters: {
      statuses: ['todo'],
      kinds: [],
      functionalAreas: [],
      projectIds: [],
      createdBy: [],
      q: 'page-height',
    },
    filtersInUrl: true,
    list: LIST,
    allItems: ROWS,
    choices: { products: [], initiatives: [] },
    functionalAreas: { repositories: [], unknownRepositoryIds: [] },
    open: null,
    folded: [],
  };
  render(
    <ApiProviders tenant={TENANT}>
      <TestShell>
        <WorkItemsPage {...props} />
      </TestShell>
    </ApiProviders>,
  );
}

async function region(): Promise<HTMLElement> {
  await waitFor(() => {
    expect(fittedRegions()).toHaveLength(1);
  });
  return nth(fittedRegions(), 0);
}

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  window.scrollTo(0, 0);
});

describe('Work Items page height', () => {
  it.each(VIEWPORTS)('fits and scrolls its list at $width x $height', async ({ width, height }) => {
    await page.viewport(width, height);
    renderPage();
    const pane = within(await region()).getByRole('treegrid', { name: 'Work items' });
    const last = within(pane).getByText('page-height 79', { exact: true });
    expect(await elementOverflow(pane)).toBeGreaterThan(0);
    expect(await documentOverflow()).toBeLessThanOrEqual(1);
    last.scrollIntoView({ block: 'nearest' });
    await waitFor(() => {
      expect(inViewport(last)).toBe(true);
    });
    const bounds = last.getBoundingClientRect();
    const paneBounds = pane.getBoundingClientRect();
    expect(bounds.y).toBeGreaterThanOrEqual(paneBounds.y);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(paneBounds.y + paneBounds.height + 1);
    expect(await documentOverflow()).toBeLessThanOrEqual(1);
  });

  it('follows 120px taller shell chrome', async () => {
    await page.viewport(1440, 900);
    renderPage();
    await region();
    const padding = mainPaddingBottom();
    header().style.paddingBottom = '120px';
    expect(Math.abs((await bottomEdge(fittedPage())) - (900 - padding))).toBeLessThanOrEqual(1);
    expect(await documentOverflow()).toBeLessThanOrEqual(1);
  });

  it('keeps its 28rem floor and reaches the bottom at 1440x500', async () => {
    await page.viewport(1440, 500);
    renderPage();
    await region();
    expect(Math.abs((await elementHeight(fittedPage())) - rem(28))).toBeLessThanOrEqual(1);
    expect(await documentOverflow()).toBeGreaterThan(1);
    const bottom = await bottomEdge(fittedPage());
    window.scrollTo(0, document.documentElement.scrollHeight);
    expect(
      Math.abs(window.scrollY + window.innerHeight - bottom - mainPaddingBottom()),
    ).toBeLessThanOrEqual(1);
  });
});
