import { randomUUID } from 'node:crypto';
import type { ProductSubjectRef } from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  DescriptionWrite,
  IDescriptionStore,
} from '../../src/product/core/ports/DescriptionStore.port.js';

export interface DescriptionContractHarness {
  port: IDescriptionStore;
  teardown?(): Promise<void>;
}
export function descriptionWrite(over: Partial<DescriptionWrite> = {}): DescriptionWrite {
  return {
    customerId: randomUUID(),
    opId: randomUUID(),
    by: 'person@example.com',
    subject: { kind: 'feature', id: randomUUID() },
    body: 'The first description',
    baseRevision: 0,
    source: 'person',
    sourceNoteIds: [],
    ...over,
  };
}
export function describeDescriptionStoreContract(
  name: string,
  factory: () =>
    | IDescriptionStore
    | DescriptionContractHarness
    | Promise<IDescriptionStore | DescriptionContractHarness>,
): void {
  describe(`IDescriptionStore — ${name}`, () => {
    let port: IDescriptionStore;
    let harness: DescriptionContractHarness;
    beforeAll(async () => {
      const built = await factory();
      harness = 'port' in built ? built : { port: built };
      port = harness.port;
    });
    afterAll(async () => {
      await harness.teardown?.();
    });
    it('stores each revision in order with its author, source and source notes', async () => {
      const first = descriptionWrite();
      const saved = await port.write(first);
      const sourceNoteIds = [randomUUID(), randomUUID()];
      const second = {
        ...first,
        opId: randomUUID(),
        body: 'Synthesized from notes',
        baseRevision: 1,
        source: 'ask' as const,
        sourceNoteIds,
      };
      const next = await port.write(second);
      expect(saved.revision).toBe(1);
      expect(next.revision).toBe(2);
      expect(await port.get(first.customerId, first.subject)).toEqual(next);
      const history = await port.revisions(first.customerId, first.subject);
      for (const revision of history) {
        expect(await port.revisionOwner(revision.id)).toEqual({
          customerId: first.customerId,
          subject: first.subject,
        });
      }
      expect(await port.revisionOwner(randomUUID())).toBeNull();
      expect(history.map((r) => r.body)).toEqual([first.body, second.body]);
      expect(history[1]).toMatchObject({
        source: 'ask',
        sourceNoteIds,
        by: first.by,
        opId: second.opId,
      });
      expect(history.every((r) => r.id.length > 0 && r.digest.length === 64)).toBe(true);
    });
    it('replays the original answer after later writes, before checking stale versions', async () => {
      const first = descriptionWrite();
      const saved = await port.write(first);
      await port.write({ ...first, opId: randomUUID(), body: 'Later', baseRevision: 1 });
      expect(await port.write(first)).toEqual(saved);
      expect(await port.revisions(first.customerId, first.subject)).toHaveLength(2);
    });
    it('refuses reuse of an operation for another payload before a stale check', async () => {
      const first = descriptionWrite();
      await port.write(first);
      await expect(port.write({ ...first, body: 'Changed' })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
    });
    it('refuses stale edits with the current description and leaves history intact', async () => {
      const first = descriptionWrite();
      const saved = await port.write(first);
      await expect(
        port.write({ ...first, opId: randomUUID(), body: 'Stale' }),
      ).rejects.toMatchObject({ code: 'STALE', details: { current: saved } });
      expect(await port.get(first.customerId, first.subject)).toEqual(saved);
      expect(await port.revisions(first.customerId, first.subject)).toHaveLength(1);
    });
    it('receipts a no-op and replays it after an intervening edit without adding history', async () => {
      const first = descriptionWrite();
      const saved = await port.write(first);
      const noop = { ...first, opId: randomUUID(), baseRevision: 1 };
      expect(await port.write(noop)).toEqual(saved);
      expect(await port.revisions(first.customerId, first.subject)).toHaveLength(1);
      await port.write({ ...first, opId: randomUUID(), body: 'Later', baseRevision: 1 });
      expect(await port.write(noop)).toEqual(saved);
      await expect(port.write({ ...noop, body: 'Different' })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
    });
    it('restores by appending a revision; the undo itself can be undone', async () => {
      const first = descriptionWrite();
      await port.write(first);
      await port.write({ ...first, opId: randomUUID(), body: 'Second', baseRevision: 1 });
      const undo = {
        customerId: first.customerId,
        by: first.by,
        opId: randomUUID(),
        subject: first.subject,
        revision: 1,
        baseRevision: 2,
      };
      const restored = await port.restore(undo);
      expect(restored).toMatchObject({ body: first.body, revision: 3 });
      expect(
        await port.restore({ ...undo, opId: randomUUID(), revision: 2, baseRevision: 3 }),
      ).toMatchObject({ body: 'Second', revision: 4 });
      expect(await port.restore(undo)).toEqual(restored);
      expect(await port.revisions(first.customerId, first.subject)).toHaveLength(4);
      await expect(port.restore({ ...undo, revision: 2 })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
    });
    it('records an explicit restore even when the retained body is already current', async () => {
      const first = descriptionWrite();
      await port.write(first);
      const restored = await port.restore({
        customerId: first.customerId,
        by: first.by,
        opId: randomUUID(),
        subject: first.subject,
        revision: 1,
        baseRevision: 1,
      });
      expect(restored).toMatchObject({ body: first.body, revision: 2 });
      expect(await port.revisions(first.customerId, first.subject)).toHaveLength(2);
    });
    it('refuses a missing restore revision and a stale restore', async () => {
      const first = descriptionWrite();
      await port.write(first);
      const input = {
        customerId: first.customerId,
        by: first.by,
        opId: randomUUID(),
        subject: first.subject,
        revision: 99,
        baseRevision: 1,
      };
      await expect(port.restore(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(port.restore({ ...input, revision: 1, baseRevision: 0 })).rejects.toMatchObject({
        code: 'STALE',
      });
    });
    it('isolates customers and subject kinds, including a foreign write or restore', async () => {
      const first = descriptionWrite();
      await port.write(first);
      const other = randomUUID();
      expect(await port.get(other, first.subject)).toBeNull();
      expect(await port.revisions(other, first.subject)).toEqual([]);
      await expect(
        port.write({ ...first, opId: randomUUID(), customerId: other }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        port.restore({
          ...first,
          opId: randomUUID(),
          customerId: other,
          revision: 1,
          baseRevision: 1,
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      const project: ProductSubjectRef = { kind: 'project', id: first.subject.id };
      expect(await port.get(first.customerId, project)).toBeNull();
    });
    it('deduplicates concurrent retries and permits only one edit of a base revision', async () => {
      const first = descriptionWrite();
      const replies = await Promise.all([port.write(first), port.write(first)]);
      expect(replies[0]).toEqual(replies[1]);
      const edits = await Promise.allSettled(
        ['A', 'B'].map((body) =>
          port.write({ ...first, opId: randomUUID(), body, baseRevision: 1 }),
        ),
      );
      expect(edits.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const rejected = edits.find((result) => result.status === 'rejected');
      expect(rejected).toMatchObject({ reason: { code: 'STALE' } });
      expect(await port.revisions(first.customerId, first.subject)).toHaveLength(2);
    });
    it('returns copies so caller mutation cannot change rows or stored receipt answers', async () => {
      const first = descriptionWrite({ sourceNoteIds: [randomUUID()] });
      const saved = await port.write(first);
      saved.body = 'mutated';
      saved.subject.id = randomUUID();
      const history = await port.revisions(first.customerId, first.subject);
      const revision = history[0];
      if (revision === undefined) throw new Error('Missing revision');
      revision.sourceNoteIds.push(randomUUID());
      expect((await port.get(first.customerId, first.subject))?.body).toBe(first.body);
      expect((await port.revisions(first.customerId, first.subject))[0]?.sourceNoteIds).toEqual(
        first.sourceNoteIds,
      );
      expect((await port.write(first)).body).toBe(first.body);
    });
  });
}
