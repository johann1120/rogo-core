'use client';

// The one place the client, the customer and the product are chosen
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 2, "The
// tenant"; _plans/customer-product-picker.md): in the app header, after the
// logo, on every page. It shows `client / customer / product` (the client left
// out when the customer shares its name, the product at customer level) and
// opens a `Combobox` of one indented tree — client → customer → product —
// where every customer and product row says its level, so a client named like
// its customer reads as two levels. Picking a customer means all of its
// products; picking a product, its customer and that product.
// A product row draws its name alone; its customer is found by search and
// read aloud by a screen reader.
//
// What it offers is the user's `access` (R45), and nothing above that level
// is named anywhere, the search included:
//   all      client / customer; every client as a heading, its customers and
//            their products under it
//   client   the customer; that client's customers and their products, the
//            client unnamed
//   customer the customer as plain text when it has one product or none;
//            otherwise the customer and its products to pick from
// No tenant (no customer at all) renders nothing.
//
// The switch itself is `useTenantSwitch().select`: it asks any page holding
// unsaved work first, writes the cookies and refreshes.

import type { TenantClient } from '@rogo/api-schemas';
import { useRef, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Combobox, type ComboboxOption } from '@/shared/components/ui/combobox';
import { ChevronDownIcon } from '@/shared/components/ui/icons';
import { Popover } from '@/shared/components/ui/popover';
import { useTenantSwitch } from './TenantProvider';
import type { Tenant } from './tenant';

type TenantCustomer = TenantClient['customers'][number];

const CUSTOMER = 'customer:';
const PRODUCT = 'product:';

// Where a row sits: its depth, its heading, and what search also finds it by
// (the names above it that this access may see).
interface Place {
  readonly depth: number;
  readonly group?: string;
  readonly keywords: readonly string[];
}

// A customer's row and its products' rows under it. The level word is an
// `aside`, kept out of the accessible name: a customer row is named by the
// customer alone, a product row by `<product>, <customer>`.
function customerRows(customer: TenantCustomer, place: Place): ComboboxOption[] {
  const group = place.group === undefined ? {} : { group: place.group };
  return [
    {
      value: `${CUSTOMER}${customer.id}`,
      label: customer.name,
      aside: 'Customer',
      accessibleName: customer.name,
      depth: place.depth,
      keywords: place.keywords,
      ...group,
    },
    ...customer.products.map((product) => ({
      value: `${PRODUCT}${product.id}`,
      label: product.name,
      // Draw its name alone; search and the accessible name keep its customer.
      aside: 'Product',
      accessibleName: `${product.name}, ${customer.name}`,
      depth: place.depth + 1,
      keywords: [...place.keywords, customer.name],
      ...group,
    })),
  ];
}

function tenantOptions(tenant: Tenant, clients: readonly TenantClient[]): ComboboxOption[] {
  const own = clients.find((client) => client.id === tenant.clientId);
  switch (tenant.access) {
    case 'all': {
      return clients.flatMap((client) =>
        client.customers.flatMap((customer) =>
          customerRows(customer, { depth: 1, group: client.name, keywords: [client.name] }),
        ),
      );
    }
    case 'client': {
      return (own?.customers ?? []).flatMap((customer) =>
        customerRows(customer, { depth: 0, keywords: [] }),
      );
    }
    case 'customer': {
      const customer = own?.customers.find((c) => c.id === tenant.customerId);
      return customer === undefined ? [] : customerRows(customer, { depth: 0, keywords: [] });
    }
  }
}

const PLACEHOLDER = {
  all: 'Find a client, customer or product',
  client: 'Find a customer or product',
  customer: 'Find a product',
} as const;

export function TenantSwitcher() {
  const { tenant, clients, select } = useTenantSwitch();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);

  const client = clients.find((c) => c.id === tenant?.clientId);
  const customer = client?.customers.find((c) => c.id === tenant?.customerId);
  if (tenant === null || client === undefined || customer === undefined) return null;
  const product = customer.products.find((p) => p.id === tenant.productId);

  // One product or none: there is nothing to narrow to.
  if (tenant.access === 'customer' && customer.products.length <= 1) {
    return (
      <span className="inline-flex h-8 items-center whitespace-nowrap px-2 text-sm font-medium">
        <span className="sr-only">Customer: </span>
        {customer.name}
      </span>
    );
  }

  // `shyfox / shyfox` says one thing twice: a customer named after its client
  // shows once.
  const nameClient = tenant.access === 'all' && client.name !== customer.name;
  const label = [
    `Customer: ${customer.name}`,
    nameClient ? ` of ${client.name}` : '',
    product === undefined ? '' : `, product ${product.name}`,
  ].join('');
  const pick = (value: string): void => {
    setOpen(false);
    if (value.startsWith(CUSTOMER)) {
      select(value.slice(CUSTOMER.length), null);
      return;
    }
    const productId = value.slice(PRODUCT.length);
    const owner = clients
      .flatMap((c) => c.customers)
      .find((c) => c.products.some((p) => p.id === productId));
    if (owner !== undefined) select(owner.id, productId);
  };
  return (
    <>
      <Button
        ref={anchorRef}
        type="button"
        variant="ghost"
        size="sm"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        className="gap-1.5 px-2 text-sm"
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        {nameClient ? (
          <>
            <span className="text-muted-foreground">{client.name}</span>
            <span className="font-normal text-muted-foreground">/</span>
          </>
        ) : null}
        <span>{customer.name}</span>
        {product === undefined ? null : (
          <>
            <span className="font-normal text-muted-foreground">/</span>
            <span>{product.name}</span>
          </>
        )}
        <ChevronDownIcon className="text-muted-foreground" />
      </Button>
      <Popover open={open} onOpenChange={setOpen} anchorRef={anchorRef} width={320}>
        <Combobox
          options={tenantOptions(tenant, clients)}
          value={product === undefined ? `${CUSTOMER}${customer.id}` : `${PRODUCT}${product.id}`}
          onValueChange={pick}
          placeholder={PLACEHOLDER[tenant.access]}
        />
      </Popover>
    </>
  );
}
