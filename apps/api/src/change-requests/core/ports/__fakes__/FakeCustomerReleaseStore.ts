import { randomUUID } from 'node:crypto';
import type {
  CustomerRelease,
  CustomerReleaseInput,
  CustomerReleaseRecorded,
  ICustomerReleaseStore,
} from '../CustomerReleaseStore.port.js';

export class FakeCustomerReleaseStore implements ICustomerReleaseStore {
  private readonly rows: CustomerRelease[] = [];

  record(input: CustomerReleaseInput): Promise<CustomerReleaseRecorded> {
    const existing = this.rows.find(
      (row) => row.repositoryId === input.repositoryId && row.commit === input.commit,
    );
    if (existing) return Promise.resolve({ release: { ...existing }, repeated: true });
    const release = { id: randomUUID(), ...input, at: new Date(input.at) };
    this.rows.push(release);
    return Promise.resolve({ release: { ...release }, repeated: false });
  }

  ofRepositories(repositoryIds: readonly string[]): Promise<CustomerRelease[]> {
    return Promise.resolve(
      this.rows
        .filter((row) => repositoryIds.includes(row.repositoryId))
        .toSorted((a, b) => a.at.getTime() - b.at.getTime() || a.id.localeCompare(b.id))
        .map((row) => ({ ...row })),
    );
  }
}
