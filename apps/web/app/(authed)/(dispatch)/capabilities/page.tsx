// Capabilities — server component (_plans/initiatives-and-epics/detailed-design-stage4.md, 10,
// "The page"), in the `AdminPage` chrome, for the customer in the header. Reads the customer's
// capabilities and the suggestions (`/api/capabilities`), the code maps of its repositories (the
// picker, and what is under each member), and each capability's count of open work from the
// Functional areas view's read. After that the client page writes on its own and asks for this
// read again.
//
// A code map or a count that cannot be read leaves that part out, not the page.

import type {
  ChoicesResponse,
  FunctionalAreasResponse,
  InFlightAreas,
  RepositoryFunctionalAreas,
} from '@rogo/api-schemas';
import { unstable_rethrow } from 'next/navigation';
import type { CapabilitiesPage as Page } from '@/dispatch/lib/capabilitiesClient';
import { getTenantState } from '@/organization/components/tenant/getTenant';
import { AdminPage } from '@/shared/components/admin/AdminPage';
import { EmptyState } from '@/shared/components/ui/empty-state';
import { LoadError } from '@/shared/components/ui/load-error';
import { serverFetch } from '@/shared/lib/serverFetch';
import { CapabilitiesPage } from './CapabilitiesPage';
import { PURPOSE } from './capabilitiesModel';

// The code maps of the customer's repositories (the route takes at most 50 at a time).
async function codeMapsOf(customerId: string): Promise<RepositoryFunctionalAreas[]> {
  try {
    const choices = await serverFetch<{ data: ChoicesResponse }>(
      `/api/work-items/choices?customerId=${customerId}`,
    );
    const ids = [
      ...new Set(
        choices.data.products.flatMap((product) =>
          product.projects.flatMap((project) => project.repositories.map((r) => r.id)),
        ),
      ),
    ].slice(0, 50);
    if (ids.length === 0) return [];
    const response = await serverFetch<{ data: FunctionalAreasResponse }>(
      `/api/functional-areas?repositoryIds=${ids.join(',')}`,
    );
    return response.data.repositories;
  } catch {
    return [];
  }
}

// Each capability's count of open work, as the Functional areas view counts it.
async function openCountsOf(customerId: string): Promise<Record<string, number> | null> {
  try {
    const response = await serverFetch<{ data: InFlightAreas }>(
      `/api/in-flight/areas?customerId=${customerId}`,
    );
    return Object.fromEntries(response.data.capabilities.map((c) => [c.id, c.count]));
  } catch {
    return null;
  }
}

export default async function CapabilitiesRoute() {
  const state = await getTenantState();
  const tenant = state.tenant;
  if (state.error !== null) {
    return (
      <AdminPage title="Capabilities" purpose={PURPOSE}>
        <LoadError what="the customers" error={state.error} />
      </AdminPage>
    );
  }
  if (tenant === null) {
    return (
      <AdminPage title="Capabilities" purpose={PURPOSE}>
        <EmptyState
          className="px-0"
          title="No customer to group functional areas for"
          description="Capabilities belong to one customer. Add a client and a customer under Org first."
        />
      </AdminPage>
    );
  }
  const customerName =
    state.clients
      .flatMap((client) => client.customers)
      .find((customer) => customer.id === tenant.customerId)?.name ?? 'This customer';

  let initial: Page;
  try {
    const response = await serverFetch<{ data: Page }>(
      `/api/capabilities?customerId=${tenant.customerId}`,
    );
    initial = response.data;
  } catch (error) {
    unstable_rethrow(error);
    return (
      <AdminPage title="Capabilities" purpose={PURPOSE}>
        <LoadError what="the capabilities" error={error} />
      </AdminPage>
    );
  }
  const [repositories, openCounts] = await Promise.all([
    codeMapsOf(tenant.customerId),
    openCountsOf(tenant.customerId),
  ]);

  return (
    <CapabilitiesPage
      key={tenant.customerId}
      customerId={tenant.customerId}
      customerName={customerName}
      initial={initial}
      repositories={repositories}
      openCounts={openCounts}
    />
  );
}
