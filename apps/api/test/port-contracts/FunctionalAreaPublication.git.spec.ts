import { describe, expect, it, vi } from 'vitest';
import {
  refreshAreasForPush,
  registerFunctionalAreaStore,
  resetFunctionalAreaStore,
} from '../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../src/organization/core/ports/RepositoryService.port.js';
import { describeFunctionalAreaPublication } from './FunctionalAreaPublication.contract.js';
import { gitPublicationFixture } from './functional-area-publication.git-fixture.js';

describeFunctionalAreaPublication('canonical writer over fake git', gitPublicationFixture);
describe('functional-area repository publication races', () => {
  it('rereads after a refused push and retains a competing default-branch map change', async () => {
    const h = gitPublicationFixture();
    h.git.collision = () => {
      const content =
        'functionalAreas:\n  - id: billing\n    name: Billing\n    purpose: Invoices.\nhubs: []\n';
      h.memory.branchFiles.set(
        `${h.repositoryId}:main`,
        new Map([['_rogo/functional-area-list.yaml', content]]),
      );
      h.git.landOnOrigin(h.repositoryId, 'main', 'Competing map', {
        '_rogo/functional-area-list.yaml': content,
      });
    };
    await expect(
      h.publisher.publish({
        repositoryId: h.repositoryId,
        opId: 'same-operation',
        by: 'person:a',
        kind: 'create',
        definition: { id: 'payments', name: 'Payments', purpose: 'Charge payments.', parent: null },
      }),
    ).resolves.toMatchObject({ status: 'published' });
    expect((await h.read()).map((row) => row.id)).toEqual(['billing', 'payments']);
    expect(h.git.pushCalls).toHaveLength(2);
    expect(h.git.forcedPushes).toEqual([]);
    expect(h.memory.merges).toEqual([]);
    expect(h.memory.worktrees.size).toBe(0);
  });
  it('rereads when another fetch moves origin between rendering and checkout', async () => {
    const h = gitPublicationFixture();
    h.git.checkoutCollision = () => {
      const content =
        'functionalAreas:\n  - id: billing\n    name: Billing\n    purpose: Invoices.\nhubs: []\n';
      h.memory.branchFiles.set(
        `${h.repositoryId}:main`,
        new Map([['_rogo/functional-area-list.yaml', content]]),
      );
      h.git.landOnOrigin(h.repositoryId, 'main', 'Competing map', {
        '_rogo/functional-area-list.yaml': content,
      });
    };
    await expect(
      h.publisher.publish({
        repositoryId: h.repositoryId,
        opId: 'checkout-race',
        by: 'person:a',
        kind: 'create',
        definition: { id: 'payments', name: 'Payments', purpose: 'Charge payments.', parent: null },
      }),
    ).resolves.toMatchObject({ status: 'published' });
    expect((await h.read()).map((row) => row.id)).toEqual(['billing', 'payments']);
    expect(h.git.pushCalls).toHaveLength(1);
    expect(h.memory.worktrees.size).toBe(0);
  });
  it('notifies only after published refresh for both webhook and timer paths', async () => {
    const h = gitPublicationFixture(),
      listener = vi.fn();
    const unsubscribe = h.events.subscribe(listener);
    registerRepositoryService(h.repositories);
    registerFunctionalAreaStore(h.maps);
    try {
      expect(await refreshAreasForPush('owner/repo', 'refs/heads/main')).toBe(true);
      expect(listener).toHaveBeenCalledWith(h.repositoryId);
      expect((await h.maps.get(h.repositoryId))?.headSha).not.toBeNull();
      listener.mockClear();
      await h.maps.refreshAll();
      expect(listener).toHaveBeenCalledWith(h.repositoryId);
      unsubscribe();
      listener.mockClear();
      await h.maps.refresh(h.repositoryId);
      expect(listener).not.toHaveBeenCalled();
    } finally {
      resetRepositoryService();
      resetFunctionalAreaStore();
    }
  });
  it('emits get/refresh/timer notifications after revision publication and isolates callback failure', async () => {
    const h = gitPublicationFixture(),
      order: string[] = [];
    const original = h.revisions.publish.bind(h.revisions);
    vi.spyOn(h.revisions, 'publish').mockImplementation(async (...args) => {
      const answer = await original(...args);
      order.push('published');
      return answer;
    });
    const listener = vi.fn(() => {
      order.push('notified');
    });
    h.events.subscribe(listener);
    const first = await h.maps.get(h.repositoryId);
    expect(first).not.toBeNull();
    expect(order).toEqual(['published', 'notified']);
    await h.maps.get(h.repositoryId);
    expect(listener).toHaveBeenCalledTimes(1);
    await h.maps.refresh(h.repositoryId);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(order).toEqual(['published', 'notified', 'published', 'notified']);
    h.events.subscribe(() => {
      throw new Error('Subscriber unavailable');
    });
    await expect(h.maps.refreshAll()).resolves.toBeUndefined();
    expect(listener).toHaveBeenCalledTimes(3);
    vi.spyOn(h.revisions, 'publish').mockResolvedValueOnce(false);
    await expect(h.maps.refresh(h.repositoryId)).rejects.toMatchObject({
      code: 'stale_code_map_revision',
    });
    expect(listener).toHaveBeenCalledTimes(3);
  });
});
