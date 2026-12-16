// Domain → wire serialisers. Convert Date fields to ISO strings so the
// response matches the schemas in @rogo/api-schemas.

import { activityTypeDefinition } from '../../../change-requests/core/activities/activity-types.js';
import type { ActivityStage } from '../../../change-requests/core/activities/definition.js';
import { acceptsNewPanel } from '../../../change-requests/core/activities/review-panel.js';
import type {
  Activity,
  ActivityAgent,
  Agent,
  ChangeRequest,
  Client,
  Customer,
  ListedChangeRequest,
  Page,
  Product,
  Project,
  Repository,
} from '../../core/domain/types.js';

export function serialisePage<T, U>(
  page: Page<T>,
  map: (item: T) => U,
): {
  data: U[];
  nextCursor: string | null;
} {
  return { data: page.data.map((item) => map(item)), nextCursor: page.nextCursor };
}

export function serialiseClient(c: Client): Omit<Client, 'createdAt' | 'updatedAt'> & {
  createdAt: string;
  updatedAt: string;
} {
  return { ...c, createdAt: c.createdAt.toISOString(), updatedAt: c.updatedAt.toISOString() };
}

export function serialiseCustomer(c: Customer): Omit<Customer, 'createdAt' | 'updatedAt'> & {
  createdAt: string;
  updatedAt: string;
} {
  return { ...c, createdAt: c.createdAt.toISOString(), updatedAt: c.updatedAt.toISOString() };
}

export function serialiseProduct(p: Product): Omit<Product, 'createdAt' | 'updatedAt'> & {
  createdAt: string;
  updatedAt: string;
} {
  return { ...p, createdAt: p.createdAt.toISOString(), updatedAt: p.updatedAt.toISOString() };
}

export function serialiseProject(p: Project): Omit<Project, 'createdAt' | 'updatedAt'> & {
  createdAt: string;
  updatedAt: string;
} {
  return { ...p, createdAt: p.createdAt.toISOString(), updatedAt: p.updatedAt.toISOString() };
}

export function serialiseRepository(r: Repository): Omit<Repository, 'createdAt' | 'updatedAt'> & {
  createdAt: string;
  updatedAt: string;
} {
  return { ...r, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString() };
}

export function serialiseAgent(a: Agent): Omit<Agent, 'createdAt' | 'updatedAt'> & {
  createdAt: string;
  updatedAt: string;
} {
  return { ...a, createdAt: a.createdAt.toISOString(), updatedAt: a.updatedAt.toISOString() };
}

export function serialiseActivity(a: Activity): Omit<Activity, 'createdAt'> & {
  createdAt: string;
  stage: ActivityStage | null;
  panelCapable: boolean;
} {
  // Null for a row whose type isn't in the current code registry — a stale
  // seed or a renamed/removed type. Every LIVE registry type always has a
  // stage; that invariant is enforced in `activity-types.spec.ts`, not here.
  const stage = activityTypeDefinition(a.activityType)?.stage ?? null;
  // Code-derived like `stage`: whether a new panel can be configured — the
  // contract declares a consolidate mode and is not a review's (a review runs
  // one reviewer, `review-panel.ts`).
  const panelCapable = acceptsNewPanel(a.activityType);
  return { ...a, createdAt: a.createdAt.toISOString(), stage, panelCapable };
}

export function serialiseActivityAgent(a: ActivityAgent): Omit<
  ActivityAgent,
  'createdAt' | 'updatedAt'
> & {
  createdAt: string;
  updatedAt: string;
} {
  return { ...a, createdAt: a.createdAt.toISOString(), updatedAt: a.updatedAt.toISOString() };
}

export function serialiseChangeRequest(c: ChangeRequest): Omit<
  ChangeRequest,
  'createdAt' | 'updatedAt'
> & {
  createdAt: string;
  updatedAt: string;
} {
  return { ...c, createdAt: c.createdAt.toISOString(), updatedAt: c.updatedAt.toISOString() };
}

// The list row — carries the phase counts `serialiseChangeRequest` doesn't
// know about, for the CR table's "phases N/M" column.
export function serialiseListedChangeRequest(c: ListedChangeRequest): Omit<
  ListedChangeRequest,
  'createdAt' | 'updatedAt'
> & {
  createdAt: string;
  updatedAt: string;
} {
  return { ...c, createdAt: c.createdAt.toISOString(), updatedAt: c.updatedAt.toISOString() };
}
