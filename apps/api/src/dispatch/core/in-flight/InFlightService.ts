import type { InFlightHistoryPage, InFlightItem, InFlightLiveView } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { GrantPlace } from '../../../shared/core/domain/permission.js';
// The in-flight feature's service (_plans/initiatives-and-epics/detailed-design-stage3.md,
// 6c and chunk 5). It owns no data: every answer is composed from the ports
// the other features publish — PipelineView (the CR workflow), IntakesInFlight
// (change request intake), WorkItemsInFlight (work items) — the org directory,
// the functional area store and the system status.

import type {
  InFlightAreaAnswer,
  InFlightAreas,
  InFlightCapabilityAnswer,
  InFlightChangeRequestItem,
  InFlightCount,
  InFlightDone,
  InFlightView,
  InFlightWorkItemAreas,
  SystemStatusReport,
} from '@rogo/api-schemas';
import type { IntakesInFlight } from '../../../change-requests/core/ports/IntakesInFlight.port.js';
import type { PipelineView } from '../../../change-requests/core/ports/PipelineView.port.js';
import {
  type AreaTree,
  resolveTreeIds,
} from '../../../governance/core/code-map-driven-governance/functional-area-store.js';
import type { LinkViewer } from '../../../shared/core/domain/link-viewer.js';
import type {
  OpenTargets,
  WorkItemsInFlight,
} from '../../../work-tracking/core/ports/WorkItemsInFlight.port.js';
import type { AttentionOffers } from '../ports/AttentionOffers.port.js';
import type { CapabilityMap } from '../ports/CapabilityMap.port.js';
import { getOwnerHolds } from '../ports/OwnerHolds.port.js';
import type { CustomerWork, WorkInFlight } from '../ports/WorkInFlight.port.js';

import {
  type AreaNode,
  areaIndex,
  areaRows,
  areasUnder,
  capabilityCount,
  capabilityTouches,
  repositoryCount,
  type Touching,
  type TouchingChangeRequest,
  touching,
  treeOrder,
} from './area-index.js';
import { composeView, countOf, type ViewRepository } from './view.js';

const DAY_MS = 24 * 60 * 60 * 1000;
// A burst of events costs one read.
const VIEW_CACHE_MS = 1000;

// The org data the Dashboard reads: the customer's repositories, and its
// products with their projects.
export interface InFlightOrg {
  repositoryIdsOf(
    customerId: string,
    productId?: string,
    places?: readonly GrantPlace[],
  ): Promise<string[]>;
  repositoriesOfCustomer(
    customerId: string,
    places?: readonly GrantPlace[],
  ): Promise<{ id: string; projectId: string; name: string }[]>;
  products(
    customerId: string,
    places?: readonly GrantPlace[],
  ): Promise<{ id: string; projects: { id: string; name: string }[] }[]>;
}

// The product a read is narrowed to (_plans/customer-product-picker.md,
// Phase 5): its projects. Null: the whole customer. A product that is not the
// customer's has none, so nothing of the customer's is in it.
type ProductScope = ReadonlySet<string> | null;

// A repository's code map as a tree, from the functional area store
// (`areaTreeOf`). Null for a repository the store does not know.
export interface InFlightAreaMaps {
  get(repositoryId: string): Promise<AreaTree | null>;
}

export interface InFlightSettings {
  // What "Today" covers.
  doneWindowMs: number;
  waitLateMs: number;
  waitOverdueMs: number;
}

export interface InFlightDeps {
  pipeline: PipelineView;
  // One functional area across repositories (stage 4, 10).
  capabilities: CapabilityMap;
  intakes: IntakesInFlight;
  workItems: WorkItemsInFlight;
  org: InFlightOrg;
  areaMaps: InFlightAreaMaps;
  systemStatus: () => Promise<SystemStatusReport>;
  now: () => Date;
  settings: InFlightSettings;
  // Each change request's offers (`AttentionOffers.port.ts`); absent: none read.
  offers?: AttentionOffers;
}

