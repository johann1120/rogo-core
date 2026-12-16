// A customer with three repositories for the Capabilities specs: ledgerly-api (Payments with
// Refunds under it and Cards under that, a Ledger, a cross-cutting Logging), ledgerly-web
// (Payments UI with Checkout under it, a Ledger of its own) and ledgerly-site (no code map).
// Payments groups payments and payments-ui; Old checkout's one member has left its code map;
// the Ledger in both repositories is suggested.

import type {
  Capability,
  CapabilitySuggestion,
  FunctionalArea,
  RepositoryFunctionalAreas,
} from '@rogo/api-schemas';

import type { CapabilitiesPage } from '@/dispatch/lib/capabilitiesClient';

export const CUSTOMER = '00000000-0000-4000-8000-000000000001';
export const API_REPO = '00000000-0000-4000-8000-000000000010';
export const WEB_REPO = '00000000-0000-4000-8000-000000000011';
export const SITE_REPO = '00000000-0000-4000-8000-000000000012';
export const PAYMENTS = '00000000-0000-4000-8000-0000000000a1';
export const OLD_CHECKOUT = '00000000-0000-4000-8000-0000000000a2';

function area(
  id: string,
  name: string,
  parent: string | null = null,
  over: Partial<FunctionalArea> = {},
): FunctionalArea {
  return {
    id,
    name,
    purpose: `${name}, what it does.`,
    features: [],
    // Plan step 2.2 (functional-area-hierarchy): every folder naming it, and its former ids.
    dirs: [id],
    parent,
    depth: 0,
    crossCutting: false,
    formerly: [],
    ...over,
  };
}

export function codeMaps(): RepositoryFunctionalAreas[] {
  return [
    {
      repositoryId: API_REPO,
      repositoryName: 'ledgerly-api',
      hasCodeMap: true,
      areas: [
        area('payments', 'Payments'),
        area('refunds', 'Refunds', 'payments', { depth: 1 }),
        area('cards', 'Cards', 'refunds', { depth: 2 }),
        area('ledger', 'Ledger'),
        area('logging', 'Logging', null, { crossCutting: true }),
      ],
      warnings: [],
      refreshedAt: '2026-09-29T10:00:00.000Z',
    },
    {
      repositoryId: WEB_REPO,
      repositoryName: 'ledgerly-web',
      hasCodeMap: true,
      areas: [
        area('payments-ui', 'Payments UI'),
        area('checkout', 'Checkout', 'payments-ui', { depth: 1 }),
        area('ledger', 'Ledger view'),
      ],
      warnings: [],
      refreshedAt: '2026-09-29T10:00:00.000Z',
    },
    {
      repositoryId: SITE_REPO,
      repositoryName: 'ledgerly-site',
      hasCodeMap: false,
      areas: [],
      warnings: [],
      refreshedAt: '2026-09-29T10:00:00.000Z',
    },
  ];
}

export function paymentsCapability(over: Partial<Capability> = {}): Capability {
  return {
    id: PAYMENTS,
    customerId: CUSTOMER,
    name: 'Payments',
    purpose: 'Taking money and giving it back.',
    members: [
      {
        repositoryId: API_REPO,
        functionalAreaId: 'payments',
        repositoryName: 'ledgerly-api',
        functionalAreaName: 'Payments',
      },
      {
        repositoryId: WEB_REPO,
        functionalAreaId: 'payments-ui',
        repositoryName: 'ledgerly-web',
        functionalAreaName: 'Payments UI',
      },
    ],
    createdBy: 'auth0|jana',
    updatedAt: '2026-09-29T09:00:00.000Z',
    ...over,
  };
}

export function oldCheckoutCapability(): Capability {
  return {
    id: OLD_CHECKOUT,
    customerId: CUSTOMER,
    name: 'Old checkout',
    purpose: null,
    members: [
      {
        repositoryId: WEB_REPO,
        functionalAreaId: 'old-checkout',
        repositoryName: 'ledgerly-web',
        functionalAreaName: null,
      },
    ],
    createdBy: 'auth0|jana',
    updatedAt: '2026-09-28T09:00:00.000Z',
  };
}

export function ledgerSuggestion(): CapabilitySuggestion {
  return {
    functionalAreaId: 'ledger',
    name: 'Ledger',
    members: [
      { repositoryId: API_REPO, functionalAreaId: 'ledger', repositoryName: 'ledgerly-api' },
      { repositoryId: WEB_REPO, functionalAreaId: 'ledger', repositoryName: 'ledgerly-web' },
    ],
  };
}

export function capabilitiesPage(over: Partial<CapabilitiesPage> = {}): CapabilitiesPage {
  return {
    capabilities: [oldCheckoutCapability(), paymentsCapability()],
    suggestions: [ledgerSuggestion()],
    ...over,
  };
}
