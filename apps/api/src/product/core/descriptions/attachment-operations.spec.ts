import { describe, expect, it } from 'vitest';
import { InMemoryDescriptionStore } from '../ports/__fakes__/InMemoryDescriptionStore.js';
import { ProductMemory } from '../ports/__fakes__/ProductMemory.js';

// The fake's atomic write models the same retained-reference outbox transaction.
describe('description attachment retention', () => {
  it('rolls back pins with a failed save; a retry pins revision and subject once', async () => {
    const memory = new ProductMemory();
    const store = new InMemoryDescriptionStore(memory);
    const fileId = '00000000-0000-4000-8000-000000000001';
    const input = {
      customerId: 'customer',
      opId: 'save',
      by: 'person',
      subject: { kind: 'feature' as const, id: 'feature' },
      body: `![proof](attachment:${fileId})`,
      baseRevision: 0,
      source: 'person' as const,
      sourceNoteIds: [],
    };
    memory.beforeCommit = () => {
      throw new Error('injected');
    };
    await expect(store.write(input)).rejects.toThrow('injected');
    expect(memory.state.attachmentOps.size).toBe(0);
    expect(await store.get(input.customerId, input.subject)).toBeNull();
    memory.beforeCommit = undefined;
    await store.write(input);
    const revisions = await store.revisions(input.customerId, input.subject);
    expect([...memory.state.attachmentOps.values()]).toMatchObject([
      { fileIds: [fileId], op: 'link', toKind: 'description_revision', toId: revisions[0]?.id },
      { fileIds: [fileId], op: 'link', toKind: 'feature', toId: 'feature' },
    ]);
    await store.write(input);
    await store.write({ ...input, opId: 'no-op', baseRevision: 1 });
    expect(memory.state.attachmentOps.size).toBe(2);
    await store.restore({ ...input, opId: 'restore', revision: 1, baseRevision: 1 });
    expect(memory.state.attachmentOps.size).toBe(4);
  });
});