// An unknown repository or area: the route answers 404.
export class InFlightNotFoundError extends Error {
  constructor(
    message: string,
    // For an area no longer in the code map: when the map was last read.
    readonly refreshedAt: string | null = null,
  ) {
    super(message);
    this.name = 'InFlightNotFoundError';
  }
}

function readerOf(viewer: Viewer): string {
  const places = viewer.restrictedTo();
  if (places === undefined) return '*';
  return JSON.stringify([viewer.kind, viewer.sub, viewer.personId ?? null, places]);
}

export class InFlightService implements WorkInFlight {
  private readonly cache = new Map<string, { at: number; view: Promise<InFlightView> }>();
  // When this api first saw each failing check, for "since" on the outage line.
  private readonly failingSince = new Map<string, Date>();

  constructor(private readonly deps: InFlightDeps) {}

  // The Dashboard's one read. Per viewer only in the VS Code links, which are
  // added after the cache. With a product, only that product's work.
  async view(
    customerId: string,
    done: InFlightDone | null,
    linkViewer: LinkViewer,
    viewer: Viewer,
    productId: string | null = null,
  ): Promise<InFlightView> {
    const view = await this.withEditorLinks(
      await this.cachedView(customerId, done, productId, viewer),
      linkViewer,
    );
    return this.withOffers(view);
  }

  // What each change request with an attention is offered, read fresh after the cache: an offer
  // carries its subject's version, and a stale one is refused when pressed.
  private async withOffers(view: InFlightView): Promise<InFlightView> {
    const port = this.deps.offers;
    if (port === undefined) return view;
    const items = await Promise.all(
      view.items.map(async (item) =>
        item.type === 'change_request' && item.attention !== null
          ? { ...item, offers: [...(await port.offersOf(item))] }
          : item,
      ),
    );
    return { ...view, items };
  }

  // The customer's work as the Dispatcher reads it (stage 4, 7c: `WorkInFlight`): the open view
  // without viewer links, each change request's link, the targets, the functional area index
  // and each repository's code map. Read fresh: the Dispatcher decides on it.
  // Always the whole customer's: the Dispatcher knows no product. With `unmerged`, the completed
  // change requests whose merge it still waits for are in the view too (Phase 5).
  async of(
    customerId: string,
    viewer: Viewer,
    options: { unmerged?: { seen: readonly string[] } } = {},
  ): Promise<CustomerWork> {
    const view = await this.readView(customerId, null, null, viewer, options.unmerged);
    const ids = view.items.flatMap((item) => (item.type === 'change_request' ? [item.id] : []));
    const [links, open, status] = await Promise.all([
      this.deps.workItems.links(ids, viewer),
      this.deps.workItems.openTargets(customerId, viewer),
      this.deps.systemStatus(),
    ]);
    const targets = await this.resolvedTargets(open);
    const index = areaIndex(targets, touchingChangeRequests(view));
    const trees = new Map<string, AreaTree>();
    for (const repositoryId of Object.keys(view.repositories)) {
      const tree = await this.deps.areaMaps.get(repositoryId);
      if (tree !== null) trees.set(repositoryId, tree);
    }
    return { customerId, view, links, targets, touches: index.touches, trees, status };
  }

  // The nav badges': the whole customer's, whatever product is picked (countOf splits it by tab).
  async count(customerId: string, viewer: Viewer): Promise<InFlightCount> {
    return countOf(await this.cachedView(customerId, null, null, viewer));
  }
  async snapshot(
    customerId: string,
    viewer: Viewer,
  ): Promise<{ items: InFlightItem[]; holding: boolean; unreadable: string[] }> {
    const view = await this.cachedView(customerId, '30d', null, viewer);
    return {
      items: structuredClone(view.items),
      holding: view.outage?.holding === true,
      unreadable: view.unreadable.map((entry) => entry.id),
    };
  }

