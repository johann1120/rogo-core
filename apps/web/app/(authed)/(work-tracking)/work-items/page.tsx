// Work Items — server component (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunks 2–3). Reads the tenant and the URL, fetches what the list and the
// pane show, and hands it to the client page as props: nothing is fetched on
// mount. A filter change in the URL renders this again.
//
// A product picked in the header (_plans/customer-product-picker.md, 4.3–4.4)
// narrows the list to its projects when the URL names no project; a project
// filter outside the product is dropped, never intersected into an empty
// list. Every work item of the customer (`all`) stays customer-wide: the
// pickers and the search by number need them all.

import type {
  ChoicesResponse,
  FunctionalAreasResponse,
  TenantProduct,
  WorkItem,
  WorkItemChangeRequestsView,
  WorkItemKind,
  WorkItemListResponse,
  WorkItemStatus,
} from '@rogo/api-schemas';
import { workItemKindSchema, workItemStatusSchema } from '@rogo/api-schemas';
import { z } from 'zod';
import { env } from '@/env';
import { getTenantState } from '@/organization/components/tenant/getTenant';
import { projectsWithin, tenantProduct } from '@/organization/components/tenant/tenant';
import { auth0 } from '@/organization/lib/auth0';
import { EmptyState } from '@/shared/components/ui/empty-state';
import { LoadError } from '@/shared/components/ui/load-error';
import { ApiError } from '@/shared/lib/apiClient';
import { serverFetch } from '@/shared/lib/serverFetch';
import {
  ALL_STATUSES,
  CREATED_BY_PEOPLE,
  FILTER_KEYS,
  OPEN_STATUSES,
  type OpenPane,
  type WorkItemFilters,
} from '@/work-tracking/features/work-items/pageData';
import { WorkItemsPage } from '@/work-tracking/features/work-items/WorkItemsPage';

type Search = Record<string, string | string[] | undefined>;

const EVERYTHING: WorkItemFilters = {
  statuses: [],
  kinds: [],
  functionalAreas: [],
  projectIds: [],
  createdBy: [],
  q: '',
};

function values(search: Search, key: string): string[] {
  // eslint-disable-next-line security/detect-object-injection -- a fixed key of this page's own URL
  const raw = search[key];
  const given = raw === undefined ? [] : [raw].flat();
  return given
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter((value) => value !== '');
}

function filtersOf(search: Search): { filters: WorkItemFilters; inUrl: boolean } {
  const statuses = values(search, 'status').filter(
    (s): s is WorkItemStatus => workItemStatusSchema.safeParse(s).success,
  );
  const kinds = values(search, 'kind').filter(
    (k): k is WorkItemKind => workItemKindSchema.safeParse(k).success,
  );
  const inUrl = FILTER_KEYS.some((key) => values(search, key).length > 0);
  // Who created it (stage 4, 11): `people`, or a system's id; anything else is left out.
  const createdBy = values(search, 'by').filter(
    (by) => by === CREATED_BY_PEOPLE || z.uuid().safeParse(by).success,
  );
  return {
    filters: {
      statuses: statuses.length > 0 ? statuses : [...OPEN_STATUSES],
      kinds,
      functionalAreas: values(search, 'area'),
      projectIds: values(search, 'project'),
      createdBy,
      q: values(search, 'q')[0] ?? '',
    },
    inUrl,
  };
}

function listPath(customerId: string, filters: WorkItemFilters): string {
  const params = new URLSearchParams({ customerId });
  if (filters.statuses.length > 0) params.set('status', filters.statuses.join(','));
  if (filters.kinds.length > 0) params.set('kind', filters.kinds.join(','));
  if (filters.functionalAreas.length > 0)
    params.set('functionalArea', filters.functionalAreas.join(','));
  if (filters.projectIds.length > 0) params.set('projectId', filters.projectIds.join(','));
  if (filters.createdBy.length > 0) params.set('createdBy', filters.createdBy.join(','));
  if (filters.q.trim() !== '') params.set('q', filters.q.trim());
  return `/api/work-items?${params.toString()}`;
}

