// The native product facts a plan is checked against. Work scope and hierarchy come from their
// existing read owners; the digest also fences publication scope, N and every retained version.

import type { PlanContext } from '@rogo/api-schemas';
import type { IOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import type {
  RepositoryAreasRead,
  RepositoryFunctionalAreas,
} from '../../../work-tracking/core/ports/RepositoryFunctionalAreas.port.js';
import type { AreaSynchronizationService } from '../areas/AreaSynchronizationService.js';
import type { IAreaStore } from '../ports/AreaStore.port.js';
import type { IDescriptionStore } from '../ports/DescriptionStore.port.js';
import { areaPaths, matchProductWork } from '../subjects/area-read-model.js';
import { ProductError } from '../subjects/errors.js';
import type { ProductReadService } from '../subjects/ProductReadService.js';

const OPEN: ReadonlySet<string> = new Set(['todo', 'in_progress']);
const NO_MAP: RepositoryAreasRead = {
  status: 'none',
  headSha: null,
  messages: ['Rogo holds no code map for this repository.'],
  areas: [],
};
export interface PlanContextDeps {
  readonly org: IOrgDirectory;
  readonly areas: IAreaStore;
  readonly descriptions: IDescriptionStore;
  readonly functionalAreas: () => RepositoryFunctionalAreas;
  readonly synchronization: Pick<AreaSynchronizationService, 'choices'>;
  readonly reads: Pick<ProductReadService, 'workInProduct'>;
}
export class PlanContextReader {
  constructor(private readonly deps: PlanContextDeps) {}
  private async placeOf(customerId: string, repositoryId: string, viewer: Viewer) {
    const repositories = await this.deps.org.repositoriesOfCustomer(customerId);
    const repository = repositories.find((row) => row.id === repositoryId);
    if (repository === undefined) throw new ProductError('NOT_FOUND', 'Repository not found');
    const [customer, products] = await Promise.all([
      this.deps.org.customer(customerId),
      this.deps.org.products(customerId, viewer.restrictedTo()),
    ]);
    const product = products.find((row) =>
      row.projects.some((project) => project.id === repository.projectId),
    );
    const project = product?.projects.find((row) => row.id === repository.projectId);
    if (customer === null || product === undefined || project === undefined)
      throw new ProductError('NOT_FOUND', 'The repository has no project of the customer');
    return { customer, repository, product, project };
  }
  async requireScope(customerId: string, repositoryId: string, viewer: Viewer): Promise<void> {
    await this.placeOf(customerId, repositoryId, viewer);
  }
  async read(customerId: string, repositoryId: string, viewer: Viewer): Promise<PlanContext> {
    const { customer, repository, product, project } = await this.placeOf(
      customerId,
      repositoryId,
      viewer,
    );
    const [areas, work, map, synchronization] = await Promise.all([
      this.deps.areas.ofProduct(customerId, product.id),
      this.deps.reads.workInProduct(customerId, product.id, viewer),
      this.deps.functionalAreas().of(repositoryId),
      this.deps.synchronization.choices(customerId, product.id),
    ]);
    const paths = areaPaths(areas);
    const descriptions = await Promise.all(
      areas.map((area) => this.deps.descriptions.get(customerId, { kind: 'area', id: area.id })),
    );
    const open = work.filter((row) => OPEN.has(row.item.status));
    const productWorkItems = open
      .map((row) => ({
        id: row.item.id,
        displayNumber: row.item.displayNumber,
        title: row.item.title,
        kind: row.item.kind,
        status: row.item.status,
        areaIds: row.link?.areaIds ?? [],
      }))
      .toSorted((a, b) => a.id.localeCompare(b.id));
    const read = map ?? NO_MAP;
    const context: Omit<PlanContext, 'digest'> = {
      formatVersion: 2,
      customerId,
      clientId: customer.clientId,
      repository: { id: repository.id, name: repository.name },
      product: { id: product.id, name: product.name },
      project: { id: project.id, name: project.name },
      productAreas: areas
        .filter((area) => area.archivedAt === null)
        .map((area) => ({
          id: area.id,
          title: area.title,
          parentId: area.parentId,
          path: paths.get(area.id)?.path ?? [],
          description: descriptions.find((row) => row?.subject.id === area.id)?.body ?? null,
          openWorkItems: matchProductWork(open, paths, area.id).map(({ item }) => ({
            id: item.id,
            displayNumber: item.displayNumber,
            title: item.title,
            kind: item.kind,
            status: item.status,
          })),
        }))
        .toSorted((a, b) => a.id.localeCompare(b.id)),
      productWorkItems,
      functionalAreas: read.areas.map((area) => ({ ...area })),
      codeMap: { status: read.status, headSha: read.headSha, messages: [...read.messages] },
      synchronization: {
        enforcedDepth: synchronization.enforcedDepth,
        repositoryIds: synchronization.repositoryIds,
        mappings: synchronization.mappings,
        repositoryMaps: synchronization.repositories.map((repository) => ({
          repositoryId: repository.id,
          name: repository.name,
          map:
            repository.map === null
              ? null
              : {
                  ...repository.map,
                  messages: [...repository.map.messages],
                  areas: repository.map.areas.map((area) => ({ ...area })),
                },
        })),
      },
    };
    const versions = {
      areas: areas
        .map((area) => ({
          id: area.id,
          version: area.version,
          revision: descriptions.find((row) => row?.subject.id === area.id)?.revision ?? 0,
        }))
        .toSorted((a, b) => a.id.localeCompare(b.id)),
      work: work
        .map((row) => ({
          id: row.item.id,
          version: row.link?.version ?? 0,
          updatedAt: row.item.updatedAt,
        }))
        .toSorted((a, b) => a.id.localeCompare(b.id)),
    };
    return { ...context, digest: `sha256:${sha256(canonicalJson({ context, versions }))}` };
  }
}
