import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INoteStore, NoteAdd } from '../../src/product/core/ports/NoteStore.port.js';

export interface NoteContractHarness {
  port: INoteStore;
  teardown?(): Promise<void>;
}
export function noteAdd(over: Partial<NoteAdd> = {}): NoteAdd {
  return {
    customerId: randomUUID(),
    opId: randomUUID(),
    by: 'person@example.com',
    subject: { kind: 'feature', id: randomUUID() },
    body: 'What we heard',
    ...over,
  };
}
export function describeNoteStoreContract(
  name: string,
  factory: () => INoteStore | NoteContractHarness | Promise<INoteStore | NoteContractHarness>,
): void {
  describe(`INoteStore — ${name}`, () => {
    let port: INoteStore;
    let harness: NoteContractHarness;
    beforeAll(async () => {
      const built = await factory();
      harness = 'port' in built ? built : { port: built };
      port = harness.port;
    });
    afterAll(async () => {
      await harness.teardown?.();
    });
    it('adds a note with author and dates, newest first within one subject', async () => {
      const input = noteAdd();
      const first = await port.add(input);
      const second = await port.add({ ...input, opId: randomUUID(), body: 'Another note' });
      const notes = await port.list(input.customerId, input.subject);
      expect(notes).toHaveLength(2);
      expect(await port.ownerOf(first.id)).toEqual({
        customerId: first.customerId,
        subject: first.subject,
      });
      expect(await port.ownerOf(randomUUID())).toBeNull();
      expect(notes).toEqual(
        [first, second].toSorted(
          (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
        ),
      );
      expect(await port.get(input.customerId, first.id)).toEqual(first);
      expect(first).toMatchObject({ body: input.body, by: input.by, version: 1 });
      expect(Number.isNaN(Date.parse(first.createdAt))).toBe(false);
    });
    it('replays add and edit after intervening writes, before stale validation', async () => {
      const input = noteAdd();
      const first = await port.add(input);
      const edit = {
        customerId: input.customerId,
        id: first.id,
        opId: randomUUID(),
        by: input.by,
        body: 'Edited',
        baseVersion: 1,
      };
      const updated = await port.edit(edit);
      await port.edit({ ...edit, opId: randomUUID(), body: 'Later', baseVersion: 2 });
      expect(await port.add(input)).toEqual(first);
      expect(await port.edit(edit)).toEqual(updated);
      expect(await port.list(input.customerId, input.subject)).toHaveLength(1);
    });
    it('rejects an operation reused across commands or with another payload first', async () => {
      const input = noteAdd();
      const note = await port.add(input);
      await expect(port.add({ ...input, body: 'Other' })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
      await expect(port.edit({ ...input, id: note.id, baseVersion: 0 })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
    });
    it('versions edits, moves and deletes and refuses stale mutations', async () => {
      const input = noteAdd();
      const first = await port.add(input);
      const command = {
        customerId: input.customerId,
        id: first.id,
        by: input.by,
        opId: randomUUID(),
        baseVersion: 1,
      };
      const edited = await port.edit({ ...command, body: 'Edited', by: 'another@example.com' });
      expect(edited).toMatchObject({ version: 2, by: 'another@example.com' });
      await expect(
        port.edit({ ...command, opId: randomUUID(), body: 'Stale' }),
      ).rejects.toMatchObject({ code: 'STALE', details: { current: edited } });
      await expect(
        port.move({ ...command, opId: randomUUID(), toSubject: input.subject }),
      ).rejects.toMatchObject({ code: 'STALE' });
      await expect(port.delete({ ...command, opId: randomUUID() })).rejects.toMatchObject({
        code: 'STALE',
      });
    });
    it('moves without losing identity, body or creation time; replays the move after another edit', async () => {
      const input = noteAdd();
      const first = await port.add(input);
      const toSubject = { kind: 'idea' as const, id: randomUUID() };
      const command = {
        customerId: input.customerId,
        id: first.id,
        by: input.by,
        opId: randomUUID(),
        baseVersion: 1,
        toSubject,
      };
      const moved = await port.move(command);
      expect(moved).toMatchObject({
        id: first.id,
        body: first.body,
        createdAt: first.createdAt,
        version: 2,
        subject: toSubject,
      });
      expect(await port.list(input.customerId, input.subject)).toEqual([]);
      expect(await port.list(input.customerId, toSubject)).toEqual([moved]);
      await port.edit({ ...command, opId: randomUUID(), baseVersion: 2, body: 'After move' });
      expect(await port.move(command)).toEqual(moved);
    });
    it('deletes once and replays even after the note is gone', async () => {
      const input = noteAdd();
      const first = await port.add(input);
      const command = {
        customerId: input.customerId,
        id: first.id,
        by: input.by,
        opId: randomUUID(),
        baseVersion: 1,
      };
      expect(await port.delete(command)).toEqual(first);
      expect(await port.delete(command)).toEqual(first);
      expect(await port.get(input.customerId, first.id)).toBeNull();
      expect(await port.list(input.customerId, input.subject)).toEqual([]);
      await expect(port.delete({ ...command, baseVersion: 2 })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
      await expect(port.delete({ ...command, opId: randomUUID() })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });
    it('isolates customer reads and every mutation', async () => {
      const input = noteAdd();
      const first = await port.add(input);
      const customerId = randomUUID();
      expect(await port.get(customerId, first.id)).toBeNull();
      expect(await port.list(customerId, input.subject)).toEqual([]);
      const command = {
        customerId,
        id: first.id,
        by: input.by,
        opId: randomUUID(),
        baseVersion: 1,
      };
      await expect(port.edit({ ...command, body: 'Foreign' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await expect(port.move({ ...command, toSubject: input.subject })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await expect(port.delete(command)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(await port.get(input.customerId, first.id)).toEqual(first);
    });
    it('deduplicates concurrent creates and allows only one edit per base version', async () => {
      const input = noteAdd();
      const [first, replay] = await Promise.all([port.add(input), port.add(input)]);
      expect(first).toEqual(replay);
      const results = await Promise.allSettled(
        ['A', 'B'].map((body) =>
          port.edit({
            customerId: input.customerId,
            id: first.id,
            by: input.by,
            opId: randomUUID(),
            baseVersion: 1,
            body,
          }),
        ),
      );
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { code: 'STALE' },
      });
      expect(await port.list(input.customerId, input.subject)).toHaveLength(1);
    });
    it('copies reads, writes and receipt answers', async () => {
      const input = noteAdd();
      const first = await port.add(input);
      const id = first.id;
      first.body = 'Changed by caller';
      first.subject.id = randomUUID();
      const read = await port.get(input.customerId, id);
      if (read === null) throw new Error('Missing note');
      read.body = 'Changed read';
      expect((await port.get(input.customerId, id))?.body).toBe(input.body);
      expect((await port.add(input)).subject).toEqual(input.subject);
    });
  });
}
