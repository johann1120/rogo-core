// Capabilities in memory, kept to what Postgres keeps: a name once per customer, a functional
// area in one capability at most.

import { randomUUID } from 'node:crypto';

import { CapabilityRefusedError } from '../../errors.js';
import type {
  CapabilityWrite,
  ICapabilityStore,
  StoredCapability,
} from '../CapabilityStore.port.js';

export class FakeCapabilityStore implements ICapabilityStore {
  readonly rows = new Map<string, StoredCapability>();

  async list(customerId: string): Promise<StoredCapability[]> {
    return [...this.rows.values()]
      .filter((c) => c.customerId === customerId)
      .toSorted((a, b) => a.name.localeCompare(b.name))
      .map((c) => structuredClone(c));
  }

  async get(customerId: string, id: string): Promise<StoredCapability | null> {
    const row = this.rows.get(id);
    return row?.customerId === customerId ? structuredClone(row) : null;
  }

  async create(write: CapabilityWrite, by: string): Promise<StoredCapability> {
    this.refuse(write, null);
    const stored: StoredCapability = {
      id: randomUUID(),
      ...structuredClone(write),
      createdBy: by,
      updatedAt: new Date(),
    };
    this.rows.set(stored.id, stored);
    return structuredClone(stored);
  }

  async update(id: string, write: CapabilityWrite): Promise<StoredCapability> {
    const current = this.rows.get(id);
    if (current === undefined)
      throw new CapabilityRefusedError('NOT_FOUND', `Capability ${id} not found`);
    this.refuse(write, id);
    const stored: StoredCapability = {
      ...current,
      ...structuredClone(write),
      updatedAt: new Date(),
    };
    this.rows.set(id, stored);
    return structuredClone(stored);
  }

  async delete(customerId: string, id: string): Promise<void> {
    if (this.rows.get(id)?.customerId !== customerId) {
      throw new CapabilityRefusedError('NOT_FOUND', `Capability ${id} not found`);
    }
    this.rows.delete(id);
  }

  private refuse(write: CapabilityWrite, self: string | null): void {
    const others = [...this.rows.values()].filter((c) => c.id !== self);
    if (others.some((c) => c.customerId === write.customerId && c.name === write.name)) {
      throw new CapabilityRefusedError(
        'NAME_TAKEN',
        `A capability is called ${write.name} already.`,
      );
    }
    const taken = write.members.filter((m) =>
      others.some((c) =>
        c.members.some(
          (o) => o.repositoryId === m.repositoryId && o.functionalAreaId === m.functionalAreaId,
        ),
      ),
    );
    if (taken.length > 0) {
      throw new CapabilityRefusedError(
        'IN_ANOTHER_CAPABILITY',
        'A member is in another capability.',
        {
          members: taken,
        },
      );
    }
  }
}