  async items(
    customerId: string,
    options: { done: InFlightDone },
    viewer: Viewer,
  ): Promise<InFlightItem[]> {
    const view = await this.cachedView(customerId, options.done, null, viewer);
    return structuredClone(view.items);
  }
  async history(
    customerId: string,
    viewer: Viewer,
    options: { cursor?: string | undefined; productId?: string | undefined } = {},
  ): Promise<InFlightHistoryPage> {
    const repositoryIds = await this.deps.org.repositoryIdsOf(
      customerId,
      options.productId,
      viewer.restrictedTo(),
    );
    const page = await this.deps.pipeline.history({
      repositoryIds,
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    });
    const links = await this.deps.workItems.links(
      page.items.map((item) => item.id),
      viewer,
    );
    const linkedHeaders = await this.deps.workItems.headers(
      customerId,
      [...links.values()].map((link) => link.workItemId),
      viewer,
    );
    const headers = new Map(linkedHeaders.map((header) => [header.id, header]));
    return {
      ...page,
      items: page.items.map((item) => {
        const workItemId = links.get(item.id)?.workItemId ?? null;
        const header = headers.get(workItemId ?? '');
        return {
          ...item,
          workItemId,
          workItem:
            header === undefined
              ? null
              : { id: header.id, displayNumber: header.displayNumber, title: header.title },
        };
      }),
    };
  }

  // Something the customer's view shows changed: the next read reads again.
  // The cache is for the burst of readers one change sends (every open page
  // and badge re-reads at once), never a view from before the change.
  invalidate(customerId: string): void {
    for (const key of this.cache.keys()) {
      if (key.startsWith(`${customerId}:`)) this.cache.delete(key);
    }
  }

  async areas(
    input: {
      customerId: string;
      productId?: string | undefined;
      repositoryId?: string | undefined;
      done: InFlightDone | null;
    },
    viewer: Viewer,
  ): Promise<InFlightAreas> {
    const productId = input.productId ?? null;
    const { view, targets, repositories } = await this.touchingWork(
      input.customerId,
      input.done,
      productId,
      viewer,
    );
    // A repository of the customer's outside the product picked (a link made
    // before the pick) falls back to the product's first, as no repository does.
    const asked =
      input.repositoryId !== undefined &&
      productId !== null &&
      !repositories.has(input.repositoryId) &&
      (await this.customerOwns(input.customerId, input.repositoryId, viewer))
        ? undefined
        : input.repositoryId;
    const known = asked === undefined ? undefined : repositories.get(asked);
    if (asked !== undefined && known === undefined) {
      throw new InFlightNotFoundError(`Repository ${asked} is not the customer's`);
    }
    const index = areaIndex(targets, touchingChangeRequests(view));
    const repositoryId =
      asked ??
      [...repositories.values()].find((repo) => repo.hasCodeMap)?.id ??
      [...repositories.keys()].at(0) ??
      null;
    const map = repositoryId === null ? null : await this.deps.areaMaps.get(repositoryId);
    return {
      repositories: [...repositories.values()].map((repo) => ({
        id: repo.id,
        name: repo.name,
        hasCodeMap: repo.hasCodeMap,
        count: repositoryCount(index, repo.id),
      })),
      repositoryId,
      hasCodeMap: map?.hasCodeMap ?? false,
      refreshedAt: map?.refreshedAt ?? null,
      areas: repositoryId === null || map === null ? [] : areaRows(index, repositoryId, map.areas),
      unclaimed: repositoryId === null ? [] : unclaimedTouches(index.unclaimed.get(repositoryId)),
      capabilities: await this.capabilitiesOf(input.customerId, index),
      ...refsOf(view, targets),
    };
  }

