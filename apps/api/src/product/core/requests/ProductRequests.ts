import type { WorkItemInput } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import type { RequestWrites } from '../../../work-tracking/core/ports/RequestWrites.port.js';
import type { ProductWorkLink } from '../domain/types.js';
import type { IFeatureLinkStore, RequestChange } from '../ports/FeatureLinkStore.port.js';
import type { ProductRequestStore } from '../ports/ProductRequestStore.port.js';
import { ProductError } from '../subjects/errors.js';

export interface RequestPart {
  projectId: string;
  title: string;
  text: string;
  functionalAreas: WorkItemInput['functionalAreas'];
  after: string[];
}

export class ProductRequests {
  constructor(private readonly store: ProductRequestStore) {}

  static version(links: readonly ProductWorkLink[], timestamps: ReadonlyMap<string, string>) {
    const revisions = links
      .map((link) => [link.workItemId, link.version, timestamps.get(link.workItemId)] as const)
      .toSorted(([a], [b]) => a.localeCompare(b));
    return sha256(canonicalJson(revisions));
  }

  static edit(
    store: Pick<IFeatureLinkStore, 'editRequest'>,
    writes: Pick<RequestWrites, 'edit'>,
    input: RequestChange,
    projects: readonly string[],
  ) {
    return store.editRequest(input, async (tx, links) => {
      if (
        !links.some((link) => link.workItemId === input.requestId) ||
        links.some((link) => !projects.includes(link.projectId))
      )
        throw new ProductError('NOT_FOUND', 'Request unavailable');
      await writes.edit(tx, {
        customerId: input.customerId,
        title: input.title,
        text: input.text,
        ids: links.map((link) => link.workItemId),
        check: (dates) => {
          if (ProductRequests.version(links, dates) !== input.version)
            throw new ProductError('STALE', 'Request changed');
        },
      });
    });
  }

  static validate(parts: readonly RequestPart[]) {
    const pending = new Map(parts.map((part) => [part.projectId, part.after]));
    if (parts.length === 0 || pending.size !== parts.length)
      throw new ProductError('SYNC_CONFLICT', 'Choose each project once');
    const done = new Set<string>();
    while (pending.size > 0) {
      const next = [...pending].find(([, after]) => after.every((id) => done.has(id)));
      if (!next) throw new ProductError('SYNC_CONFLICT', 'Invalid part order');
      done.add(next[0]);
      pending.delete(next[0]);
    }
  }

  async membership(customerId: string, productId: string, viewer: Viewer) {
    const links = await this.store.ofProduct(customerId, productId, viewer);
    const groups = new Map<string, ProductWorkLink[]>();
    const ids = new Map<string, string>();
    for (const link of links) {
      const id = link.requestId;
      ids.set(link.workItemId, id);
      const group = groups.get(id) ?? [];
      group.push(link);
      groups.set(id, group);
    }
    const root = (id: string) => ids.get(id) ?? id;
    const members = (id: string) =>
      (groups.get(root(id)) ?? []).toSorted(
        (a, b) =>
          Number(b.workItemId === root(id)) - Number(a.workItemId === root(id)) ||
          a.workItemId.localeCompare(b.workItemId),
      );
    return { links, root, members };
  }
}
