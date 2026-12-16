'use client';

// The tenant in the browser (_plans/initiatives-and-epics/detailed-design-stage1.md,
// decision 6; _plans/customer-product-picker.md). The authed layout resolves it
// on the server (`getTenantState`) and hands it down; after that the two
// cookies — the customer and the product — are the truth, read through
// `useSyncExternalStore` so a switch reaches every reader in the same render.
//
// A page holding unsaved work registers a guard with `useTenantGuard`: a
// switch then asks it first, and only goes ahead when the guard says so.

import type { TenantClient } from '@rogo/api-schemas';
import { useRouter } from 'next/navigation';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
} from 'react';

import { confirmLeave } from '@/shared/hooks/useUnsavedGuard';

import {
  productCookie,
  readProductCookie,
  readTenantCookie,
  resolveTenant,
  type Tenant,
  type TenantState,
  tenantCookie,
} from './tenant';

// Where a switch goes: a customer, and one of its products or null for all of
// them.
export interface TenantTarget {
  readonly customerId: string;
  readonly productId: string | null;
}

// Decides whether a switch to `target` goes ahead: calls `proceed` now, later
// (after a dialog), or never — and may put the page in order for the target
// first, in the same step, so nothing races the refresh. Asked on every
// switch, a product-only one (the same customer) included: the guard tells the
// two apart by comparing `target.customerId` with the customer it shows.
export type TenantGuard = (proceed: () => void, target: TenantTarget) => void;

interface TenantContextValue {
  readonly tenant: Tenant | null;
  readonly clients: readonly TenantClient[];
  readonly select: (customerId: string, productId: string | null) => void;
  readonly guards: { current: Set<TenantGuard> };
}

const TenantContext = createContext<TenantContextValue | null>(null);

// Same-tab cookie writes: the browser has no event for them.
const listeners = new Set<() => void>();

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

// Both cookies in one string, so a change to either is one change.
function snapshotOf(customerId: string | null, productId: string | null): string {
  return JSON.stringify([customerId, productId]);
}

function getSnapshot(): string {
  return snapshotOf(readTenantCookie(document.cookie), readProductCookie(document.cookie));
}

export function TenantProvider({
  state,
  children,
}: {
  readonly state: TenantState;
  readonly children: ReactNode;
}) {
  const router = useRouter();
  const serverCustomer = state.tenant?.customerId ?? null;
  const serverProduct = state.tenant?.productId ?? null;
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, () =>
    snapshotOf(serverCustomer, serverProduct),
  );
  const [rememberedCustomer, rememberedProduct] = JSON.parse(snapshot) as [
    string | null,
    string | null,
  ];
  const access = state.tenant?.access ?? 'all';
  // A product is remembered with its customer: with no customer cookie, the
  // server's pick stands whole.
  const tenant =
    rememberedCustomer === null
      ? resolveTenant(state.clients, access, serverCustomer, serverProduct)
      : resolveTenant(state.clients, access, rememberedCustomer, rememberedProduct);
  const guards = useRef(new Set<TenantGuard>());

  const switchTo = (target: TenantTarget): void => {
    // biome-ignore lint/suspicious/noDocumentCookie: the tenant is a cookie on purpose, so server components read it too
    document.cookie = tenantCookie(target.customerId);
    // biome-ignore lint/suspicious/noDocumentCookie: as above; a customer-level pick clears it
    document.cookie = productCookie(target.productId);
    for (const listener of listeners) listener();
    router.refresh();
  };

  const select = (customerId: string, productId: string | null): void => {
    if (customerId === tenant?.customerId && productId === tenant.productId) return;
    const target: TenantTarget = { customerId, productId };
    const [guard] = guards.current;
    // No guard of its own: any editor with unsaved changes asks first
    // (`useUnsavedGuard`), as it does for every other way of leaving.
    if (guard === undefined)
      confirmLeave(() => {
        switchTo(target);
      });
    else
      guard(() => {
        switchTo(target);
      }, target);
  };

  return (
    <TenantContext.Provider value={{ tenant, clients: state.clients, select, guards }}>
      {children}
    </TenantContext.Provider>
  );
}

function useTenantContext(): TenantContextValue {
  const value = useContext(TenantContext);
  if (value === null) throw new Error('useTenant() called outside a <TenantProvider>');
  return value;
}

export function useOptionalTenant(): Tenant | null {
  return useContext(TenantContext)?.tenant ?? null;
}

// The chosen client, customer and product, and what the user may switch. Null
// only when there is no customer at all.
export function useTenant(): Tenant | null {
  return useTenantContext().tenant;
}

// What the switcher needs: every client it may offer, and the switch itself.
export function useTenantSwitch(): Pick<TenantContextValue, 'tenant' | 'clients' | 'select'> {
  const { tenant, clients, select } = useTenantContext();
  return { tenant, clients, select };
}

// Ask `guard` before the customer or the product changes, while this
// component is mounted.
export function useTenantGuard(guard: TenantGuard): void {
  const { guards } = useTenantContext();
  const latest = useRef(guard);
  useEffect(() => {
    latest.current = guard;
  }, [guard]);
  useEffect(() => {
    const registered: TenantGuard = (proceed, target) => {
      latest.current(proceed, target);
    };
    const set = guards.current;
    set.add(registered);
    return () => {
      set.delete(registered);
    };
  }, [guards]);
}
