import type { PrismaClient } from '@prisma/client';

import type { Activity, ListOpts, Page } from '../../../../shared/core/domain/types.js';
import { materialise, resolveLimit } from '../../../../shared/infrastructure/data/prisma/cursor.js';
import { mapActivity } from '../../../../shared/infrastructure/data/prisma/mappers.js';
import type { IActivityCatalog } from '../../../core/ports/ActivityCatalog.port.js';

export class PrismaActivityCatalog implements IActivityCatalog {
  constructor(private readonly prisma: PrismaClient) {}

  async list(opts: ListOpts = {}): Promise<Page<Activity>> {
    // Pagination cursor uses activityType (the PK). For the 33-row seed this
    // is a single page in practice.
    const limit = resolveLimit(opts);
    const rows = await this.prisma.activity.findMany({
      take: limit + 1,
      orderBy: { activityType: 'asc' },
      ...(opts.cursor !== undefined && {
        skip: 1,
        cursor: { activityType: opts.cursor },
      }),
    });
    return materialise(rows, limit, 'activityType', mapActivity);
  }

  async findByType(activityType: string): Promise<Activity | null> {
    const row = await this.prisma.activity.findUnique({ where: { activityType } });
    return row ? mapActivity(row) : null;
  }
}
