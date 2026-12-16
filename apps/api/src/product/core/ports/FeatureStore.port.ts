import type { Feature, ProductWrite } from '../domain/types.js';

export interface FeatureCreate extends ProductWrite {
  productId: string;
  projectId: string;
  title: string;
  areaId?: string | undefined;
}
export interface FeatureUpdate extends ProductWrite {
  id: string;
  baseVersion: number;
  title?: string;
  areaId?: string | undefined;
  projectId?: string;
  productId?: string;
  archivedAt?: string | null;
}
export interface FeatureDelete extends ProductWrite {
  id: string;
  baseVersion: number;
}
export interface FeatureFilter {
  projectId?: string;
  productId?: string;
  includeArchived?: boolean;
}
export interface IFeatureStore {
  // Owner identity for the tool permission resolver; content reads remain customer-scoped.
  ownerOf(id: string): Promise<Pick<Feature, 'customerId' | 'productId' | 'projectId'> | null>;
  customerOf(id: string): Promise<string | null>;
  get(customerId: string, id: string): Promise<Feature | null>;
  list(customerId: string, filter?: FeatureFilter): Promise<Feature[]>;
  create(input: FeatureCreate): Promise<Feature>;
  update(input: FeatureUpdate): Promise<Feature>;
  // Atomically removes subject content and queues every owner unlink; refuses live work links.
  deleteFeature(input: FeatureDelete): Promise<{ id: string }>;
}
let implementation: IFeatureStore | undefined;
export function registerFeatureStore(port: IFeatureStore): void {
  implementation = port;
}
export function getFeatureStore(): IFeatureStore {
  if (!implementation) throw new Error('IFeatureStore not wired');
  return implementation;
}
export function resetFeatureStore(): void {
  implementation = undefined;
}
