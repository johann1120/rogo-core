// The Dashboard — server component (_plans/initiatives-and-epics/detailed-design-stage3.md,
// 6d "The page"): the signed-in home. Reads the view for the customer in the
// header (`GET /api/in-flight`, with `done` when the URL's State asks for
// finished work) and the code maps of its repositories, and hands both to
// the client page, with the Dispatcher's report (`GET /api/dispatch`, stage 4,
// 7c). After that the page is live on its own (`useInFlight`, `useDispatch`),
// and its filters change the URL without coming back here.
//
// The page matters most when something is down, so a read that fails says so
// rather than failing the route.

import type { DispatchReport, InFlightView } from '@rogo/api-schemas';
import { unstable_rethrow } from 'next/navigation';
import { YourStepIns } from '@/change-requests/components/step-ins/YourStepIns';
import { DeliveryPage } from '@/dispatch/features/delivery/DeliveryPage';
import { functionalAreasOf } from '@/dispatch/lib/functionalAreasOf';
import { getTenantState } from '@/organization/components/tenant/getTenant';
import { EmptyState } from '@/shared/components/ui/empty-state';
import { LoadError } from '@/shared/components/ui/load-error';
import { serverFetch } from '@/shared/lib/serverFetch';

function viewPath(customerId: string, productId: string | null): string {
  const params = new URLSearchParams({ customerId });
  if (productId !== null) params.set('productId', productId);
  return `/api/in-flight?${params.toString()}`;
}

// The Dispatcher's report. A failure leaves its section to read it again in the
// browser (and say so), not the page.
async function dispatchReportOf(customerId: string): Promise<DispatchReport | null> {
  try {
    const response = await serverFetch<{ data: DispatchReport }>(
      `/api/dispatch?customerId=${encodeURIComponent(customerId)}`,
    );
    return response.data;
  } catch {
    return null;
  }
}

export default async function DeliveryRoute(_props: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { tenant, error } = await getTenantState();
  if (error !== null) return <LoadError what="Delivery" error={error} />;
  if (tenant === null) {
    return (
      <EmptyState
        title="No customer to watch"
        description="Delivery shows one customer's work in flight. Add a client and a customer under Org first."
      />
    );
  }
  let view: InFlightView;
  try {
    const response = await serverFetch<{ data: InFlightView }>(
      viewPath(tenant.customerId, tenant.productId),
    );
    view = response.data;
  } catch (readError) {
    unstable_rethrow(readError);
    return <LoadError what="Delivery" error={readError} />;
  }
  const [functionalAreas, dispatch] = await Promise.all([
    functionalAreasOf(view),
    dispatchReportOf(tenant.customerId),
  ]);

  return (
    <DeliveryPage
      tenant={tenant}
      initial={view}
      functionalAreas={functionalAreas}
      initialDispatch={dispatch}
      // Keyed: an element from the server rendered among a client component's children is
      // checked as a list child, and warns without one.
      mine={<YourStepIns key="mine" />}
    />
  );
}
