import type { PrismaClient } from '@prisma/client';
import type {
  CustomerRelease,
  CustomerReleaseInput,
  CustomerReleaseRecorded,
  ICustomerReleaseStore,
} from '../../../core/ports/CustomerReleaseStore.port.js';

export class PrismaCustomerReleaseStore implements ICustomerReleaseStore {
  constructor(private readonly db: Pick<PrismaClient, 'customerRelease'>) {}

  async record(input: CustomerReleaseInput): Promise<CustomerReleaseRecorded> {
    const made = await this.db.customerRelease.createMany({
      data: [input],
      skipDuplicates: true,
    });
    const release = await this.db.customerRelease.findUniqueOrThrow({
      where: {
        repositoryId_commit: { repositoryId: input.repositoryId, commit: input.commit },
      },
    });
    return { release, repeated: made.count === 0 };
  }

  ofRepositories(repositoryIds: readonly string[]): Promise<CustomerRelease[]> {
    return this.db.customerRelease.findMany({
      where: { repositoryId: { in: [...repositoryIds] } },
      orderBy: [{ at: 'asc' }, { id: 'asc' }],
    });
  }
}
