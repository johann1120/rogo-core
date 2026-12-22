import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { FeatureLink, ProductWorkLink, ProductWrite } from '../domain/types.js';
export interface FeatureLinkWrite extends ProductWrite {
  context?: unknown;
  workItemId: string;
  featureId: string | null;
  baseVersion: number;
}
export interface ProductAreaLinkWrite extends ProductWrite {
  request?: { id: string; title: string; text: string };
  context?: unknown;
  workItemId: string;
  productId: string;
  projectId: string;
  areaIds: string[];
  baseVersion: number;
}
export interface RequestChange extends ProductWrite {
  productId: string;
  requestId: string;
  title: string;
  text: string;
  areaIds: string[];
  version: string;
}

export type EditMembers = (tx: unknown, links: ProductWorkLink[]) => Promise<void>;

export interface IFeatureLinkStore {
  editRequest(input: RequestChange, edit: EditMembers): Promise<string[]>;
  getAreas(customerId: string, workItemId: string): Promise<ProductWorkLink | null>;
  ofProduct(customerId: string, productId: string, viewer: Viewer): Promise<ProductWorkLink[]>;
  replaceAreas(input: ProductAreaLinkWrite): Promise<ProductWorkLink>;
  dropMissingAreas(customerId: string, workItemId: string): Promise<void>;

  get(customerId: string, workItemId: string): Promise<FeatureLink | null>;
  ofFeature(customerId: string, featureId: string): Promise<FeatureLink[]>;
  all(customerId: string): Promise<FeatureLink[]>;
  set(input: FeatureLinkWrite): Promise<FeatureLink>;
  // Read-repair of a deleted work item: retains the monotonic version tombstone.
  dropMissing(customerId: string, workItemId: string): Promise<void>;
}
let implementation: IFeatureLinkStore | undefined;
export function registerFeatureLinkStore(port: IFeatureLinkStore): void {
  implementation = port;
}
export function getFeatureLinkStore(): IFeatureLinkStore {
  if (!implementation) throw new Error('IFeatureLinkStore not wired');
  return implementation;
}
export function resetFeatureLinkStore(): void {
  implementation = undefined;
}
