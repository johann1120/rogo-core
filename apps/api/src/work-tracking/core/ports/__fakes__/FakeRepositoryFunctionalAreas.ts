// The published functional area read in memory: a repository's read as a spec sets it.

import type {
  RepositoryAreasRead,
  RepositoryFunctionalAreas,
} from '../RepositoryFunctionalAreas.port.js';

export class FakeRepositoryFunctionalAreas implements RepositoryFunctionalAreas {
  private readonly reads = new Map<string, RepositoryAreasRead>();

  set(repositoryId: string, read: RepositoryAreasRead): this {
    this.reads.set(repositoryId, structuredClone(read));
    return this;
  }

  // A repository with a readable map of these areas.
  withAreas(repositoryId: string, ids: readonly string[], headSha = 'abc123'): this {
    return this.set(repositoryId, {
      status: 'ok',
      headSha,
      messages: [],
      areas: ids.map((id) => ({ id, name: id, purpose: `The ${id} area.`, parent: null })),
    });
  }

  of(repositoryId: string): Promise<RepositoryAreasRead | null> {
    const read = this.reads.get(repositoryId);
    return Promise.resolve(read === undefined ? null : structuredClone(read));
  }
}
