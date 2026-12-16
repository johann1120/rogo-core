// Capabilities in Postgres, schema `dispatch`
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 10). A capability and its members are
// written in one transaction; the unique keys (a name per customer, a functional area in one
// capability) answer a race the service's check did not see.

import type { PrismaClient } from '@prisma/client';

import { CapabilityRefusedError } from '../../../../core/capabilities/errors.js';
import type {
  CapabilityWrite,
  ICapabilityStore,
  StoredCapability,
} from '../../../../core/capabilities/ports/CapabilityStore.port.js';

const INCLUDE = {
  members: {
    orderBy: [{ repositoryId: 'asc' as const }, { functionalAreaId: 'asc' as const }],
  },
};

function storedOf(row: {
  id: string;
  customerId: string;
  name: string;
  purpose: string | null;
  createdBy: string | null;
  updatedAt: Date;
  members: { repositoryId: string; functionalAreaId: string }[];
}): StoredCapability {
  return {
    id: row.id,
    customerId: row.customerId,
    name: row.name,
    purpose: row.purpose,
    members: row.members.map((m) => ({
      repositoryId: m.repositoryId,
      functionalAreaId: m.functionalAreaId,
    })),
    createdBy: row.createdBy,
    updatedAt: row.updatedAt,
  };
}

function refusalOf(error: unknown, write: CapabilityWrite): unknown {
  const meta = (error as { code?: unknown; meta?: { target?: unknown } } | null) ?? null;
  if (meta?.code !== 'P2002') return error;
  const target = JSON.stringify(meta.meta?.target ?? '');
  return target.includes('name')
    ? new CapabilityRefusedError('NAME_TAKEN', `A capability is called ${write.name} already.`)
    : new CapabilityRefusedError('IN_ANOTHER_CAPABILITY', 'A member is in another capability.');
}

export class PrismaCapabilityStore implements ICapabilityStore {
  constructor(private readonly prisma: PrismaClient) {}

  async list(customerId: string): Promise<StoredCapability[]> {
    const rows = await this.prisma.capability.findMany({
      where: { customerId },
      include: INCLUDE,
      orderBy: { name: 'asc' },
    });
    return rows.map((row) => storedOf(row));
  }

  async get(customerId: string, id: string): Promise<StoredCapability | null> {
    const row = await this.prisma.capability.findFirst({
      where: { id, customerId },
      include: INCLUDE,
    });
    return row === null ? null : storedOf(row);
  }

  async create(write: CapabilityWrite, by: string): Promise<StoredCapability> {
    try {
      const row = await this.prisma.capability.create({
        data: {
          customerId: write.customerId,
          name: write.name,
          purpose: write.purpose,
          createdBy: by,
          members: { create: write.members.map((m) => ({ ...m })) },
        },
        include: INCLUDE,
      });
      return storedOf(row);
    } catch (error) {
      throw refusalOf(error, write);
    }
  }

  async update(id: string, write: CapabilityWrite): Promise<StoredCapability> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.capabilityMember.deleteMany({ where: { capabilityId: id } });
        const row = await tx.capability.update({
          where: { id },
          data: {
            name: write.name,
            purpose: write.purpose,
            members: { create: write.members.map((m) => ({ ...m })) },
          },
          include: INCLUDE,
        });
        return storedOf(row);
      });
    } catch (error) {
      throw refusalOf(error, write);
    }
  }

  async delete(customerId: string, id: string): Promise<void> {
    const { count } = await this.prisma.capability.deleteMany({ where: { id, customerId } });
    if (count === 0) throw new CapabilityRefusedError('NOT_FOUND', `Capability ${id} not found`);
  }
}
