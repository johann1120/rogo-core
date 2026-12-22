import type {
  InFlightDone,
  InFlightItem,
  ProductSubjectPage,
  ProductTree,
  ProductWorkSummary,
} from '@rogo/api-schemas';
import type { Logger } from 'pino';
import type { InFlightItems } from '../../../dispatch/core/ports/InFlightItems.port.js';
import type { IOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type {
  Attachments,
  LinkedAttachmentFile,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import type { WorkItemReader } from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import { FeatureActivity } from '../activity/FeatureActivity.js';
import type { AreaSynchronizationService } from '../areas/AreaSynchronizationService.js';
import type { IAreaStore } from '../ports/AreaStore.port.js';
import type { IDescriptionStore } from '../ports/DescriptionStore.port.js';
import type { IFeatureLinkStore } from '../ports/FeatureLinkStore.port.js';
import type { IIdeaStore } from '../ports/IdeaStore.port.js';
import type { INoteStore } from '../ports/NoteStore.port.js';
import { type SiteAreaPlace, siteAreaTree } from '../site/site-areas.js';
import { ProductError } from './errors.js';
import { ProductAreaReads } from './ProductAreaReads.js';
import type { SubjectService } from './SubjectService.js';

export class ProductReadService {
  private readonly native: ProductAreaReads;
  constructor(
    private readonly deps: {
      subjects: SubjectService;
      synchronization: Pick<AreaSynchronizationService, 'choices' | 'status' | 'depth'>;
      org: IOrgDirectory;
      areas: IAreaStore;
      ideas: IIdeaStore;
      links: IFeatureLinkStore;
      descriptions: IDescriptionStore;
      notes: INoteStore;
      attachments: Attachments;
      workItems: WorkItemReader;
      inFlight: () => InFlightItems;
      logger: Pick<Logger, 'warn'>;
    },
  ) {
    this.native = new ProductAreaReads(deps);
  }
  private async flight(customerId: string, done: InFlightDone, viewer: Viewer) {
    try {
      return {
        items: await this.deps.inFlight().of(customerId, { done }, viewer),
        unavailable: false,
      };
    } catch (error) {
      this.deps.logger.warn({ err: error, customerId }, 'product.activity.unavailable');
      return { items: [] as InFlightItem[], unavailable: true };
    }
  }
  siteAreaTree(place: SiteAreaPlace) {
    return siteAreaTree(this.deps, place);
  }
  async siteAreas(place: SiteAreaPlace) {
    const { data } = await this.siteAreaTree(place);
    return data;
  }
  workInProduct(customerId: string, productId: string, viewer: Viewer) {
    return this.native.workInProduct(customerId, productId, viewer);
  }
  async workAreaOptions(customerId: string, productId: string, viewer: Viewer) {
    await this.deps.subjects.resolve(customerId, 'product', productId, viewer);
    const paths = await this.native.paths(customerId, productId, viewer);
    const areas = await this.deps.areas.ofProduct(customerId, productId);
    return {
      areas: await Promise.all(
        areas
          .filter((area) => area.archivedAt === null)
          .map(async (area) => {
            const description = await this.deps.descriptions.get(customerId, {
              kind: 'area',
              id: area.id,
            });
            return {
              id: area.id,
              path: paths.get(area.id)?.path ?? [area.title],
              description: description?.body ?? '',
            };
          }),
      ),
    };
  }
  async destinations(customerId: string, viewer: Viewer) {
    const [products, ideas] = await Promise.all([
      this.deps.org.products(customerId, viewer.restrictedTo()),
      this.deps.ideas.list(customerId, viewer),
    ]);
    const areaDestinations = await Promise.all(
      products.map(async (product) => {
        const paths = await this.native.paths(customerId, product.id, viewer);
        return [...paths].map(([id, path]) => ({
          kind: 'area' as const,
          id,
          label: `${product.name} / ${path.path.join(' / ')}`,
        }));
      }),
    );
    return [
      ...areaDestinations.flat(),
      ...products
        .filter((product) => !product.projectOnly)
        .map((product) => ({
          kind: 'product' as const,
          id: product.id,
          label: product.name,
        })),
      ...products.flatMap((product) =>
        product.projects.map((project) => ({
          kind: 'project' as const,
          id: project.id,
          label: product.name ? `${product.name} / ${project.name}` : project.name,
        })),
      ),
      ...ideas.map((idea) => ({ kind: 'idea' as const, id: idea.id, label: idea.title })),
    ];
  }
  async tree(
    customerId: string,
    productId: string,
    viewer: Viewer,
    seen: Record<string, string> = {},
  ): Promise<ProductTree> {
    const products = await this.deps.org.products(customerId, viewer.restrictedTo());
    const product = products.find((row) => row.id === productId);
    if (product === undefined) throw new ProductError('NOT_FOUND', 'Product not found');
    const [ideas, flight, repositories] = await Promise.all([
      this.deps.ideas.list(customerId, viewer, { productId }),
      this.flight(customerId, '7d', viewer),
      this.deps.org.repositories(product.projects.map((project) => project.id)),
    ]);
    const native = await this.native.read(customerId, productId, flight.items, viewer, seen);
    const projects = product.projects.map((project) => ({
      id: project.id,
      name: project.name,
      version: project.version ?? 1,
      repositories: repositories
        .filter((repository) => repository.projectId === project.id)
        .map((repository) => ({ id: repository.id, name: repository.name })),
      ideas: ideas.filter((idea) => idea.projectId === project.id),
    }));
    return {
      customerId,
      product: { id: product.id, name: product.name },
      projects,
      activityUnavailable: flight.unavailable,
      areas: native.areas,
      workItems: native.workItems,
      uncategorized: native.uncategorized,
      workCount: native.workCount,
      activity: native.activity,
      shippedWork: native.shippedWork,
      areaOperations: native.areaOperations,
    };
  }
  async subject(
    customerId: string,
    kind: string,
    id: string,
    viewer: Viewer,
  ): Promise<ProductSubjectPage> {
    const activeKind = kind === 'feature' ? 'area' : kind;
    const subject = await this.deps.subjects.resolve(customerId, activeKind, id, viewer);
    const [description, revisions, notes, attachments, flight] = await Promise.all([
      this.deps.descriptions.get(customerId, subject),
      this.deps.descriptions.revisions(customerId, subject),
      this.deps.notes.list(customerId, subject),
      this.files(customerId, subject),
      this.flight(customerId, '30d', viewer),
    ]);
    const idea = activeKind === 'idea' ? await this.deps.ideas.get(customerId, id) : null;
    const native = ['product', 'project', 'area'].includes(activeKind)
      ? await this.native.read(customerId, subject.productId, flight.items, viewer)
      : null;
    let scoped = native;
    if (native !== null && activeKind === 'project') {
      scoped = {
        ...native,
        work: native.work.filter(
          (row) =>
            row.link?.projectId === id || (row.link === null && row.item.projectIds.includes(id)),
        ),
      };
    }
    const areaId = activeKind === 'area' ? id : undefined;
    const nativeSubject =
      scoped === null ? null : this.native.subject(scoped, flight.items, areaId);
    const areaNode = native?.areas.find((row) => row.id === id) ?? null;
    return {
      subject,
      description,
      revisions,
      notes,
      attachments: attachments.map((file) => ({
        id: file.id,
        customerId: file.customerId,
        filename: file.filename,
        contentType: file.contentType,
        bytes: file.bytes,
        createdAt: file.createdAt.toISOString(),
        linkedAt: file.linkedAt.toISOString(),
      })),
      area: areaNode,
      idea,
      activity: nativeSubject?.activity ?? FeatureActivity.of([]),
      activityUnavailable: flight.unavailable,
      productWorkItems: nativeSubject?.productWorkItems ?? [],
      workCount: nativeSubject?.workCount ?? 0,
      areaPath: areaNode?.path ?? [],
      shippedWork: nativeSubject?.shippedWork ?? [],
    };
  }
  async unstarted(
    customerId: string,
    viewer: Viewer,
    productId?: string,
    cursor?: string,
  ): Promise<{ data: ProductWorkSummary[]; nextCursor: string | null }> {
    const productWork =
      productId === undefined
        ? null
        : await this.native.workInProduct(customerId, productId, viewer);
    const allowed = productWork === null ? null : new Set(productWork.map((row) => row.item.id));
    if (allowed?.size === 0) return { data: [], nextCursor: null };
    const rows: ProductWorkSummary[] = [];
    const visited = new Set<string>();
    let after = cursor;
    while (rows.length <= 50) {
      const page = await this.deps.workItems.list(
        customerId,
        {
          withoutChangeRequests: true,
          statuses: ['todo', 'in_progress'],
          limit: 100,
          ...(after === undefined ? {} : { cursor: after }),
        },
        viewer,
      );
      rows.push(...page.filter((row) => allowed === null || allowed.has(row.id)));
      if (page.length < 100) break;
      after = page.at(-1)?.id;
      if (after === undefined || visited.has(after))
        throw new Error('Unstarted product work listing did not advance');
      visited.add(after);
    }
    return {
      data: rows.slice(0, 50),
      nextCursor: rows.length > 50 ? (rows[49]?.id ?? null) : null,
    };
  }
  private async files(
    customerId: string,
    subject: { kind: 'product' | 'project' | 'feature' | 'idea' | 'area'; id: string },
  ): Promise<LinkedAttachmentFile[]> {
    const current = await this.deps.attachments.ofOwner(subject);
    const area = subject.kind === 'area' ? await this.deps.areas.get(customerId, subject.id) : null;
    const source =
      area?.convertedFromIdeaId == null
        ? []
        : await this.deps.attachments.ofOwner({ kind: 'idea', id: area.convertedFromIdeaId });
    const seen = new Set(current.map((file) => file.id));
    return [...current, ...source.filter((file) => !seen.has(file.id))];
  }
}
let implementation: ProductReadService | undefined;
export function registerProductReadService(service: ProductReadService) {
  implementation = service;
}
export function getProductReadService(): ProductReadService {
  if (!implementation) throw new Error('ProductReadService not wired');
  return implementation;
}
export function resetProductReadService() {
  implementation = undefined;
}
