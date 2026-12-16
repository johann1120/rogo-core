import { randomUUID } from 'node:crypto';
import { subjectKey } from '../../src/product/core/domain/types.js';
import { InMemoryAreaStore } from '../../src/product/core/ports/__fakes__/InMemoryAreaStore.js';
import { InMemoryFeatureLinkStore } from '../../src/product/core/ports/__fakes__/InMemoryFeatureLinkStore.js';
import { InMemoryFeatureStore } from '../../src/product/core/ports/__fakes__/InMemoryFeatureStore.js';
import { InMemoryIdeaStore } from '../../src/product/core/ports/__fakes__/InMemoryIdeaStore.js';
import { ProductMemory } from '../../src/product/core/ports/__fakes__/ProductMemory.js';
import type { ProductStoresHarness } from './product-stores.harness.js';

export function fakeProductStores(): ProductStoresHarness {
  const memory = new ProductMemory();
  const customerId = randomUUID();
  return {
    customerId,
    otherCustomerId: randomUUID(),
    areas: new InMemoryAreaStore(memory),
    features: new InMemoryFeatureStore(memory),
    ideas: new InMemoryIdeaStore(memory),
    links: new InMemoryFeatureLinkStore(memory),
    seedContent(subject) {
      const now = new Date().toISOString();
      memory.state.descriptions.set(subjectKey(subject), {
        customerId,
        subject,
        body: 'Current description',
        revision: 1,
        updatedAt: now,
      });
      memory.state.revisions.set(`${subjectKey(subject)}:1`, {
        id: randomUUID(),
        customerId,
        subject,
        body: 'Current description',
        revision: 1,
        digest: 'a'.repeat(64),
        by: 'person:a',
        source: 'person',
        sourceNoteIds: [],
        opId: randomUUID(),
        updatedAt: now,
      });
      const id = randomUUID();
      memory.state.notes.set(id, {
        id,
        customerId,
        subject,
        body: 'A note',
        by: 'person:a',
        version: 1,
        createdAt: now,
        updatedAt: now,
      });
      return Promise.resolve();
    },
    content(subject) {
      const key = subjectKey(subject);
      return Promise.resolve({
        description: memory.state.descriptions.get(key)?.body ?? null,
        revisions: [...memory.state.revisions.values()]
          .filter((row) => subjectKey(row.subject) === key)
          .map((row) => row.body),
        notes: [...memory.state.notes.values()]
          .filter((row) => subjectKey(row.subject) === key)
          .map((row) => row.body),
      });
    },
    ops: () => Promise.resolve(structuredClone([...memory.state.attachmentOps.values()])),
    failNextCommit() {
      memory.beforeCommit = () => {
        memory.beforeCommit = undefined;
        throw new Error('injected rollback');
      };
    },
  };
}