  // Across repositories (stage 4, 10): each capability with its count of open work and its
  // touches, placed. A member keeps the id it was given; one the map has since renamed or split
  // counts and touches what it became, every part of a split (step 2.4).
  private async capabilitiesOf(
    customerId: string,
    index: ReturnType<typeof areaIndex>,
  ): Promise<InFlightAreas['capabilities']> {
    const capabilities = await this.deps.capabilities.of(customerId);
    const trees = new Map<string, AreaTree['areas']>();
    for (const repositoryId of new Set(
      capabilities.flatMap((c) => c.members.map((m) => m.repositoryId)),
    )) {
      const map = await this.deps.areaMaps.get(repositoryId);
      trees.set(repositoryId, map?.areas ?? []);
    }
    const areasOf = (id: string): AreaNode[] => trees.get(id) ?? [];
    const resolved = (members: readonly { repositoryId: string; functionalAreaId: string }[]) =>
      members.flatMap((m) =>
        resolveTreeIds({ areas: trees.get(m.repositoryId) ?? [] }, [m.functionalAreaId]).map(
          (functionalAreaId) => ({ repositoryId: m.repositoryId, functionalAreaId }),
        ),
      );
    return capabilities.map((c) => ({
      id: c.id,
      name: c.name,
      members: c.members.map((m) => ({ ...m })),
      count: capabilityCount(index, resolved(c.members), areasOf),
      touches: capabilityTouches(index, resolved(c.members), areasOf),
    }));
  }

  // The functional area question asked of a capability (stage 4, 10): per member, what open
  // work touches it — it, everything under it and everything above it (`touching`). Null for a
  // capability the customer does not have.
  async answerCapability(
    input: {
      customerId: string;
      productId?: string | undefined;
      capabilityId: string;
      done: InFlightDone | null;
    },
    viewer: Viewer,
  ): Promise<InFlightCapabilityAnswer | null> {
    const capabilities = await this.deps.capabilities.of(input.customerId);
    const capability = capabilities.find((c) => c.id === input.capabilityId);
    if (capability === undefined) return null;
    const productId = input.productId ?? null;
    const { view, targets, repositories } = await this.touchingWork(
      input.customerId,
      input.done,
      productId,
      viewer,
    );
    // A member in another product's repository is named from the customer's
    // repositories; nothing of that product's work touches it.
    const customers =
      productId === null
        ? []
        : await this.deps.org.repositoriesOfCustomer(input.customerId, viewer.restrictedTo());
    const named = new Map<string, { name: string }>([
      ...customers.map((repo) => [repo.id, { name: repo.name }] as const),
      ...repositories,
    ]);
    const index = areaIndex(targets, touchingChangeRequests(view));
    const members: InFlightCapabilityAnswer['members'] = [];
    for (const member of capability.members) {
      const map = await this.deps.areaMaps.get(member.repositoryId);
      const areas = map?.areas ?? [];
      // The id the member was given, as the map has it now (step 2.4): a rename is what it became,
      // a split every part — each one answered for, the member named by the first.
      const ids = resolveTreeIds(map, [member.functionalAreaId]);
      const first = ids.find((id) => areas.some((a) => a.id === id));
      const answer = mergeTouching(
        ids.map((id) => touching(index, member.repositoryId, id, areas)),
      );
      members.push({
        repositoryId: member.repositoryId,
        repositoryName: named.get(member.repositoryId)?.name ?? member.repositoryId,
        functionalAreaId: member.functionalAreaId,
        // Null: the member is no longer in its code map (kept so a person fixes a rename).
        area: first === undefined ? null : namedArea(areas, first),
        under: [...new Set(ids.flatMap((id) => areasUnder(areas, id)))]
          .filter((id) => !ids.includes(id))
          .map((id) => namedArea(areas, id)),
        targets: answer.targets,
        changed: answer.changed,
        declared: answer.declared,
      });
    }
    return {
      capability: { id: capability.id, name: capability.name },
      members,
      ...refsOf(view, targets),
    };
  }

