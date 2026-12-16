import type { Activity, ListOpts, Page } from '../../../shared/core/domain/types.js';

// Read-only: activity types are seeded (33 rows). No CRUD in MVP.
export interface IActivityCatalog {
  list(opts?: ListOpts): Promise<Page<Activity>>;
  findByType(activityType: string): Promise<Activity | null>;
}

let _impl: IActivityCatalog | undefined;

export function registerActivityCatalog(impl: IActivityCatalog): void {
  _impl = impl;
}

export function getActivityCatalog(): IActivityCatalog {
  if (!_impl) {
    throw new Error('IActivityCatalog not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetActivityCatalog(): void {
  _impl = undefined;
}
