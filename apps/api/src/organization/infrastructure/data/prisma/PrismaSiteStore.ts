import { Prisma, type PrismaClient } from '@prisma/client';
import {
  type Site,
  type SiteInput,
  type SiteStore,
  SiteStoreError,
  validateSite,
} from '../../../core/ports/SiteStore.port.js';

const fields = {
  id: true,
  customerId: true,
  name: true,
  link: true,
  accessTeam: true,
  accessAudience: true,
  certificate: true,
} as const;

function conflict(error: unknown, code: string) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;
}

export class PrismaSiteStore implements SiteStore {
  constructor(private readonly db: PrismaClient) {}

  async add(input: SiteInput): Promise<Site> {
    const data = validateSite(input);
    try {
      return await this.db.site.create({ data, select: fields });
    } catch (error) {
      if (conflict(error, 'P2002')) throw new SiteStoreError('DUPLICATE_SITE');
      if (conflict(error, 'P2003')) throw new SiteStoreError('UNKNOWN_CUSTOMER');
      throw error;
    }
  }

  byId(id: string): Promise<Site | null> {
    return this.db.site.findFirst({ where: { id, removedAt: null }, select: fields });
  }

  byCertificate(certificate: string): Promise<Site | null> {
    return this.db.site.findFirst({ where: { certificate, removedAt: null }, select: fields });
  }

  ofCustomers(customerIds: readonly string[]): Promise<Site[]> {
    return this.db.site.findMany({
      where: { customerId: { in: [...customerIds] }, removedAt: null },
      select: fields,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }

  async remove(id: string): Promise<Site | null> {
    try {
      return await this.db.site.update({
        where: { id, removedAt: null },
        data: { removedAt: new Date() },
        select: fields,
      });
    } catch (error) {
      if (conflict(error, 'P2025')) return null;
      throw error;
    }
  }
}
