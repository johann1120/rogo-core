import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { Area, Feature, Idea, ProductWrite } from '../domain/types.js';
export interface IdeaCreate extends ProductWrite {
  context?: unknown;
  productId: string;
  projectId: string;
  title: string;
}
export interface IdeaUpdate extends ProductWrite {
  id: string;
  baseVersion: number;
  title?: string;
  projectId?: string;
  productId?: string;
}
export interface IdeaCommand extends ProductWrite {
  id: string;
  baseVersion: number;
}
export interface IdeaFilter {
  projectId?: string;
  productId?: string;
  includeConverted?: boolean;
}
export interface IIdeaStore {
  // Owner identity for the tool permission resolver; content reads remain customer-scoped.
  ownerOf(id: string): Promise<Pick<Idea, 'customerId' | 'productId' | 'projectId'> | null>;
  customerOf(id: string): Promise<string | null>;
  get(customerId: string, id: string): Promise<Idea | null>;
  list(customerId: string, viewer: Viewer, filter?: IdeaFilter): Promise<Idea[]>;
  creatorsOf(customerId: string, ids: readonly string[]): Promise<Map<string, string>>;
  create(input: IdeaCreate): Promise<Idea>;
  update(input: IdeaUpdate): Promise<Idea>;
  deleteIdea(input: IdeaCommand): Promise<{ id: string }>;
  // One transaction moves all subject content, marks conversion and queues attachment relinking.
  convertIdea(input: IdeaCommand): Promise<Feature>;
  convertToArea(input: IdeaCommand & { parentId: string | null }): Promise<Area>;
}
let implementation: IIdeaStore | undefined;
export function registerIdeaStore(port: IIdeaStore): void {
  implementation = port;
}
export function getIdeaStore(): IIdeaStore {
  if (!implementation) throw new Error('IIdeaStore not wired');
  return implementation;
}
export function resetIdeaStore(): void {
  implementation = undefined;
}
