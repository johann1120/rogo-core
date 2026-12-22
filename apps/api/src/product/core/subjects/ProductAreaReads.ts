import type {
  InFlightItem,
  ProductAreaNode,
  ProductAreaWorkSummary,
  ProductSubjectPage,
  ProductTree,
  WorkItem,
} from '@rogo/api-schemas';
import type { Logger } from 'pino';
import type {
  IOrgDirectory,
  OrgProduct,
} from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type {
  Attachments,
  LinkedAttachmentFile,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import type { WorkItemReader } from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import { FeatureActivity } from '../activity/FeatureActivity.js';
import type { AreaSynchronizationService } from '../areas/AreaSynchronizationService.js';
import { mappingPreview } from '../areas/mapping-rules.js';
import type { Area } from '../domain/types.js';
import type { IAreaStore } from '../ports/AreaStore.port.js';
import type { AreaSyncOperation } from '../ports/AreaSynchronizationStore.port.js';
import type { IFeatureLinkStore } from '../ports/FeatureLinkStore.port.js';
import type { INoteStore } from '../ports/NoteStore.port.js';
import {
  areaPaths,
  matchProductWork,
  type ProductReadWork,
  productWorkRollup,
} from './area-read-model.js';
import { ProductError } from './errors.js';

export interface ProductAreaReadsDeps {
  org: IOrgDirectory;
  areas: IAreaStore;
  links: IFeatureLinkStore;
  notes: INoteStore;
  attachments: Attachments;
  workItems: WorkItemReader;
  synchronization: Pick<AreaSynchronizationService, 'choices' | 'status'>;
  logger: Pick<Logger, 'warn'>;
}
type SyncChoices = Awaited<ReturnType<AreaSynchronizationService['choices']>>;
interface SyncRead {
  choices: SyncChoices | null;
  operations: AreaSyncOperation[];
  error: string | null;
}
// The one place an area's repository is decided: its own mapping, else its nearest mapped
// ancestor's. The project is the repository's; the web only groups by it.
export function areaRepository(
  area: Area,
  byId: ReadonlyMap<string, Area>,
  choices: SyncChoices | null,
): ProductAreaNode['repository'] {
  if (choices === null) return null;
  const seen = new Set<string>();
  let current: Area | undefined = area;
  while (current !== undefined && !seen.has(current.id)) {
    const id = current.id;
    seen.add(id);
    const mapping = choices.mappings.find((row) => row.areaId === id);
    if (mapping !== undefined) {
      const repository = choices.eligibleRepositories.find(
        (row) => row.id === mapping.repositoryId,
      );
      return repository === undefined
        ? null
        : { id: repository.id, name: repository.name, projectId: repository.projectId };
    }
    current = current.parentId === null ? undefined : byId.get(current.parentId);
  }
  return null;
}
function syncStatus(
  operations: readonly AreaSyncOperation[],
  hasMapping: boolean,
  conflict: boolean,
): ProductAreaNode['synchronization']['status'] {
  for (const status of ['conflict', 'failed', 'pending'] as const)
    if (operations.some((op) => op.status === status)) return status;
  if (conflict) return 'conflict';
  return hasMapping ? 'synced' : 'custom';
}
function mappingInvalid(area: Area, enforced: boolean, choices: SyncChoices | null): boolean {
  const mapped = choices?.mappings.filter((row) => row.areaId === area.id) ?? [];
  return mapped.some((mapping) => {
    const repository = choices?.repositories.find((row) => row.id === mapping.repositoryId);
    const definition = repository?.map?.areas.find((row) => row.id === mapping.functionalAreaId);
    if (repository?.map?.status !== 'ok' || definition === undefined) return true;
    if (!enforced) return false;
    const parent =
      area.parentId === null
        ? null
        : choices?.mappings.find(
            (row) => row.areaId === area.parentId && row.repositoryId === mapping.repositoryId,
          )?.functionalAreaId;
    return definition.name !== area.title || definition.parent !== parent;
  });
}
const PAGE_SIZE = 100;
export class ProductAreaReads {
  constructor(private readonly deps: ProductAreaReadsDeps) {}
  async workInProduct(customerId: string, productId: string, viewer: Viewer) {
    const products = await this.deps.org.products(customerId, viewer.restrictedTo());
    const product = products.find((row) => row.id === productId);
    if (product === undefined) throw new ProductError('NOT_FOUND', 'Product not found');
    return this.work(customerId, product, products, viewer);
  }
  async paths(customerId: string, productId: string, viewer: Viewer) {
    const products = await this.deps.org.products(customerId, viewer.restrictedTo());
    const product = products.find((row) => row.id === productId);
    const areas = await this.visibleAreas(customerId, productId, product);
    return areaPaths(areas);
  }
  private async visibleAreas(
    customerId: string,
    productId: string,
    product: OrgProduct | undefined,
  ) {
    if (!product) return [];
    if (!product.projectOnly) return this.deps.areas.ofProduct(customerId, productId);
    const rows = await Promise.all(
      product.projects.map((project) => this.deps.areas.list(customerId, project.id)),
    );
    return rows.flat();
  }
  async read(
    customerId: string,
    productId: string,
    flight: readonly InFlightItem[],
    viewer: Viewer,
    seen: Record<string, string> = {},
  ) {
    const products = await this.deps.org.products(customerId, viewer.restrictedTo());
    const product = products.find((row) => row.id === productId);
    if (product === undefined) throw new ProductError('NOT_FOUND', 'Product not found');
    const [areas, work, sync] = await Promise.all([
      this.visibleAreas(customerId, productId, product),
      this.work(customerId, product, products, viewer),
      product.projectOnly
        ? { choices: null, operations: [], error: null }
        : this.synchronization(customerId, productId),
    ]);
    const paths = areaPaths(areas);
    const byId = new Map(areas.map((area) => [area.id, area]));
    const selected = matchProductWork(work, paths);
    const rollup = productWorkRollup(selected, flight);
    const gaps =
      sync.choices === null
        ? []
        : mappingPreview(
            { customerId, productId },
            sync.choices.enforcedDepth,
            areas,
            sync.choices.mappings,
            sync.choices.repositoryIds,
          );
    const nodes = await Promise.all(
      areas.map(async (area): Promise<ProductAreaNode> => {
        const path = paths.get(area.id);
        if (path === undefined || area.productId === null)
          throw new ProductError('INVALID_PARENT', 'Product area path is missing');
        const matches = matchProductWork(work, paths, area.id);
        const summary = productWorkRollup(matches, flight);
        const subject = { kind: 'area' as const, id: area.id };
        const [notes, files] = await Promise.all([
          this.deps.notes.list(customerId, subject),
          this.files(customerId, area),
        ]);
        const fresh = FeatureActivity.newSince(notes, files, seen[`area:${area.id}`] ?? null);
        return {
          ...area,
          productId: area.productId,
          ...path,
          activity: summary.activity,
          workCount: summary.workCount,
          directWorkCount: matches.filter((row) => row.match === 'direct').length,
          searchText: [path.path.join(' / '), summary.searchText].join(' '),
          newNotes: fresh.notes,
          newFiles: fresh.files,
          synchronization: this.areaSync(
            area,
            path.depth,
            sync,
            gaps.some((gap) => gap.areaId === area.id),
          ),
          repository: areaRepository(area, byId, sync.choices),
        };
      }),
    );
    const projects = new Map(
      products.flatMap((row) => row.projects.map((project) => [project.id, project])),
    );
    const summaries: ProductAreaWorkSummary[] = selected.map((row) => ({
      id: row.item.id,
      kind: row.item.kind,
      displayNumber: row.item.displayNumber,
      title: row.item.title,
      status: row.item.status,
      updatedAt: row.item.updatedAt,
      projects: row.item.projectIds.map((id) => ({ id, name: projects.get(id)?.name ?? id })),
      productLink: row.link && {
        workItemId: row.link.workItemId,
        customerId: row.link.customerId,
        productId: row.link.productId,
        projectId: row.link.projectId,
        areaIds: row.link.areaIds,
        linkedAt: row.link.linkedAt,
        by: row.link.by,
        version: row.link.version,
      },
      linkVersion: row.link?.version ?? 0,
      directAreaIds: row.directAreaIds,
      matchedAreaIds: row.matchedAreaIds,
      match: row.match,
    }));
    const operations: ProductTree['areaOperations'] = sync.operations.flatMap((op) =>
      op.status === 'complete'
        ? []
        : [
            {
              opId: op.opId,
              areaId: op.areaId,
              status: op.status,
              error: op.error,
              title:
                op.command.kind === 'create'
                  ? op.command.input.title
                  : (op.answer?.title ?? op.basis?.title ?? 'Area synchronization'),
            },
          ],
    );
    return {
      areas: nodes,
      paths,
      work,
      workItems: summaries,
      uncategorized: summaries.filter((row) => row.match === 'uncategorized'),
      workCount: rollup.workCount,
      activity: rollup.activity,
      shippedWork: rollup.shippedWork,
      areaOperations: operations,
    };
  }
  subject(
    read: Awaited<ReturnType<ProductAreaReads['read']>>,
    flight: readonly InFlightItem[],
    areaId?: string,
  ) {
    const work = matchProductWork(read.work, read.paths, areaId);
    const rollup = productWorkRollup(work, flight);
    const productWorkItems: ProductSubjectPage['productWorkItems'] = work.map((row) => ({
      ...row,
      changeRequests: rollup.items.filter((item) => item.workItemId === row.item.id),
    }));
    return {
      productWorkItems,
      workCount: rollup.workCount,
      activity: rollup.activity,
      shippedWork: rollup.shippedWork,
    };
  }
  private async synchronization(customerId: string, productId: string): Promise<SyncRead> {
    const [choices, operations] = await Promise.allSettled([
      this.deps.synchronization.choices(customerId, productId),
      this.deps.synchronization.status(customerId, productId),
    ]);
    for (const result of [choices, operations]) {
      if (result.status === 'rejected')
        this.deps.logger.warn(
          { err: result.reason, customerId, productId },
          'product.area_sync.read_failed',
        );
    }
    return {
      choices: choices.status === 'fulfilled' ? choices.value : null,
      operations: operations.status === 'fulfilled' ? operations.value : [],
      error:
        choices.status === 'rejected' || operations.status === 'rejected'
          ? 'Area synchronization is unavailable'
          : null,
    };
  }

  private areaSync(
    area: Area,
    depth: number,
    sync: SyncRead,
    gap: boolean,
  ): ProductAreaNode['synchronization'] {
    const operations = sync.operations.filter(
      (op) =>
        op.status !== 'complete' &&
        (op.areaId === area.id ||
          op.basis?.id === area.id ||
          ('id' in op.command.input && op.command.input.id === area.id)),
    );
    const mapped = sync.choices?.mappings.filter((row) => row.areaId === area.id) ?? [];
    const enforced = sync.choices !== null && depth <= sync.choices.enforcedDepth;
    const mappings = mapped.map((row) => ({
      repositoryId: row.repositoryId,
      repositoryName:
        sync.choices?.repositories.find((repo) => repo.id === row.repositoryId)?.name ??
        row.repositoryId,
      functionalAreaId: row.functionalAreaId,
      revision: row.revision,
    }));
    const invalid = mappingInvalid(area, enforced, sync.choices);
    const conflict = sync.error !== null || gap || invalid;
    const status = syncStatus(operations, mappings.length > 0, conflict);
    return {
      enforced,
      status,
      mappings,
      operationIds: operations.map((op) => op.opId),
      error:
        operations.find((op) => op.error !== null)?.error ??
        sync.error ??
        (gap || invalid ? 'The published functional-area mapping needs reconciliation' : null),
    };
  }
  private async work(
    customerId: string,
    product: OrgProduct,
    products: readonly OrgProduct[],
    viewer: Viewer,
  ): Promise<ProductReadWork[]> {
    const work = await this.linkedWork(customerId, product.id, viewer);
    const projectIds = product.projects.map((row) => row.id);
    if (projectIds.length === 0) return [...work.values()];
    let cursor: string | undefined;
    const visited = new Set<string>();
    for (;;) {
      const page = await this.deps.workItems.list(
        customerId,
        {
          projectIds,
          limit: PAGE_SIZE,
          ...(cursor === undefined ? {} : { cursor }),
        },
        viewer,
      );
      for (const summary of page)
        await this.addInferredWork(work, customerId, summary.id, product.id, products, viewer);
      if (page.length < PAGE_SIZE) break;
      cursor = page.at(-1)?.id;
      if (cursor === undefined || visited.has(cursor))
        throw new Error('Product work listing did not advance');
      visited.add(cursor);
    }
    return [...work.values()];
  }
  private async linkedWork(customerId: string, productId: string, viewer: Viewer) {
    const work = new Map<string, ProductReadWork>();
    for (const link of await this.deps.links.ofProduct(customerId, productId, viewer)) {
      const item = await this.deps.workItems.detail(customerId, link.workItemId, viewer);
      if (item === null) {
        if (!viewer.restrictedTo())
          await this.deps.links.dropMissingAreas(customerId, link.workItemId);
      } else work.set(item.id, { item, link });
    }
    return work;
  }
  private async addInferredWork(
    work: Map<string, ProductReadWork>,
    customerId: string,
    workItemId: string,
    productId: string,
    products: readonly OrgProduct[],
    viewer: Viewer,
  ) {
    if (work.has(workItemId)) return;
    // A durable product association is authoritative even when execution context changes.
    if ((await this.deps.links.getAreas(customerId, workItemId)) !== null) return;
    const item = await this.deps.workItems.detail(customerId, workItemId, viewer);
    if (item !== null && this.inferredProduct(item, products) === productId)
      work.set(item.id, { item, link: null });
  }
  private inferredProduct(item: WorkItem, products: readonly OrgProduct[]): string | null {
    const owners = new Set<string>();
    for (const id of item.projectIds) {
      const product = products.find((row) => row.projects.some((project) => project.id === id));
      if (product === undefined) return null;
      owners.add(product.id);
    }
    return owners.size === 1 ? ([...owners][0] ?? null) : null;
  }
  private async files(customerId: string, area: Area): Promise<LinkedAttachmentFile[]> {
    const current = await this.deps.attachments.ofOwner({ kind: 'area', id: area.id });
    const source =
      area.convertedFromIdeaId === null
        ? []
        : await this.deps.attachments.ofOwner({ kind: 'idea', id: area.convertedFromIdeaId });
    return [
      ...new Map(
        [...current, ...source]
          .filter((file) => file.customerId === customerId)
          .map((file) => [file.id, file]),
      ).values(),
    ];
  }
}