  async answer(
    input: {
      customerId: string;
      productId?: string | undefined;
      repositoryId: string;
      areaId?: string | undefined;
      done: InFlightDone | null;
    },
    viewer: Viewer,
  ): Promise<InFlightAreaAnswer> {
    const { view, targets, repositories } = await this.touchingWork(
      input.customerId,
      input.done,
      input.productId ?? null,
      viewer,
    );
    const repo = repositories.get(input.repositoryId);
    const map = repo === undefined ? null : await this.deps.areaMaps.get(input.repositoryId);
    if (repo === undefined || map === null) {
      throw new InFlightNotFoundError(`Repository ${input.repositoryId} is not the customer's`);
    }
    const byId = new Map(map.areas.map((area) => [area.id, area]));
    // A link may name a former id (a store keeps what it was given; step 2.4): it answers for what
    // the id became — a split, for its first part.
    const area =
      input.areaId === undefined
        ? null
        : (resolveTreeIds(map, [input.areaId])
            .map((id) => byId.get(id))
            .find((found) => found !== undefined) ?? null);
    if (input.areaId !== undefined && area === null) {
      throw new InFlightNotFoundError(
        `Area ${input.areaId} is not in the code map of ${repo.name}`,
        map.refreshedAt,
      );
    }
    const index = areaIndex(targets, touchingChangeRequests(view));
    const named = (id: string) => ({ id, name: byId.get(id)?.name ?? id });
    const answer = touching(index, input.repositoryId, area?.id ?? null, map.areas);
    return {
      repositoryId: repo.id,
      repositoryName: repo.name,
      area: area === null ? null : named(area.id),
      path: area === null ? [] : pathTo(map.areas, area.id).map((id) => named(id)),
      under:
        area === null
          ? []
          : treeOrder(map.areas)
              .filter((node) => pathTo(map.areas, node.id).includes(area.id) && node.id !== area.id)
              .map((node) => named(node.id)),
      ...answer,
      ...refsOf(view, targets),
    };
  }

  // What a work item's change requests changed, per area; an Initiative's, the
  // union over its Epics (R26). Null for an unknown work item.
  async workItemAreas(
    customerId: string,
    workItemId: string,
    viewer: Viewer,
  ): Promise<InFlightWorkItemAreas | null> {
    const ids = await this.deps.workItems.changeRequestsOf(customerId, workItemId, viewer);
    if (ids === null) return null;
    const changed = await this.deps.pipeline.changedAreas(ids);
    const byArea = new Map<string, InFlightWorkItemAreas['changed'][number]>();
    for (const { repositoryId, areas } of changed.values()) {
      for (const change of areas.changed) {
        const key = `${repositoryId}:${change.areaId}`;
        const before = byArea.get(key);
        byArea.set(key, {
          repositoryId,
          areaId: change.areaId,
          files: (before?.files ?? 0) + change.files,
          // Not declared only when no change request that changed it declared it.
          undeclared: (before?.undeclared ?? true) && change.undeclared,
        });
      }
    }
    return { workItemId, changed: [...byArea.values()] };
  }

  // Kept per customer, product, period and reader: a product's view and the
  // customer's are never one another's, and a person who may not see every
  // customer reads only their own. `invalidate` drops all of a customer's.
  private async cachedView(
    customerId: string,
    done: InFlightDone | null,
    productId: string | null,
    viewer: Viewer,
  ): Promise<InFlightView> {
    const key = `${customerId}:${productId ?? '*'}:${done ?? 'open'}:${readerOf(viewer)}`;
    const now = Date.now();
    this.forgetPast(now);
    const hit = this.cache.get(key);
    if (hit !== undefined && now - hit.at < VIEW_CACHE_MS) return hit.view;
    const view = Promise.all([
      this.readView(customerId, done, productId, viewer),
      this.deps.workItems.readyToClose(customerId, viewer),
    ]).then(([live, ready]) => {
      const rows =
        productId === null
          ? ready
          : ready.filter((header) => header.projectIds.some((id) => id in live.projects));
      return {
        ...live,
        workItems: {
          ...live.workItems,
          ...Object.fromEntries(rows.map((header) => [header.id, header])),
        },
        items: [
          ...live.items,
          ...rows.map((header) => ({
            type: 'work_item_ready' as const,
            id: header.id,
            workItemId: header.id,
            number: Number(header.displayNumber.replaceAll(/\D/g, '')),
            displayNumber: header.displayNumber,
            title: header.title,
            state: 'yours' as const,
            since: live.generatedAt,
            href: `/work-items?item=${header.id}`,
          })),
        ],
      };
    });
    this.cache.set(key, { at: now, view });
    // A failed read is not kept: the next one tries again.
    // silent-catch-ok: evicts the failed read; the caller receives the rejection through `view`
    view.catch(() => {
      if (this.cache.get(key)?.view === view) this.cache.delete(key);
    });
    return view;
  }

