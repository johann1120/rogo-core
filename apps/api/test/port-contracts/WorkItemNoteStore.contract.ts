import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IWorkItemNoteStore } from '../../src/work-tracking/core/work-items/ports/WorkItemNoteStore.port.js';

interface Fixture {
  store: IWorkItemNoteStore;
  customerId: string;
  workItems: [string, string];
  teardown?: () => Promise<void>;
}

export function describeWorkItemNoteStore(name: string, setup: () => Fixture | Promise<Fixture>) {
  describe(`IWorkItemNoteStore — ${name}`, () => {
    let f: Fixture;
    beforeAll(async () => {
      f = await setup();
    });
    afterAll(async () => {
      await f.teardown?.();
    });
    const note = (body: string, opId: string = randomUUID(), workItemId = f.workItems[0]) => ({
      workItemId,
      customerId: f.customerId,
      body,
      createdBy: 'site:ada',
      opId,
    });

    it('keeps a work item’s notes oldest first, trimmed, per work item and customer', async () => {
      const first = await f.store.add(note('  First  '));
      const second = await f.store.add(note('Second'));
      const elsewhere = await f.store.add(note('Elsewhere', randomUUID(), f.workItems[1]));
      expect(first).toMatchObject({
        workItemId: f.workItems[0],
        customerId: f.customerId,
        body: 'First',
        createdBy: 'site:ada',
      });
      expect(first.createdAt).toBeInstanceOf(Date);
      expect(first).not.toHaveProperty('opId');
      const [mine, theirs] = f.workItems;
      expect(await f.store.ofWorkItem(f.customerId, mine)).toEqual([first, second]);
      expect(await f.store.ofWorkItem(f.customerId, theirs)).toEqual([elsewhere]);
      expect(await f.store.ofWorkItem(randomUUID(), mine)).toEqual([]);
    });

    it('answers a retried add with the first note, and refuses another note on its operation', async () => {
      const opId = randomUUID();
      const [mine, theirs] = f.workItems;
      const before = await f.store.ofWorkItem(f.customerId, theirs);
      const first = await f.store.add(note('Once', opId, theirs));
      const [a, b] = await Promise.all([
        f.store.add(note('Once', opId, theirs)),
        f.store.add(note('Once', opId, theirs)),
      ]);
      expect([a, b]).toEqual([first, first]);
      expect(await f.store.ofWorkItem(f.customerId, theirs)).toHaveLength(before.length + 1);
      await expect(f.store.add(note('Other', opId, theirs))).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
      await expect(
        f.store.add({ ...note('Once', opId, theirs), createdBy: 'site:grace' }),
      ).rejects.toMatchObject({ code: 'OP_MISMATCH' });
      const same = await f.store.add(note('Once', opId, mine));
      expect(same.id).not.toBe(first.id);
    });

    it('removes a note of its work item and customer only, once', async () => {
      const [mine, theirs] = f.workItems;
      const kept = await f.store.add(note('Kept'));
      const gone = await f.store.add(note('Gone'));
      expect(await f.store.remove(randomUUID(), mine, gone.id)).toBeNull();
      expect(await f.store.remove(f.customerId, theirs, gone.id)).toBeNull();
      expect(await f.store.remove(f.customerId, mine, gone.id)).toEqual(gone);
      expect(await f.store.remove(f.customerId, mine, gone.id)).toBeNull();
      const left = await f.store.ofWorkItem(f.customerId, mine);
      expect(left).toContainEqual(kept);
      expect(left.map((row) => row.id)).not.toContain(gone.id);
    });

    it('refuses an empty or oversized note and an unknown or foreign work item', async () => {
      for (const body of ['', '   ', 'x'.repeat(10_001)])
        await expect(f.store.add(note(body))).rejects.toMatchObject({ code: 'INVALID_NOTE' });
      await expect(f.store.add(note('No op', ' '))).rejects.toMatchObject({
        code: 'INVALID_NOTE',
      });
      await expect(f.store.add(note('Nowhere', randomUUID(), randomUUID()))).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await expect(
        f.store.add({ ...note('Foreign'), customerId: randomUUID() }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
  });
}
