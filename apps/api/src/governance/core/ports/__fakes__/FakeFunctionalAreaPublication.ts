import { functionalAreaListSchema } from '@rogo/api-schemas';
import type { RepositoryAreasRead } from '../../../../work-tracking/core/ports/RepositoryFunctionalAreas.port.js';
import { publicationProposal } from '../../code-map-driven-governance/functional-area-publication.js';
import { listProblems } from '../../code-map-driven-governance/promote-map.js';
import type {
  FunctionalAreaPublicationInput,
  FunctionalAreaPublicationResult,
  IFunctionalAreaPublication,
} from '../FunctionalAreaPublication.port.js';
import type { PublishedCodeMapRefresh } from '../PublishedCodeMapRefresh.port.js';

// The fake publishes into the same read port the coordinator subsequently verifies.
export class FakeFunctionalAreaPublication implements IFunctionalAreaPublication {
  readonly calls: FunctionalAreaPublicationInput[] = [];
  readonly failures: Error[] = [];
  pending = false;
  constructor(
    private readonly maps: {
      of(repositoryId: string): Promise<RepositoryAreasRead | null>;
      set(repositoryId: string, read: RepositoryAreasRead): unknown;
    },
    private readonly events?: PublishedCodeMapRefresh,
  ) {}
  async publish(input: FunctionalAreaPublicationInput): Promise<FunctionalAreaPublicationResult> {
    publicationProposal(input);
    this.calls.push(structuredClone(input));
    const failure = this.failures.shift();
    if (failure !== undefined) throw failure;
    if (this.pending) return { status: 'pending', message: 'Repository publication pending' };
    const map = await this.maps.of(input.repositoryId);
    if (map === null || (map.status !== 'ok' && map.status !== 'none'))
      throw new Error('Code map unavailable');
    const existing = map.areas.find((row) => row.id === input.definition.id);
    if (
      input.kind === 'create' &&
      existing !== undefined &&
      (existing.name !== input.definition.name ||
        existing.parent !== input.definition.parent ||
        existing.purpose !== input.definition.purpose)
    )
      throw new Error('Functional area id already exists with another definition');
    if (input.kind === 'amend' && existing === undefined)
      throw new Error('Functional area disappeared');
    if (
      existing?.name === input.definition.name &&
      existing.parent === input.definition.parent &&
      existing.purpose === input.definition.purpose &&
      map.headSha !== null
    )
      return {
        status: 'published',
        revision: map.headSha,
        definition: structuredClone(input.definition),
      };
    const areas = map.areas.filter((row) => row.id !== input.definition.id);
    areas.push(input.definition);
    const problems = listProblems(
      functionalAreaListSchema.parse({
        functionalAreas: areas.map((row) => ({ ...row, parent: row.parent ?? undefined })),
        hubs: [],
      }),
    );
    if (problems.length > 0) throw new Error(problems.join('; '));
    const revision = `published-${String(this.calls.length)}`;
    this.maps.set(input.repositoryId, { status: 'ok', messages: [], headSha: revision, areas });
    await this.events?.published(input.repositoryId);
    return { status: 'published', revision, definition: structuredClone(input.definition) };
  }
}