  private forgetPast(now: number): void {
    for (const [key, kept] of this.cache) {
      if (now - kept.at >= VIEW_CACHE_MS) this.cache.delete(key);
    }
  }

  private async readView(
    customerId: string,
    done: InFlightDone | null,
    productId: string | null,
    viewer: Viewer,
    unmerged?: { seen: readonly string[] },
  ): Promise<InFlightLiveView> {
    const now = this.deps.now();
    const products = await this.deps.org.products(customerId, viewer.restrictedTo());
    const shown =
      productId === null ? products : products.filter((product) => product.id === productId);
    const scope: ProductScope =
      productId === null
        ? null
        : new Set(shown.flatMap((product) => product.projects.map((project) => project.id)));
    const repositories = await this.repositoriesOf(customerId, scope, viewer);
    const repositoryIds = repositories.map((repo) => repo.id);
    const intakeScope: ProductScope =
      scope ??
      ((await viewer.can('work.view', { customerId: customerId }))
        ? null
        : new Set(products.flatMap((product) => product.projects.map((project) => project.id))));
    const [changeRequests, unreadable, open, status] = await Promise.all([
      this.deps.pipeline.inFlight({
        repositoryIds,
        doneSince: this.doneSince(done, now),
        ...(unmerged !== undefined && { unmerged }),
      }),
      this.deps.pipeline.unreadable(repositoryIds),
      this.deps.intakes.open(customerId),
      this.deps.systemStatus(),
    ]);
    this.noteFailing(status, now);
    const links = await this.deps.workItems.links(
      changeRequests.map((cr) => cr.id),
      viewer,
    );
    const linked = [...links.values()].map((link) => link.workItemId);
    const workItemIds = new Set([...linked, ...open.map((intake) => intake.workItemId)]);
    const [read, ownerHolds] = await Promise.all([
      this.deps.workItems.headers(customerId, [...workItemIds], viewer),
      getOwnerHolds().heldOf(customerId, [...new Set(linked)]),
    ]);
    // At product level an intake shows when its work item is in one of the
    // product's projects, as the Dashboard's Project filter decides; a work
    // item with no project is in none.
    const projectsOf = new Map(read.map((header) => [header.id, header.projectIds]));
    // An intake whose work item is gone (deleted) has nowhere to be opened: not shown, not counted.
    const readable = open.filter((intake) => projectsOf.has(intake.workItemId));
    const intakes =
      intakeScope === null
        ? readable
        : readable.filter((intake) =>
            (projectsOf.get(intake.workItemId) ?? []).some((id) => intakeScope.has(id)),
          );
    const kept = new Set([...linked, ...intakes.map((intake) => intake.workItemId)]);
    const headers = scope === null ? read : read.filter((header) => kept.has(header.id));
    return composeView({
      customerId,
      productId,
      now,
      done,
      repositories,
      projects: shown.flatMap((product) => product.projects),
      changeRequests,
      unreadable,
      intakes,
      links,
      ownerHolds,
      headers,
      status,
      failingSince: this.failingSince,
      typical: this.deps.pipeline.typicalTimes(),
      thresholds: {
        waitLateMs: this.deps.settings.waitLateMs,
        waitOverdueMs: this.deps.settings.waitOverdueMs,
      },
    });
  }

  private doneSince(done: InFlightDone | null, now: Date): Date {
    switch (done) {
      case null: {
        // Open work only: nothing has completed since now.
        return now;
      }
      case 'today': {
        return new Date(now.getTime() - this.deps.settings.doneWindowMs);
      }
      case '7d': {
        return new Date(now.getTime() - 7 * DAY_MS);
      }
      case '30d': {
        return new Date(now.getTime() - 30 * DAY_MS);
      }
    }
  }

