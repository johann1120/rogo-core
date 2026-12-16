import type { Prisma, PrismaClient } from '@prisma/client';
import type {
  SiteSettingAt,
  SiteSettingsStore,
  SiteSettingValue,
} from '../../../core/ports/SiteSettingsStore.port.js';

export class PrismaSiteSettingsStore implements SiteSettingsStore {
  constructor(private readonly db: Pick<PrismaClient, 'siteSetting'>) {}

  async get(at: SiteSettingAt): Promise<SiteSettingValue | null> {
    const row = await this.db.siteSetting.findUnique({
      where: { personId_scope_key: at },
      select: { value: true },
    });
    const value = row?.value;
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  }

  async put(at: SiteSettingAt, value: SiteSettingValue): Promise<void> {
    const stored = value as Prisma.InputJsonObject;
    await this.db.siteSetting.upsert({
      where: { personId_scope_key: at },
      create: { ...at, value: stored },
      update: { value: stored },
    });
  }
}
