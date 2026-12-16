// The CR monitor — server component (_plans/delivery-list-and-cr-monitor.md, 3.2): reads the
// header's customer's work in flight once, as Delivery does, and hands it to the client page,
// which stays live on its own (every 20 s, and on every change the room announces).
import type { InFlightView } from '@rogo/api-schemas';
import { unstable_rethrow } from 'next/navigation';
import { MonitorPage } from '@/dispatch/features/monitor/MonitorPage';
import { functionalAreasOf } from '@/dispatch/lib/functionalAreasOf';
import { getTenantState } from '@/organization/components/tenant/getTenant';
import { EmptyState } from '@/shared/components/ui/empty-state';
import { LoadError } from '@/shared/components/ui/load-error';
import { serverFetch } from '@/shared/lib/serverFetch';

export default async function DeliveryMonitorRoute() {
  const { tenant, clients, error } = await getTenantState();
  if (error !== null) return <LoadError what="The monitor" error={error} />;
  if (tenant === null) {
    return <EmptyState title="No customer to watch" description="Pick a customer in Delivery." />;
  }
  const params = new URLSearchParams({ customerId: tenant.customerId });
  if (tenant.productId !== null) params.set('productId', tenant.productId);
  let view: InFlightView;
  try {
    const response = await serverFetch<{ data: InFlightView }>(
      `/api/in-flight?${params.toString()}`,
    );
    view = response.data;
  } catch (readError) {
    unstable_rethrow(readError);
    return <LoadError what="The monitor" error={readError} />;
  }
  const customerName =
    clients
      .flatMap((client) => client.customers)
      .find((customer) => customer.id === tenant.customerId)?.name ?? 'Delivery';
  return (
    <MonitorPage
      tenant={tenant}
      customerName={customerName}
      initial={view}
      functionalAreas={await functionalAreasOf(view)}
    />
  );
}