  private noteFailing(status: SystemStatusReport, now: Date): void {
    for (const check of status.checks) {
      if (check.passed) this.failingSince.delete(check.id);
      else if (!this.failingSince.has(check.id)) this.failingSince.set(check.id, now);
    }
  }

  // The customer's repositories; at product level, those of its projects.
  private async repositoriesOf(
    customerId: string,
    scope: ProductScope,
    viewer: Viewer,
  ): Promise<ViewRepository[]> {
    const all = await this.deps.org.repositoriesOfCustomer(customerId, viewer.restrictedTo());
    const repos = scope === null ? all : all.filter((repo) => scope.has(repo.projectId));
    return Promise.all(
      repos.map(async (repo) => {
        const map = await this.deps.areaMaps.get(repo.id);
        return {
          id: repo.id,
          name: repo.name,
          projectId: repo.projectId,
          hasCodeMap: map?.hasCodeMap ?? false,
        };
      }),
    );
  }

  // The view and the work items' targets, for the areas questions: open work,
  // and what finished in the period when Done asks for it. At product level,
  // the work items that target one of the product's repositories.
  private async touchingWork(
    customerId: string,
    done: InFlightDone | null,
    productId: string | null,
    viewer: Viewer,
  ): Promise<{
    view: InFlightView;
    targets: OpenTargets[];
    repositories: Map<string, InFlightView['repositories'][string]>;
  }> {
    const view = await this.cachedView(customerId, done, productId, viewer);
    const doneSince = done === null ? undefined : this.doneSince(done, this.deps.now());
    const open = await this.resolvedTargets(
      await this.deps.workItems.openTargets(customerId, viewer, doneSince),
    );
    const repositories = new Map(Object.entries(view.repositories));
    const targets =
      productId === null
        ? open
        : open.filter((item) =>
            item.targets.some((target) => repositories.has(target.repositoryId)),
          );
    return { view, targets, repositories };
  }

  // The work items' targets as the code maps name them now. A work item keeps
  // the functional areas it was given; one the map has since renamed or split
  // is read as what it became — a split as all of its parts
  // (_plans/functional-areas/functional-area-hierarchy.md, step 2.4). An id no
  // map knows stays as it is.
  private async resolvedTargets(open: readonly OpenTargets[]): Promise<OpenTargets[]> {
    const trees = new Map<string, AreaTree | null>();
    for (const repositoryId of new Set(
      open.flatMap((item) => item.targets.map((target) => target.repositoryId)),
    )) {
      trees.set(repositoryId, await this.deps.areaMaps.get(repositoryId));
    }
    return open.map((item) => {
      const seen = new Set<string>();
      const targets = item.targets.flatMap((target) =>
        resolveTreeIds(trees.get(target.repositoryId), [target.functionalAreaId]).flatMap(
          (functionalAreaId) => {
            const key = `${target.repositoryId}:${functionalAreaId}`;
            if (seen.has(key)) return [];
            seen.add(key);
            return [{ repositoryId: target.repositoryId, functionalAreaId }];
          },
        ),
      );
      return { ...item, targets };
    });
  }

  // Whether the repository is one of the customer's, whatever product is picked.
  private async customerOwns(
    customerId: string,
    repositoryId: string,
    viewer: Viewer,
  ): Promise<boolean> {
    const repos = await this.deps.org.repositoriesOfCustomer(customerId, viewer.restrictedTo());
    return repos.some((repo) => repo.id === repositoryId);
  }

  // The viewer's VS Code link on each ticket they open in their own editor.
  private async withEditorLinks(view: InFlightView, linkViewer: LinkViewer): Promise<InFlightView> {
    const ticketIds = view.items.flatMap((item) =>
      item.type === 'change_request' && item.attention?.kind === 'ticket_editor'
        ? [item.attention.ticketId]
        : [],
    );
    if (ticketIds.length === 0) return view;
    const links = await this.deps.pipeline.editorLinks(ticketIds, linkViewer);
    return {
      ...view,
      items: view.items.map((item) => {
        if (item.type !== 'change_request' || item.attention?.kind !== 'ticket_editor') return item;
        const editorHref = links.get(item.attention.ticketId) ?? null;
        return { ...item, attention: { ...item.attention, editorHref } };
      }),
    };
  }
}

