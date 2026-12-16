import { canonicalJson } from '../../../shared/core/domain/content-digest.js';
import { DomainError } from '../../../shared/core/domain/errors.js';
import type { WorkItem } from './types.js';

export interface WorkItemCreateOperation {
  opId: string;
  payloadDigest: string;
}
export class WorkItemOperationMismatch extends DomainError {
  readonly code = 'OP_MISMATCH';
  constructor() {
    super('Operation id was used with another work item create');
  }
}
type Snapshot = Omit<WorkItem, 'createdAt' | 'updatedAt' | 'reopenedAt'> & {
  createdAt: string;
  updatedAt: string;
  reopenedAt?: string;
};
export function workItemCreateSnapshot(item: WorkItem): Snapshot {
  return JSON.parse(canonicalJson(item)) as Snapshot;
}
export function workItemFromCreateSnapshot(value: unknown): WorkItem {
  const snapshot = value as Snapshot;
  return {
    ...snapshot,
    createdAt: new Date(snapshot.createdAt),
    updatedAt: new Date(snapshot.updatedAt),
    ...(snapshot.reopenedAt === undefined ? {} : { reopenedAt: new Date(snapshot.reopenedAt) }),
  } as WorkItem;
}
