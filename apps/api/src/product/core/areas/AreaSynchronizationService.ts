import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';
import type {
  FunctionalAreaDefinition,
  IFunctionalAreaPublication,
} from '../../../governance/core/ports/FunctionalAreaPublication.port.js';
import type { IOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { PRODUCT_AREA_SYNC_DEPTH } from '../../../platform/core/domain/settings/product-subjects.js';
import { resolveSetting } from '../../../platform/core/domain/settings/resolve.js';
import { GLOBAL_SCOPE, type SettingScope } from '../../../platform/core/domain/settings/setting.js';
import type { ISettingOverrides } from '../../../platform/core/ports/SettingOverrides.port.js';
import { SettingRefusal } from '../../../platform/core/settings/errors.js';
import type {
  RepositoryAreasRead,
  RepositoryFunctionalAreas,
} from '../../../work-tracking/core/ports/RepositoryFunctionalAreas.port.js';
import type { Area, ProductWrite } from '../domain/types.js';
import type {
  IAreaMappings,
  ProductAreaMapping,
  ProductScope,
} from '../ports/AreaMappings.port.js';
import type { AreaCommand, IAreaStore } from '../ports/AreaStore.port.js';
import type {
  AreaSyncCommand,
  AreaSyncCreate,
  AreaSyncOperation,
  IAreaSynchronizationStore,
} from '../ports/AreaSynchronizationStore.port.js';
import type { IIdeaStore } from '../ports/IdeaStore.port.js';
import { ProductError } from '../subjects/errors.js';
import { requireVersion } from '../subjects/write-rules.js';
import {
  type CreateAlignment,
  functionalAreaId,
  functionalAreaParent,
  InvalidAreaSynchronizationInput,
  mappedAreaForAlignment,
  resolveAreaAlignment,
  validatedAreaDefinition,
} from './area-alignment.js';
import { assertAreaParent } from './hierarchy.js';
import { areaDepth, mappingPreview, requireMappedDepth } from './mapping-rules.js';

export type AreaSynchronizationCreate = AreaSyncCreate;
export interface AreaSynchronizationDeps {
  areas: IAreaStore;
  mappings: IAreaMappings;
  operations: IAreaSynchronizationStore;
  org: IOrgDirectory;
  functionalAreas: RepositoryFunctionalAreas;
  publisher: IFunctionalAreaPublication;
  overrides: ISettingOverrides;
  ideas?: IIdeaStore;
  logger: Pick<Logger, 'warn'>;
}
function nameKey(text: string): string {
  return text.trim().toLowerCase();
}
class SupersededAreaSynchronization extends ProductError {
  constructor() {
    super(
      'SYNC_CONFLICT',
      'A subsequent area edit superseded this synchronization; its content was kept',
    );
  }
}
export class AreaSynchronizationService {
  private readonly queued = new Set<string>();
  constructor(private readonly deps: AreaSynchronizationDeps) {}

  create(input: AreaSynchronizationCreate): Promise<Area> {
    return this.deps.operations.exclusive(input.customerId, async () => {
      await this.product(input);
      const op = await this.deps.operations.reserve(input.productId, { kind: 'create', input });
      return this.run(op);
    });
  }
  align(input: AreaCommand & Pick<AreaSyncCreate, 'mapping' | 'newFunctionalArea'>): Promise<Area> {
    return this.edit({ kind: 'align', input });
  }
  rename(input: AreaCommand & { title: string }): Promise<Area> {
    return this.edit({ kind: 'rename', input });
  }
  reparent(input: AreaCommand & { parentId: string | null }): Promise<Area> {
    return this.edit({ kind: 'reparent', input });
  }
  private edit(command: Exclude<AreaSyncCommand, { kind: 'create' }>): Promise<Area> {
    const { input } = command;
    return this.deps.operations.exclusive(input.customerId, async () => {
      const prior = await this.deps.operations.get(input.customerId, input.opId);
      const area = prior === null ? await this.deps.areas.get(input.customerId, input.id) : null;
      const productId = prior?.productId ?? area?.productId;
      if (productId == null) throw new ProductError('NOT_FOUND', 'Product area not found');
      await this.product({ customerId: input.customerId, productId });
      if (prior === null)
        await this.assertNoPendingEdit({ customerId: input.customerId, productId }, input.id);
      return this.run(await this.deps.operations.reserve(productId, command, area ?? undefined));
    });
  }
  async status(customerId: string, productId: string): Promise<AreaSyncOperation[]> {
    await this.product({ customerId, productId });
    return this.deps.operations.list({ customerId, productId });
  }
  retry(customerId: string, productId: string, opId: string): Promise<Area> {
    return this.deps.operations.exclusive(customerId, async () => {
      await this.product({ customerId, productId });
      const op = await this.deps.operations.get(customerId, opId);
      if (op?.productId !== productId)
        throw new ProductError('NOT_FOUND', 'Synchronization operation not found');
      return this.run(op);
    });
  }
  async choices(customerId: string, productId: string, parentId: string | null = null) {
    const scope = { customerId, productId };
    await this.product(scope);
    const areas = await this.deps.areas.ofProduct(customerId, productId);
    assertAreaParent(areas, scope, parentId);
    const enforcedDepth = await this.depth(customerId);
    if (enforcedDepth === 0)
      return {
        depth: parentId === null ? 1 : this.level(areas, parentId) + 1,
        enforcedDepth,
        repositoryIds: [],
        repositories: [],
        eligibleRepositories: [],
        mappings: [],
      };
    const products = await this.deps.org.products(customerId);
    const product = products.find((row) => row.id === productId);
    const eligibleRepositories = await this.deps.org.repositories(
      product?.projects.map((row) => row.id) ?? [],
    );
    const repositoryIds = await this.deps.mappings.repositories(scope);
    const repositories = await Promise.all(
      repositoryIds.map(async (id) => ({
        id,
        name: eligibleRepositories.find((repo) => repo.id === id)?.name ?? id,
        map: await this.deps.functionalAreas.of(id),
      })),
    );
    return {
      depth: parentId === null ? 1 : this.level(areas, parentId) + 1,
      enforcedDepth,
      repositoryIds,
      repositories,
      eligibleRepositories,
      mappings: await this.deps.mappings.list(scope),
    };
  }
  async selectRepositories(input: ProductWrite & ProductScope & { repositoryIds: string[] }) {
    return this.deps.operations.exclusive(input.customerId, async () => {
      await this.product(input);
      const available = new Set(
        await this.deps.org.repositoryIdsOf(input.customerId, input.productId),
      );
      if (input.repositoryIds.some((id) => !available.has(id)))
        throw new ProductError('NOT_FOUND', 'Repository is outside this product');
      return this.deps.mappings.selectRepositories(input);
    });
  }
  private async run(op: AreaSyncOperation): Promise<Area> {
    await this.product(op);
    if (op.status === 'complete' && op.answer !== null) return op.answer;
    try {
      const answer = await this.execute(op);
      await this.deps.operations.save({
        ...op,
        answer,
        areaId: answer.id,
        status: 'complete',
        error: null,
      });
      await this.clearConflicts(op, answer);
      return answer;
    } catch (error) {
      const status = this.failureStatus(error, op.command);
      const message = errorMessage(error, 'Area synchronization failed');
      await this.deps.operations.save({ ...op, status, error: message });
      this.deps.logger.warn(
        { customerId: op.customerId, opId: op.opId, err: error },
        'product.area_sync.failed',
      );
      throw error;
    }
  }
  private failureStatus(error: unknown, command: AreaSyncCommand): AreaSyncOperation['status'] {
    if (
      (command.kind === 'create' && error instanceof ProductError && error.code === 'STALE') ||
      error instanceof SupersededAreaSynchronization ||
      error instanceof InvalidAreaSynchronizationInput
    )
      return 'conflict';
    return error instanceof ProductError && error.code === 'SYNC_PENDING' ? 'pending' : 'failed';
  }
  private execute(op: AreaSyncOperation): Promise<Area> {
    if (op.command.kind === 'create') return this.createArea(op, op.command.input);
    if (op.command.kind === 'align') return this.alignArea(op, op.command.input);
    return this.editArea(op, op.command);
  }
  private async assertNoPendingEdit(scope: ProductScope, areaId: string): Promise<void> {
    const operations = await this.deps.operations.list(scope);
    if (
      operations.some(
        (row) => row.areaId === areaId && (row.status === 'pending' || row.status === 'failed'),
      )
    )
      throw new ProductError(
        'SYNC_CONFLICT',
        'Retry the unfinished synchronization before editing this area',
      );
  }
  private async current(area: Area): Promise<Area> {
    const current = await this.deps.areas.get(area.customerId, area.id);
    if (current?.title !== area.title || current.parentId !== area.parentId)
      throw new SupersededAreaSynchronization();
    return current;
  }
  private async product(scope: ProductScope): Promise<void> {
    const products = await this.deps.org.products(scope.customerId);
    if (!products.some((row) => row.id === scope.productId))
      throw new ProductError('NOT_FOUND', 'Product not found');
  }
  async depth(customerId: string): Promise<number> {
    // This fresh read occurs inside the same distributed customer lock as setting activation.
    // A cached override from another process must not admit an unmapped newly enforced child.
    return resolveSetting(PRODUCT_AREA_SYNC_DEPTH, {
      overrides: await this.deps.overrides.list({ fresh: true }),
      chain: [{ level: 'customer', id: customerId }, GLOBAL_SCOPE],
      env: {},
    }).value;
  }
  private async creationPlan(
    op: AreaSyncOperation,
    input: AreaSyncCreate,
    parentId: string | null,
  ) {
    const depth = await this.depth(input.customerId);
    if (
      input.mapping === undefined &&
      input.newFunctionalArea === undefined &&
      input.sourceIdea === undefined
    )
      return { enforcedDepth: depth, alignment: null, existing: null };
    const areas = await this.deps.areas.ofProduct(input.customerId, input.productId);
    assertAreaParent(areas, input, parentId);
    const level = parentId === null ? 1 : this.level(areas, parentId) + 1;
    const alignment = await this.alignment(input, areas, level <= depth);
    const existing =
      alignment === null ? null : await this.existingArea(op, input, alignment, parentId, areas);
    return { enforcedDepth: undefined, alignment, existing };
  }
  private async createArea(op: AreaSyncOperation, input: AreaSyncCreate): Promise<Area> {
    const parentId = input.parentId ?? null;
    const { enforcedDepth, alignment, existing } = await this.creationPlan(op, input, parentId);
    if (existing !== null) return existing;
    const create = {
      customerId: input.customerId,
      productId: input.productId,
      title: alignment?.definition.name ?? input.title,
      ...(input.parentVersion !== undefined && { parentVersion: input.parentVersion }),
      parentId,
      opId: `${input.opId}:area`,
      by: input.by,
    };
    let area =
      input.sourceIdea === undefined
        ? await this.deps.areas.create(create, enforcedDepth)
        : await this.convertIdea(input, parentId);
    if (alignment !== null && area.title !== alignment.definition.name)
      area = await this.deps.areas.rename({
        customerId: input.customerId,
        id: area.id,
        baseVersion: area.version,
        title: alignment.definition.name,
        opId: `${input.opId}:align-title`,
        by: input.by,
      });
    op.areaId = area.id;
    op.answer = area;
    op.status = 'pending';
    await this.deps.operations.save(op);
    await this.current(area);
    if (alignment !== null) await this.completeMapping(op, area, alignment);
    return this.current(area);
  }
  private async existingArea(
    op: AreaSyncOperation,
    input: AreaSyncCreate,
    alignment: CreateAlignment,
    parentId: string | null,
    areas: readonly Area[],
  ): Promise<Area | null> {
    const mappings = await this.deps.mappings.list(input);
    const areaId = mappedAreaForAlignment(alignment, parentId, { areas, mappings });
    if (areaId === null || areaId === op.areaId) return null;
    if (input.sourceIdea !== undefined)
      throw new ProductError(
        'SYNC_CONFLICT',
        'Functional area already has a product area; keep the idea separate',
      );
    const existing = await this.deps.areas.get(input.customerId, areaId);
    if (existing === null)
      throw new ProductError('SYNC_CONFLICT', 'Mapped product area is missing');
    return existing;
  }
  private convertIdea(input: AreaSyncCreate, parentId: string | null): Promise<Area> {
    if (this.deps.ideas === undefined || input.sourceIdea === undefined)
      throw new Error('Idea conversion is not wired');
    return this.deps.ideas.convertToArea({
      customerId: input.customerId,
      opId: `${input.opId}:area`,
      by: input.by,
      id: input.sourceIdea.id,
      baseVersion: input.sourceIdea.baseVersion,
      parentId,
    });
  }
  private level(areas: readonly Area[], id: string): number {
    const area = areas.find((row) => row.id === id);
    if (area === undefined) throw new ProductError('NOT_FOUND', 'Parent area not found');
    const result = areaDepth(new Map(areas.map((row) => [row.id, row])), area);
    if (result.invalid !== null)
      throw new ProductError('INVALID_PARENT', 'Area hierarchy is invalid');
    return result.level;
  }
  private async alignment(
    input: AreaSyncCreate,
    areas: readonly Area[],
    enforced: boolean,
  ): Promise<CreateAlignment | null> {
    const choice = input.mapping ?? input.newFunctionalArea;
    if (choice !== undefined && (await this.depth(input.customerId)) === 0)
      throw new InvalidAreaSynchronizationInput('Free areas cannot be aligned');
    if (choice !== undefined) await this.selectedRepository(input, choice.repositoryId);
    return resolveAreaAlignment(input, {
      areas,
      mappings: await this.deps.mappings.list(input),
      repositoryIds: choice === undefined ? [] : [choice.repositoryId],
      map: choice === undefined ? null : await this.deps.functionalAreas.of(choice.repositoryId),
      enforced,
    });
  }
  private async selectedRepository(scope: ProductScope, repositoryId: string): Promise<void> {
    const selected = await this.deps.mappings.repositories(scope);
    const available = await this.deps.org.repositoryIdsOf(scope.customerId, scope.productId);
    if (!selected.includes(repositoryId) || !available.includes(repositoryId))
      throw new ProductError('NOT_FOUND', 'Select this product repository before mapping an area');
  }
  private async readMap(repositoryId: string, allowNone = false): Promise<RepositoryAreasRead> {
    const map = await this.deps.functionalAreas.of(repositoryId);
    if (
      map === null ||
      (map.status !== 'ok' && !(allowNone && map.status === 'none')) ||
      map.headSha === null
    )
      throw new ProductError('SYNC_CONFLICT', 'Repository code map is unavailable or invalid');
    return map;
  }
  private async functionalParent(
    scope: ProductScope,
    parentId: string | null,
    repositoryId: string,
    areas: readonly Area[],
    direct: boolean,
  ): Promise<string | null> {
    return functionalAreaParent(parentId, repositoryId, {
      areas,
      mappings: await this.deps.mappings.list(scope),
      enforced: direct,
    });
  }

  private async completeMapping(
    op: AreaSyncOperation,
    area: Area,
    alignment: CreateAlignment,
  ): Promise<void> {
    if (alignment.create) {
      const result = await this.deps.publisher.publish({
        repositoryId: alignment.repositoryId,
        opId: op.opId,
        by: op.command.input.by,
        kind: 'create',
        definition: alignment.definition,
      });
      if (result.status !== 'published') throw new ProductError('SYNC_PENDING', result.message);
    }
    const map = await this.readMap(alignment.repositoryId);
    const published = map.areas.find((row) => row.id === alignment.definition.id);
    if (
      published?.name !== alignment.definition.name ||
      published.parent !== alignment.definition.parent ||
      published.purpose !== alignment.definition.purpose
    )
      throw new ProductError('SYNC_PENDING', 'Functional-area definition is awaiting publication');
    await this.deps.mappings.record({
      customerId: op.customerId,
      productId: op.productId,
      areaId: area.id,
      repositoryId: alignment.repositoryId,
      functionalAreaId: published.id,
      revision: map.headSha ?? '',
      opId: `${op.opId}:mapping`,
      by: op.command.input.by,
    });
  }
  private async alignArea(
    op: AreaSyncOperation,
    input: AreaCommand & Pick<AreaSyncCreate, 'mapping' | 'newFunctionalArea'>,
  ): Promise<Area> {
    const areas = await this.deps.areas.ofProduct(op.customerId, op.productId);
    const current = areas.find((row) => row.id === input.id);
    if (current === undefined) throw new ProductError('NOT_FOUND', 'Product area not found');
    const original = op.basis ?? current;
    requireVersion(original, input.baseVersion);
    const alignment = await this.alignment(
      { ...input, productId: op.productId, title: original.title, parentId: original.parentId },
      areas,
      this.level(areas, current.id) <= (await this.depth(op.customerId)),
    );
    if (alignment === null)
      throw new ProductError('SYNC_CONFLICT', 'Choose a functional area to align');
    const mappings = await this.deps.mappings.list(op);
    if (
      mappings.some(
        (row) =>
          row.repositoryId === alignment.repositoryId &&
          row.functionalAreaId === alignment.definition.id &&
          row.areaId !== current.id,
      )
    )
      throw new ProductError(
        'SYNC_CONFLICT',
        'Functional area already belongs to another product area',
      );
    const area =
      current.title === alignment.definition.name
        ? await this.current(original)
        : await this.deps.areas.rename({
            customerId: op.customerId,
            id: current.id,
            baseVersion: input.baseVersion,
            title: alignment.definition.name,
            opId: `${op.opId}:area`,
            by: input.by,
          });
    op.areaId = area.id;
    op.answer = area;
    await this.deps.operations.save(op);
    await this.current(area);
    await this.completeMapping(op, area, alignment);
    return this.current(area);
  }
  private async editArea(
    op: AreaSyncOperation,
    command: Exclude<AreaSyncCommand, { kind: 'create' | 'align' }>,
  ): Promise<Area> {
    const { input } = command;
    const areas = await this.deps.areas.ofProduct(op.customerId, op.productId);
    const current = areas.find((row) => row.id === input.id);
    if (current === undefined) throw new ProductError('NOT_FOUND', 'Product area not found');
    const depth = await this.depth(op.customerId);
    const mappings = depth === 0 ? [] : await this.deps.mappings.list(op);
    if (command.kind === 'reparent') {
      assertAreaParent(areas, current, command.input.parentId, current.id);
      requireMappedDepth(
        op,
        depth,
        areas.map((row) =>
          row.id === current.id ? { ...row, parentId: command.input.parentId } : row,
        ),
        mappings,
        await this.deps.mappings.repositories(op),
      );
    }
    const proposed =
      command.kind === 'rename'
        ? { ...current, title: command.input.title }
        : { ...current, parentId: command.input.parentId };
    const amendments = await this.amendments(
      op,
      proposed,
      areas.map((row) => (row.id === proposed.id ? proposed : row)),
      mappings,
      depth,
    );
    const area =
      command.kind === 'rename'
        ? await this.deps.areas.rename({ ...command.input, opId: `${op.opId}:area` })
        : await this.deps.areas.reparent({ ...command.input, opId: `${op.opId}:area` });
    op.areaId = area.id;
    op.answer = area;
    await this.deps.operations.save(op);
    await this.current(area);
    for (const { mapping, definition } of amendments) {
      const result = await this.deps.publisher.publish({
        repositoryId: mapping.repositoryId,
        opId: `${op.opId}:${mapping.repositoryId}`,
        by: input.by,
        kind: 'amend',
        definition,
      });
      if (result.status !== 'published') throw new ProductError('SYNC_PENDING', result.message);
      await this.deps.mappings.record({
        ...mapping,
        revision: result.revision,
        opId: `${op.opId}:mapping:${mapping.repositoryId}`,
        by: input.by,
      });
    }
    return this.current(area);
  }
  private async amendments(
    scope: ProductScope,
    area: Area,
    areas: readonly Area[],
    mappings: readonly ProductAreaMapping[],
    depth: number,
  ) {
    const out: { mapping: ProductAreaMapping; definition: FunctionalAreaDefinition }[] = [];
    for (const mapping of mappings.filter((row) => row.areaId === area.id)) {
      const map = await this.readMap(mapping.repositoryId);
      const definition = map.areas.find((row) => row.id === mapping.functionalAreaId);
      if (definition === undefined)
        throw new ProductError(
          'SYNC_CONFLICT',
          'Mapped functional area disappeared; product content was kept',
        );
      const parent = await this.functionalParent(
        scope,
        area.parentId,
        mapping.repositoryId,
        areas,
        this.level(areas, area.id) <= depth,
      );
      out.push({
        mapping,
        definition: validatedAreaDefinition({ ...definition, name: area.title, parent }),
      });
    }
    return out;
  }
  async previewDepth(customerId: string, depth: number) {
    const out: { productId: string; gaps: ReturnType<typeof mappingPreview> }[] = [];
    for (const product of await this.deps.org.products(customerId)) {
      const scope = { customerId, productId: product.id };
      const areas = await this.deps.areas.ofProduct(customerId, product.id);
      const mappings = await this.deps.mappings.list(scope);
      const gaps = mappingPreview(
        scope,
        depth,
        areas,
        mappings,
        await this.deps.mappings.repositories(scope),
      );
      for (const mapping of mappings) {
        const area = areas.find((row) => row.id === mapping.areaId);
        if (area === undefined || this.level(areas, area.id) > depth) continue;
        if (!(await this.publishedMapping(area, mapping, mappings)))
          gaps.push({
            areaId: mapping.areaId,
            depth: this.level(areas, area.id),
            reason: 'unmapped',
          });
      }
      out.push({ productId: product.id, gaps });
    }
    return out;
  }
  private async publishedMapping(
    area: Area,
    mapping: ProductAreaMapping,
    mappings: readonly ProductAreaMapping[],
  ): Promise<boolean> {
    const map = await this.deps.functionalAreas.of(mapping.repositoryId);
    if (map?.status !== 'ok' || map.headSha === null) return false;
    const definition = map.areas.find((row) => row.id === mapping.functionalAreaId);
    const parent =
      area.parentId === null
        ? null
        : mappings.find(
            (row) => row.areaId === area.parentId && row.repositoryId === mapping.repositoryId,
          )?.functionalAreaId;
    return definition !== undefined && parent !== undefined && definition.parent === parent;
  }
  private settingPreview(customerId: string, depth: number) {
    return this.previewDepth(customerId, depth);
  }
  settingWriter() {
    const change = async (at: SettingScope, value: unknown, by: string, reset: boolean) => {
      if (at.level !== 'customer')
        throw new SettingRefusal(
          'scope_not_allowed',
          'Area synchronization depth is customer scoped',
        );
      const depth = reset ? PRODUCT_AREA_SYNC_DEPTH.default : value;
      if (typeof depth !== 'number' || !Number.isSafeInteger(depth) || depth < 0)
        throw new SettingRefusal(
          'invalid_value',
          'Synchronization depth must be a non-negative integer',
        );
      return this.deps.operations.exclusive(at.id, async () => {
        if (depth === 0) {
          const result = await this.deps.overrides.set(PRODUCT_AREA_SYNC_DEPTH.key, at, depth, by);
          await this.deps.mappings.clearCustomer(at.id);
          return result;
        }
        const preview = await this.settingPreview(at.id, depth);
        if (preview.some((row) => row.gaps.length > 0))
          throw new SettingRefusal(
            'invalid_value',
            'Resolve newly enforced area mappings before changing synchronization depth',
            { preview },
          );
        return reset
          ? this.deps.overrides.reset(PRODUCT_AREA_SYNC_DEPTH.key, at, by)
          : this.deps.overrides.set(PRODUCT_AREA_SYNC_DEPTH.key, at, depth, by);
      });
    };
    return {
      set: (at: SettingScope, value: unknown, by: string) => change(at, value, by, false),
      reset: (at: SettingScope, by: string) => change(at, null, by, true),
    };
  }
  enqueue(repositoryId: string): void {
    this.queued.add(repositoryId);
  }
  async reconcileAll(): Promise<void> {
    // Retry unfinished commands first, before reflecting repository additions into Product.
    for (const op of await this.deps.operations.list()) {
      if (op.status === 'complete' || op.status === 'conflict') continue;
      try {
        await this.deps.operations.exclusive(op.customerId, async () => {
          const latest = await this.deps.operations.get(op.customerId, op.opId);
          return this.run(latest ?? op);
        });
      } catch (error) {
        this.deps.logger.warn({ opId: op.opId, err: error }, 'product.area_sync.recovery_failed');
      }
    }
    const scopes = await this.deps.mappings.scopes();
    for (const scope of scopes) {
      try {
        await this.deps.operations.exclusive(scope.customerId, () => this.reconcile(scope));
      } catch (error) {
        this.deps.logger.warn({ ...scope, err: error }, 'product.area_sync.reconciliation_failed');
      }
    }
    this.queued.clear();
  }
  async drainQueue(): Promise<void> {
    if (this.queued.size > 0) await this.reconcileAll();
  }
  private async reconcile(scope: ProductScope): Promise<void> {
    await this.product(scope);
    const depth = await this.depth(scope.customerId);
    if (depth === 0) return;
    for (const repositoryId of await this.deps.mappings.repositories(scope)) {
      const map = await this.deps.functionalAreas.of(repositoryId);
      if (map?.status !== 'ok' || map.headSha === null) {
        this.queued.add(repositoryId);
        continue;
      }
      const ordered = this.orderedDefinitions(map);
      const operations = await this.deps.operations.list(scope);
      const pending = operations.filter(
        (op) =>
          op.status !== 'complete' &&
          (op.status !== 'conflict' || op.command.input.by !== 'system:area-sync'),
      );
      const existingMappings = await this.deps.mappings.list(scope);
      for (const { definition, level } of ordered) {
        if (
          level <= depth ||
          existingMappings.some(
            (row) => row.repositoryId === repositoryId && row.functionalAreaId === definition.id,
          )
        )
          await this.reflect(scope, repositoryId, map.headSha, definition, pending);
      }
      const mappings = await this.deps.mappings.list(scope);
      for (const mapping of mappings.filter((row) => row.repositoryId === repositoryId)) {
        if (!map.areas.some((row) => row.id === mapping.functionalAreaId))
          await this.conflict(
            scope,
            mapping,
            map.headSha,
            'Mapped functional area disappeared; product content was kept',
          );
      }
    }
  }
  private async reflect(
    scope: ProductScope,
    repositoryId: string,
    revision: string,
    definition: FunctionalAreaDefinition,
    pending: readonly AreaSyncOperation[],
  ): Promise<void> {
    const mappings = await this.deps.mappings.list(scope);
    const mapped = mappings.find(
      (row) => row.repositoryId === repositoryId && row.functionalAreaId === definition.id,
    );
    if (mapped !== undefined && pending.some((op) => op.areaId === mapped.areaId)) return;
    const parentId =
      definition.parent === null
        ? null
        : mappings.find(
            (row) =>
              row.repositoryId === repositoryId && row.functionalAreaId === definition.parent,
          )?.areaId;
    if (parentId === undefined)
      throw new ProductError('SYNC_CONFLICT', 'Published parent is not reflected yet');
    if (
      mapped === undefined &&
      pending.some((op) => this.reserves(op, repositoryId, definition.id))
    )
      return;
    let area =
      mapped === undefined
        ? await this.adoptable(scope, repositoryId, definition, parentId, mappings)
        : await this.deps.areas.get(scope.customerId, mapped.areaId);
    const opId = `reflect:${repositoryId}:${revision}:${definition.id}`;
    area ??= await this.deps.areas.create({
      ...scope,
      title: definition.name,
      parentId,
      opId: `${opId}:create`,
      by: 'system:area-sync',
    });
    if (area.title !== definition.name)
      area = await this.deps.areas.rename({
        ...scope,
        id: area.id,
        title: definition.name,
        baseVersion: area.version,
        opId: `${opId}:rename`,
        by: 'system:area-sync',
      });
    if (area.parentId !== parentId)
      area = await this.deps.areas.reparent({
        ...scope,
        id: area.id,
        parentId,
        baseVersion: area.version,
        opId: `${opId}:parent`,
        by: 'system:area-sync',
      });
    await this.deps.mappings.record({
      ...scope,
      areaId: area.id,
      repositoryId,
      functionalAreaId: definition.id,
      revision,
      opId: `${opId}:mapping`,
      by: 'system:area-sync',
    });
    await this.clearConflicts(scope, area);
  }
  // An area a person made before the repository was linked is the functional area when it sits at
  // the same place and carries its id or name: link it, never reflect a duplicate beside it.
  private async adoptable(
    scope: ProductScope,
    repositoryId: string,
    definition: FunctionalAreaDefinition,
    parentId: string | null,
    mappings: readonly ProductAreaMapping[],
  ): Promise<Area | null> {
    const names = new Set([nameKey(definition.id), nameKey(definition.name)]);
    const areas = await this.deps.areas.ofProduct(scope.customerId, scope.productId);
    return (
      areas.find(
        (area) =>
          area.parentId === parentId &&
          area.archivedAt === null &&
          names.has(nameKey(area.title)) &&
          !mappings.some((row) => row.areaId === area.id && row.repositoryId === repositoryId),
      ) ?? null
    );
  }
  private reserves(op: AreaSyncOperation, repositoryId: string, id: string): boolean {
    if (op.command.kind !== 'create') return false;
    const input = op.command.input;
    return (
      (input.mapping?.repositoryId === repositoryId && input.mapping.functionalAreaId === id) ||
      (input.newFunctionalArea?.repositoryId === repositoryId &&
        (input.newFunctionalArea.functionalAreaId ?? functionalAreaId(input.title)) === id)
    );
  }
  private orderedDefinitions(map: RepositoryAreasRead) {
    const remaining = new Map(map.areas.map((definition) => [definition.id, definition]));
    const levels = new Map<string, number>();
    const out: { definition: FunctionalAreaDefinition; level: number }[] = [];
    while (remaining.size > 0) {
      const before = remaining.size;
      for (const definition of remaining.values()) {
        if (definition.parent !== null && !levels.has(definition.parent)) continue;
        const level = definition.parent === null ? 1 : (levels.get(definition.parent) ?? 0) + 1;
        levels.set(definition.id, level);
        out.push({ definition, level });
        remaining.delete(definition.id);
      }
      if (remaining.size === before)
        throw new ProductError('SYNC_CONFLICT', 'Published functional-area hierarchy is invalid');
    }
    return out;
  }
  private async conflict(
    scope: ProductScope,
    mapping: ProductAreaMapping,
    revision: string,
    message: string,
  ) {
    const area = await this.deps.areas.get(scope.customerId, mapping.areaId);
    if (area === null) return;
    const op = await this.deps.operations.reserve(scope.productId, {
      kind: 'rename',
      input: {
        customerId: scope.customerId,
        id: area.id,
        title: area.title,
        baseVersion: area.version,
        opId: `conflict:${mapping.repositoryId}:${revision}:${area.id}`,
        by: 'system:area-sync',
      },
    });
    await this.deps.operations.save({
      ...op,
      areaId: area.id,
      answer: area,
      status: 'conflict',
      error: message,
    });
  }
  private async clearConflicts(scope: ProductScope, area: Area): Promise<void> {
    for (const op of await this.deps.operations.list(scope))
      if (op.areaId === area.id && op.status === 'conflict')
        await this.deps.operations.save({ ...op, status: 'complete', answer: area, error: null });
  }
}
let implementation: AreaSynchronizationService | undefined;
export function registerAreaSynchronizationService(service: AreaSynchronizationService): void {
  implementation = service;
}
export function getAreaSynchronizationService(): AreaSynchronizationService {
  if (implementation === undefined) throw new Error('AreaSynchronizationService not wired');
  return implementation;
}
export function resetAreaSynchronizationService(): void {
  implementation = undefined;
}