// One answer from several: what touches any of them, each piece of work once, the functional
// areas it touches them through in the order met. A change request that changed any is changed.
function mergeTouching(answers: readonly Touching[]): Touching {
  const targets = new Map<string, string[]>();
  const changed = new Map<string, Touching['changed'][number]['files']>();
  const declared = new Map<string, string[]>();
  const add = (into: Map<string, string[]>, id: string, through: readonly string[]) => {
    const before = into.get(id) ?? [];
    into.set(id, [...before, ...through.filter((area) => !before.includes(area))]);
  };
  for (const answer of answers) {
    for (const t of answer.targets) add(targets, t.id, t.through);
    for (const c of answer.changed) {
      const before = changed.get(c.id) ?? [];
      const seen = new Set(before.map((f) => f.areaId));
      changed.set(c.id, [...before, ...c.files.filter((f) => !seen.has(f.areaId))]);
    }
    for (const d of answer.declared) add(declared, d.id, d.through);
  }
  return {
    targets: [...targets].map(([id, through]) => ({ id, through })),
    changed: [...changed].map(([id, files]) => ({ id, files })),
    declared: [...declared]
      .filter(([id]) => !changed.has(id))
      .map(([id, through]) => ({ id, through })),
    unclaimed: answers.flatMap((answer) => answer.unclaimed),
  };
}

function namedArea(areas: readonly AreaNode[], id: string): { id: string; name: string } {
  return { id, name: areas.find((a) => a.id === id)?.name ?? id };
}

function touchingChangeRequests(view: InFlightView): TouchingChangeRequest[] {
  return view.items.flatMap((item) =>
    item.type === 'change_request'
      ? [{ id: item.id, repositoryId: item.repositoryId, areas: item.areas }]
      : [],
  );
}

function unclaimedTouches(
  entries: { id: string; files: number }[] | undefined,
): InFlightAreas['unclaimed'] {
  return (entries ?? []).map((entry) => ({
    kind: 'change_request',
    id: entry.id,
    how: 'changed',
    files: entry.files,
  }));
}

// From the root down to the area, itself last.
function pathTo(areas: readonly AreaNode[], areaId: string): string[] {
  const parentOf = new Map(areas.map((area) => [area.id, area.parent]));
  const out = [areaId];
  let parent = parentOf.get(areaId) ?? null;
  while (parent !== null && !out.includes(parent)) {
    out.unshift(parent);
    parent = parentOf.get(parent) ?? null;
  }
  return out;
}

function refsOf(
  view: InFlightView,
  targets: readonly OpenTargets[],
): Pick<InFlightAreas, 'workItems' | 'changeRequests'> {
  const workItems: InFlightAreas['workItems'] = {};
  for (const item of targets) {
    workItems[item.workItemId] = {
      id: item.workItemId,
      displayNumber: item.displayNumber,
      kind: item.kind,
      title: item.title,
      status: item.status,
    };
  }
  const changeRequests: InFlightAreas['changeRequests'] = {};
  for (const item of view.items) {
    if (item.type !== 'change_request') continue;
    changeRequests[item.id] = changeRequestRef(item);
  }
  return { workItems, changeRequests };
}

function changeRequestRef(
  item: InFlightChangeRequestItem,
): InFlightAreas['changeRequests'][string] {
  return {
    id: item.id,
    displayNumber: item.displayNumber,
    repositoryId: item.repositoryId,
    title: item.title,
    state: item.state,
    workItemId: item.workItemId,
  };
}

let _service: InFlightService | undefined;

export function registerInFlightService(service: InFlightService): void {
  _service = service;
}

export function getInFlightService(): InFlightService {
  if (!_service) {
    throw new Error('InFlightService not wired. Call wireApiPorts() first.');
  }
  return _service;
}

export function resetInFlightService(): void {
  _service = undefined;
}
