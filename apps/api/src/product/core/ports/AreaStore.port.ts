import type { Area, ProductWrite } from '../domain/types.js';
export interface AreaCreate extends ProductWrite {
  productId?: string;
  projectId?: string;
  parentId?: string | null;
  parentVersion?: number;
  title: string;
}
export interface AreaCommand extends ProductWrite {
  id: string;
  baseVersion: number;
}
export interface IAreaStore {
  // Unscoped identity lookup used only by the shared permission resolver.
  ownerOf(id: string): Promise<Pick<Area, 'customerId' | 'productId' | 'projectId'> | null>;
  customerOf(id: string): Promise<string | null>;
  get(customerId: string, id: string): Promise<Area | null>;
  ofProduct(customerId: string, productId: string): Promise<Area[]>;
  // Temporary project projection for feature-shaped clients.
  list(customerId: string, projectId: string): Promise<Area[]>;
  create(input: AreaCreate, enforcedDepth?: number): Promise<Area>;
  rename(input: AreaCommand & { title: string }): Promise<Area>;
  reparent(input: AreaCommand & { parentId: string | null }): Promise<Area>;
  archive(input: AreaCommand & { archived: boolean }): Promise<Area>;
  delete(input: AreaCommand): Promise<{ id: string }>;
}
let implementation: IAreaStore | undefined;
export function registerAreaStore(port: IAreaStore): void {
  implementation = port;
}
export function getAreaStore(): IAreaStore {
  if (!implementation) throw new Error('IAreaStore not wired');
  return implementation;
}
export function resetAreaStore(): void {
  implementation = undefined;
}
