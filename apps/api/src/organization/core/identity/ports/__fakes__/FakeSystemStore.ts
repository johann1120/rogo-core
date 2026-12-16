// The systems in memory, kept to what Postgres keeps: one system per client id, Rogo's own
// first, then by name, and a proposals customer only on a System of none.

import { randomUUID } from 'node:crypto';

import { ClientIdTakenError, SystemNotFoundError } from '../../errors.js';
import type { ISystemStore, StoredSystem, SystemChange, SystemWrite } from '../SystemStore.port.js';

function listed(a: StoredSystem, b: StoredSystem): number {
  return Number(b.builtIn) - Number(a.builtIn) || a.name.localeCompare(b.name);
}

export class FakeSystemStore implements ISystemStore {
  readonly systems = new Map<string, StoredSystem>();

  async list(): Promise<StoredSystem[]> {
    return [...this.systems.values()].toSorted(listed).map((system) => ({ ...system }));
  }

  async byIds(ids: readonly string[]): Promise<StoredSystem[]> {
    return ids.flatMap((id) => {
      const system = this.systems.get(id);
      return system === undefined ? [] : [{ ...system }];
    });
  }

  async byClientId(clientId: string): Promise<StoredSystem | null> {
    const system = [...this.systems.values()].find((s) => s.auth0ClientId === clientId);
    return system === undefined ? null : { ...system };
  }

  async add(write: SystemWrite): Promise<StoredSystem> {
    this.refuseTaken(write.auth0ClientId, null);
    const system: StoredSystem = {
      id: randomUUID(),
      name: write.name,
      auth0ClientId: write.auth0ClientId,
      customerId: write.customerId,
      proposesForCustomerId: write.proposesForCustomerId ?? null,
      builtIn: false,
      active: true,
      createdBy: write.createdBy,
      createdAt: new Date(),
    };
    this.systems.set(system.id, system);
    return { ...system };
  }

  async update(id: string, change: SystemChange): Promise<StoredSystem> {
    const current = this.systems.get(id);
    if (current === undefined) throw new SystemNotFoundError(id);
    if (change.auth0ClientId !== undefined) this.refuseTaken(change.auth0ClientId, id);
    const updated: StoredSystem = {
      ...current,
      ...(change.name !== undefined && { name: change.name }),
      ...(change.auth0ClientId !== undefined && { auth0ClientId: change.auth0ClientId }),
      ...(change.customerId !== undefined && { customerId: change.customerId }),
      ...(change.proposesForCustomerId !== undefined && {
        proposesForCustomerId: change.proposesForCustomerId,
      }),
      ...(change.active !== undefined && { active: change.active }),
    };
    // systems_proposals_customer: only an operations System names a proposals customer.
    if (updated.customerId !== null && updated.proposesForCustomerId !== null) {
      throw new Error('violates check constraint "systems_proposals_customer"');
    }
    this.systems.set(id, updated);
    return { ...updated };
  }

  // A test's own row: Rogo's own, or one a spec wants inactive from the start. A row written
  // before proposals customers existed has none.
  put(system: Omit<StoredSystem, 'proposesForCustomerId'> & Partial<StoredSystem>): StoredSystem {
    const row: StoredSystem = {
      ...system,
      proposesForCustomerId: system.proposesForCustomerId ?? null,
    };
    this.systems.set(row.id, { ...row });
    return row;
  }

  private refuseTaken(clientId: string, self: string | null): void {
    const taken = [...this.systems.values()].some(
      (s) => s.auth0ClientId === clientId && s.id !== self,
    );
    if (taken) throw new ClientIdTakenError(clientId);
  }
}
