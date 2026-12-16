import type { ReactNode } from 'react';
import { env } from '@/env';
import { getTenantState } from '@/organization/components/tenant/getTenant';
import { TenantProvider } from '@/organization/components/tenant/TenantProvider';
import { pageAccessToken } from '@/organization/lib/pageAccessToken';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

// The CR monitor's window (_plans/delivery-list-and-cr-monitor.md, 3.2): no app shell, only what its
// page needs — the browser's api, and the customer picked in the header.
export default async function DeliveryMonitorLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  const [accessToken, tenantState] = await Promise.all([pageAccessToken(), getTenantState()]);
  return (
    <BrowserApiProvider apiUrl={env.apiUrl} accessToken={accessToken}>
      <TenantProvider state={tenantState}>
        <main className="h-dvh overflow-hidden bg-background">{children}</main>
      </TenantProvider>
    </BrowserApiProvider>
  );
}
