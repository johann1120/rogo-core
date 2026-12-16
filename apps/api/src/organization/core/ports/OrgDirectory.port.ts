import type { GrantPlace, Place } from '../../../shared/core/domain/permission.js';
// The org data the features read: clients, customers, products, projects and
// repositories (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 1). Read-only, and the only way in: no foreign key crosses into the
// rest of the database, and nothing here imports the frozen org feature.
//
// A platform port since stage 3 (detailed-design-stage3.md, 6b): the work
// items feature reads it, and so do the Dashboard (a customer's repositories)
// and its realtime side (the customer of a change request's repository).

export interface OrgClient {
  id: string;
  name: string;
}

export interface OrgCustomer {
  id: string;
  clientId: string;
  name: string;
}

export interface OrgProject {
  version?: number;
  id: string;
  productId: string;
  name: string;
}

export interface OrgProduct {
  projectOnly?: true;
  id: string;
  customerId: string;
  name: string;
  projects: OrgProject[];
}

export interface OrgRepository {
  id: string;
  projectId: string;
  name: string;
  // The branch a change request is cut from (stage 2, chunk 4d: what intake reads).
  defaultBranch: string;
}

export type OrgPlaceKind = 'customer' | 'product' | 'project' | 'repository';
export interface LocatedRepository extends OrgRepository {
  customerId: string;
}
export interface VisibleOrgIds {
  customerIds: string[];
  projects: { id: string; customerId: string }[];
  repositoryIds: string[];
}
export interface IOrgDirectory {
  visibleIds(places: readonly GrantPlace[], customerId?: string): Promise<VisibleOrgIds>;
  placeOf(kind: OrgPlaceKind, id: string): Promise<Place | null>;
  repositoriesIn(places: readonly GrantPlace[], customerId?: string): Promise<LocatedRepository[]>;
  clients(places?: readonly GrantPlace[]): Promise<OrgClient[]>;
  customers(clientId: string, places?: readonly GrantPlace[]): Promise<OrgCustomer[]>;
  // One active customer, with its client; null for one it does not know (stage 4, 11: a
  // system names only its customer, and its client is derived from it).
  customer(customerId: string): Promise<OrgCustomer | null>;
  // The customer's products, each with its projects.
  products(customerId: string, places?: readonly GrantPlace[]): Promise<OrgProduct[]>;
  // The repositories of these projects.
  repositories(
    projectIds: readonly string[],
    places?: readonly GrantPlace[],
  ): Promise<OrgRepository[]>;
  // The repositories of the customer's projects, in one call: what `products`
  // then `repositories` give.
  repositoriesOfCustomer(
    customerId: string,
    places?: readonly GrantPlace[],
  ): Promise<OrgRepository[]>;
  // The ids of every repository the customer owns — or, given a product of
  // it, that product owns — active or not, by name. Like
  // `customerOfRepository` it names ownership, not what can still be chosen:
  // the change requests of a deactivated repository are still the customer's.
  // A product that is not the customer's owns none of its repositories: `[]`.
  repositoryIdsOf(
    customerId: string | undefined,
    productId?: string,
    places?: readonly GrantPlace[],
  ): Promise<string[]>;
  // The customer a repository's project's product belongs to; null for a
  // repository it does not know. It may answer from a cache up to 60 s old:
  // org writes are in the frozen org feature, which tells nobody, so a
  // repository moved to another customer moves its work within a minute.
  customerOfRepository(repositoryId: string): Promise<string | null>;
}

let _impl: IOrgDirectory | undefined;

export function registerOrgDirectory(impl: IOrgDirectory): void {
  _impl = impl;
}

export function getOrgDirectory(): IOrgDirectory {
  if (!_impl) {
    throw new Error('IOrgDirectory not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetOrgDirectory(): void {
  _impl = undefined;
}
