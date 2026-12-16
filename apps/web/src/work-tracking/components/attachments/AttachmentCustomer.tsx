'use client';

import { createContext, type ReactNode, useContext } from 'react';
import { useOptionalTenant } from '@/organization/components/tenant/TenantProvider';

const AttachmentCustomer = createContext<string | null>(null);
// Standalone conversation windows have no tenant shell; their own persisted customer supplies it.
export function AttachmentCustomerProvider({
  customerId,
  children,
}: {
  readonly customerId: string | null;
  readonly children: ReactNode;
}) {
  return <AttachmentCustomer.Provider value={customerId}>{children}</AttachmentCustomer.Provider>;
}
export function useAttachmentCustomer(): string | null {
  const own = useContext(AttachmentCustomer);
  const tenant = useOptionalTenant();
  return own ?? tenant?.customerId ?? null;
}
