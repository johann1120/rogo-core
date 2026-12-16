import type { Area, ProductWrite } from '../domain/types.js';
import type { ProductScope } from './AreaMappings.port.js';
import type { AreaCommand } from './AreaStore.port.js';

export interface AreaSyncCreate extends ProductWrite, ProductScope {
  title: string;
  parentId?: string | null | undefined;
  parentVersion?: number;
  mapping?: { repositoryId: string; functionalAreaId: string } | undefined;
  newFunctionalArea?:
    | { repositoryId: string; functionalAreaId?: string | undefined; purpose: string }
    | undefined;
  sourceIdea?: { id: string; baseVersion: number } | undefined;
}
export type AreaSyncCommand =
  | { kind: 'create'; input: AreaSyncCreate }
  | { kind: 'align'; input: AreaCommand & Pick<AreaSyncCreate, 'mapping' | 'newFunctionalArea'> }
  | { kind: 'rename'; input: AreaCommand & { title: string } }
  | { kind: 'reparent'; input: AreaCommand & { parentId: string | null } };
export interface AreaSyncOperation {
  customerId: string;
  opId: string;
  productId: string;
  command: AreaSyncCommand;
  digest: string;
  status: 'pending' | 'failed' | 'complete' | 'conflict';
  areaId: string | null;
  basis: Area | null;
  answer: Area | null;
  error: string | null;
  updatedAt: string;
}
// The coordinator owns commands; this store owns durable recovery and distributed ordering.
// exclusive uses a separate customer lock from area/content writes, allowing their existing
// transaction owners to be reused without nested acquisition of the same advisory lock.
export interface IAreaSynchronizationStore {
  exclusive<T>(customerId: string, action: () => Promise<T>): Promise<T>;
  reserve(productId: string, command: AreaSyncCommand, basis?: Area): Promise<AreaSyncOperation>;
  get(customerId: string, opId: string): Promise<AreaSyncOperation | null>;
  save(operation: AreaSyncOperation): Promise<void>;
  list(scope?: ProductScope): Promise<AreaSyncOperation[]>;
}