// A work item's change requests (stage 2, chunk 4d), for the pane. Their
// summaries are the CR workflow's; a failure there shows in the pane's
// section and never keeps the work item from opening.
async function changeRequestsOf(
  customerId: string,
  item: WorkItem,
): Promise<WorkItemChangeRequestsView | null | undefined> {
  if (item.kind === 'initiative') return undefined;
  try {
    const res = await serverFetch<{ data: WorkItemChangeRequestsView }>(
      `/api/work-items/${item.id}/change-requests?customerId=${customerId}`,
    );
    return res.data;
  } catch {
    return null;
  }
}

async function openPaneOf(customerId: string, search: Search): Promise<OpenPane | null> {
  const item = values(search, 'item')[0];
  if (item !== undefined) {
    try {
      const res = await serverFetch<{ data: WorkItem }>(
        `/api/work-items/by-number/${encodeURIComponent(item)}?customerId=${customerId}`,
      );
      const changeRequests = await changeRequestsOf(customerId, res.data);
      return {
        mode: 'item',
        item: res.data,
        ...(changeRequests === undefined ? {} : { changeRequests }),
      };
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return { mode: 'missing', ref: item };
      throw error;
    }
  }
  const kind = workItemKindSchema.safeParse(values(search, 'new')[0]);
  if (!kind.success) return null;
  return { mode: 'new', kind: kind.data, initiativeId: values(search, 'initiative')[0] ?? null };
}

// Every repository's areas, from the functional area store (the route takes
// at most 50 at a time).
async function functionalAreasOf(
  repositoryIds: readonly string[],
): Promise<FunctionalAreasResponse> {
  if (repositoryIds.length === 0) return { repositories: [], unknownRepositoryIds: [] };
  const ids = [...new Set(repositoryIds)].slice(0, 50).join(',');
  const response = await serverFetch<{ data: FunctionalAreasResponse }>(
    `/api/functional-areas?repositoryIds=${ids}`,
  );
  return response.data;
}

// The list read for those filters: with no project filter at product level,
// the product's projects.
async function listOf(
  customerId: string,
  filters: WorkItemFilters,
  product: TenantProduct | null,
): Promise<WorkItemListResponse> {
  if (product === null || filters.projectIds.length > 0) {
    return serverFetch<WorkItemListResponse>(listPath(customerId, filters));
  }
  const list = await serverFetch<WorkItemListResponse>(
    listPath(customerId, { ...filters, projectIds: product.projectIds }),
  );
  // A product with no project has no work item: no filter names that, so the
  // read above was the customer's, and its rows are not the product's.
  return product.projectIds.length === 0 ? { ...list, data: [], total: 0 } : list;
}

async function signedInUser(): Promise<string> {
  if (env.authBypass) return 'dev-bypass@local';
  const session = await auth0.getSession();
  return session?.user.email ?? '';
}

export default async function WorkItemsRoute({
  searchParams,
}: {
  readonly searchParams: Promise<Search>;
}) {
  const { tenant, clients, error } = await getTenantState();
  if (error !== null) return <LoadError what="the customers" error={error} />;
  if (tenant === null) {
    return (
      <EmptyState
        title="No customer to plan work for"
        description="Work items belong to one customer. Add a client and a customer under Org first."
      />
    );
  }
  const search = await searchParams;
  const product = tenantProduct(clients, tenant);
  const { filters: asked, inUrl } = filtersOf(search);
  const filters = { ...asked, projectIds: projectsWithin(asked.projectIds, product) };
  const [list, all, choices, open, me] = await Promise.all([
    listOf(tenant.customerId, filters, product),
    serverFetch<WorkItemListResponse>(
      listPath(tenant.customerId, { ...EVERYTHING, statuses: [...ALL_STATUSES] }),
    ),
    serverFetch<{ data: ChoicesResponse }>(
      `/api/work-items/choices?customerId=${tenant.customerId}`,
    ),
    openPaneOf(tenant.customerId, search),
    signedInUser(),
  ]);
  const repositoryIds = choices.data.products.flatMap((product) =>
    product.projects.flatMap((project) => project.repositories.map((repository) => repository.id)),
  );
  const functionalAreas = await functionalAreasOf(repositoryIds);

  return (
    <WorkItemsPage
      tenant={tenant}
      me={me}
      filters={filters}
      filtersInUrl={inUrl}
      list={list}
      allItems={all.data
        .filter((row) => !row.context)
        .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))}
      choices={choices.data}
      functionalAreas={functionalAreas}
      open={open}
      folded={values(search, 'fold')}
      proposal={values(search, 'proposal')[0] ?? null}
    />
  );
}
