// The systems that may call, in Postgres, schema `organization`
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 11). The client id's unique index
// is what refuses a second system for one client, whatever raced.

import type { PrismaClient } from '@prisma/client';

import { ClientIdTakenError, SystemNotFoundError } from '../../../../core/identity/errors.js';
import type {
  ISystemStore,
  StoredSystem,
  SystemChange,
  SystemWrite,
} from '../../../../core/identity/ports/SystemStore.port.js';

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
  );
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2025'
  );
}

const LISTED = [{ builtIn: 'desc' }, { name: 'asc' }] as const;

export class PrismaSystemStore implements ISystemStore {
  constructor(private readonly prisma: PrismaClient) {}

  async list(): Promise<StoredSystem[]> {
    return this.prisma.system.findMany({ orderBy: [...LISTED] });
  }

  async byIds(ids: readonly string[]): Promise<StoredSystem[]> {
    if (ids.length === 0) return [];
    return this.prisma.system.findMany({ where: { id: { in: [...ids] } } });
  }

  async byClientId(clientId: string): Promise<StoredSystem | null> {
    return this.prisma.system.findUnique({ where: { auth0ClientId: clientId } });
  }

  async add(write: SystemWrite): Promise<StoredSystem> {
    try {
      return await this.prisma.system.create({ data: write });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ClientIdTakenError(write.auth0ClientId);
      throw error;
    }
  }

  async update(id: string, change: SystemChange): Promise<StoredSystem> {
    try {
      return await this.prisma.system.update({ where: { id }, data: change });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ClientIdTakenError(change.auth0ClientId ?? '');
      if (isNotFound(error)) throw new SystemNotFoundError(id);
      throw error;
    }
  }
}
