import type { IActivityCatalog } from '../../../../change-requests/core/ports/ActivityCatalog.port.js';
import type { Activity, ListOpts, Page } from '../../domain/types.js';

import { type InMemoryStore, paginateActivities } from './store.js';

export class FakeActivityCatalog implements IActivityCatalog {
  constructor(private readonly store: InMemoryStore) {}

  async list(opts?: ListOpts): Promise<Page<Activity>> {
    return paginateActivities([...this.store.activities.values()], opts);
  }

  async findByType(activityType: string): Promise<Activity | null> {
    return this.store.activities.get(activityType) ?? null;
  }
}
