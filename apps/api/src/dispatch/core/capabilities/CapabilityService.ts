// Capabilities (_plans/initiatives-and-epics/detailed-design-stage4.md, 10): a person groups
// functional areas of a customer's repositories into one, and the same functional area id in
// several repositories is offered. It implements `CapabilityMap`, which the Dashboard and the
// Dispatcher read. Per customer (decision 14): work items, the Dashboard and overlaps are.

import type { Capability, CapabilitySuggestion } from '@rogo/api-schemas';
import {
  type AreaTree,
  resolveTreeIds,
} from '../../../governance/core/code-map-driven-governance/functional-area-store.js';
import type { IOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { CapabilityMap, CapabilityMapEntry } from '../ports/CapabilityMap.port.js';

import { CapabilityRefusedError } from './errors.js';
import type {
  CapabilityWrite,
  ICapabilityStore,
  StoredCapability,
} from './ports/CapabilityStore.port.js';
import { checkMembers, type Trees } from './rules.js';

export interface CapabilityDeps {
  store: ICapabilityStore;
  org: Pick<IOrgDirectory, 'repositoriesOfCustomer'>;
  // A repository's code map as a tree; null for one the store does not know.
  tree: (repositoryId: string) => Promise<AreaTree | null>;
}

function entryOf(stored: StoredCapability): CapabilityMapEntry {
  return { id: stored.id, name: stored.name, members: stored.members.map((m) => ({ ...m })) };
}

export class CapabilityService implements CapabilityMap {
  constructor(private readonly deps: CapabilityDeps) {}

  async of(customerId: string): Promise<CapabilityMapEntry[]> {
    const stored = await this.deps.store.list(customerId);
    return stored.map((c) => entryOf(c));
  }

  // The page: the capabilities with their members named, and the suggestions above them.
  async page(
    customerId: string,
  ): Promise<{ capabilities: Capability[]; suggestions: CapabilitySuggestion[] }> {
    const repositories = await this.deps.org.repositoriesOfCustomer(customerId);
    const names = new Map(repositories.map((r) => [r.id, r.name]));
    const trees = new Map<string, AreaTree>();
    for (const repository of repositories) {
      const tree = await this.deps.tree(repository.id);
      if (tree !== null) trees.set(repository.id, tree);
    }
    const stored = await this.deps.store.list(customerId);
    // A member stored under a former id is named, and taken, as the functional area it became
    // (functional-area-hierarchy 2.4).
    const resolved = (repositoryId: string, id: string): string[] =>
      resolveTreeIds(trees.get(repositoryId), [id]);
    const areaName = (repositoryId: string, id: string): string | null => {
      const current = resolved(repositoryId, id)[0] ?? id;
      return trees.get(repositoryId)?.areas.find((a) => a.id === current)?.name ?? null;
    };
    const capabilities: Capability[] = stored.map((c) => ({
      id: c.id,
      customerId: c.customerId,
      name: c.name,
      purpose: c.purpose,
      members: c.members.map((m) => ({
        ...m,
        repositoryName: names.get(m.repositoryId) ?? m.repositoryId,
        functionalAreaName: areaName(m.repositoryId, m.functionalAreaId),
      })),
      createdBy: c.createdBy,
      updatedAt: c.updatedAt.toISOString(),
    }));
    const taken = new Set(
      stored.flatMap((c) =>
        c.members.flatMap((m) =>
          resolved(m.repositoryId, m.functionalAreaId).map((id) => `${m.repositoryId}:${id}`),
        ),
      ),
    );
    const byArea = new Map<string, { repositoryId: string; name: string }[]>();
    for (const [repositoryId, tree] of trees) {
      for (const area of tree.areas) {
        if (area.crossCutting || taken.has(`${repositoryId}:${area.id}`)) continue;
        byArea.set(area.id, [...(byArea.get(area.id) ?? []), { repositoryId, name: area.name }]);
      }
    }
    const suggestions: CapabilitySuggestion[] = [...byArea]
      .filter(([, found]) => found.length >= 2)
      .map(([functionalAreaId, found]) => ({
        functionalAreaId,
        name: found[0]?.name ?? functionalAreaId,
        members: found.map((f) => ({
          repositoryId: f.repositoryId,
          functionalAreaId,
          repositoryName: names.get(f.repositoryId) ?? f.repositoryId,
        })),
      }))
      .toSorted((a, b) => a.functionalAreaId.localeCompare(b.functionalAreaId));
    return { capabilities, suggestions };
  }

  async create(write: CapabilityWrite, by: string): Promise<StoredCapability> {
    await this.check(write, null);
    return this.deps.store.create(write, by);
  }

  async update(id: string, write: CapabilityWrite): Promise<StoredCapability> {
    const current = await this.deps.store.get(write.customerId, id);
    if (current === null)
      throw new CapabilityRefusedError('NOT_FOUND', `Capability ${id} not found`);
    await this.check(write, id);
    return this.deps.store.update(id, write);
  }

  async delete(customerId: string, id: string): Promise<void> {
    await this.deps.store.delete(customerId, id);
  }

  // The customer's repositories only, and one capability per branch of each code map.
  private async check(write: CapabilityWrite, self: string | null): Promise<void> {
    const customers = await this.deps.org.repositoriesOfCustomer(write.customerId);
    const repositories = new Set(customers.map((r) => r.id));
    const outside = write.members.filter((m) => !repositories.has(m.repositoryId));
    if (outside.length > 0) {
      throw new CapabilityRefusedError(
        'OUTSIDE_CUSTOMER',
        'A member is in a repository of another customer.',
        { members: outside },
      );
    }
    const trees = new Map<string, AreaTree>();
    for (const repositoryId of new Set(write.members.map((m) => m.repositoryId))) {
      const tree = await this.deps.tree(repositoryId);
      if (tree !== null) trees.set(repositoryId, tree);
    }
    const all = await this.of(write.customerId);
    const others = all.filter((c) => c.id !== self);
    checkMembers(write.members, others, trees satisfies Trees);
  }
}

let _service: CapabilityService | undefined;

export function registerCapabilityService(service: CapabilityService): void {
  _service = service;
}

export function getCapabilityService(): CapabilityService {
  if (!_service) throw new Error('CapabilityService not wired. Call wireApiPorts() first.');
  return _service;
}

export function resetCapabilityService(): void {
  _service = undefined;
}
