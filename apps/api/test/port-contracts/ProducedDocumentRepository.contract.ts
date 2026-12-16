import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IProducedDocumentRepository } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';

export interface ProducedDocumentHarness {
  documents: IProducedDocumentRepository;
  crId: string;
  otherCrId: string;
  recordIds: readonly [string, string];
  teardown?(): Promise<void>;
}
export function producedDocumentContract(
  name: string,
  setup: () => Promise<ProducedDocumentHarness>,
): void {
  describe(`Produced document revisions — ${name}`, () => {
    let h: ProducedDocumentHarness;
    beforeAll(async () => {
      h = await setup();
    });
    afterAll(async () => {
      await h.teardown?.();
    });
    it('retains full versions after the same step/cycle path is reused by a redo', async () => {
      const path = 'steps/developer/cycle-1/result.md';
      const original = `first version ${'x'.repeat(300_000)}`;
      await h.documents.save(h.crId, h.recordIds[0], path, original);
      await h.documents.save(h.crId, h.recordIds[1], path, 'replacement generation');
      expect((await h.documents.latest(h.crId, path))?.content).toBe('replacement generation');
      expect((await h.documents.history(h.crId, path)).map((row) => row.content)).toEqual([
        original,
        'replacement generation',
      ]);
      expect(
        (await h.documents.byRecord(h.crId, h.recordIds[0], 'steps/')).map((row) => row.content),
      ).toEqual([original]);
      expect(await h.documents.byRecord(h.otherCrId, h.recordIds[0])).toEqual([]);
      expect(await h.documents.byRecord(h.crId, h.recordIds[0], 'another/')).toEqual([]);
    });
    it('an identical retry creates no revision and cannot replace a newer latest value', async () => {
      const path = 'design/design.md';
      await h.documents.save(h.crId, h.recordIds[0], path, 'before');
      await h.documents.save(h.crId, h.recordIds[1], path, 'after');
      const revisions = await h.documents.history(h.crId, path);
      await h.documents.save(h.crId, h.recordIds[0], path, 'before');
      expect(await h.documents.history(h.crId, path)).toEqual(revisions);
      expect((await h.documents.latest(h.crId, path))?.content).toBe('after');
    });
    it('retains unattributed captures and each record association of identical bytes', async () => {
      const path = 'external/result.md';
      await h.documents.save(h.crId, null, path, 'external first');
      await h.documents.save(h.crId, null, path, 'external second');
      await h.documents.save(h.crId, null, path, 'external second');
      await h.documents.save(h.crId, h.recordIds[0], path, 'external second');
      expect(
        (await h.documents.history(h.crId, path)).map((row) => [row.activityRecordId, row.content]),
      ).toEqual([
        [null, 'external first'],
        [null, 'external second'],
        [h.recordIds[0], 'external second'],
      ]);
    });
    it('distinguishes an intentional return to earlier bytes from a delayed retry', async () => {
      const path = 'external/intent.md';
      await h.documents.save(h.crId, null, path, 'A', 'edit-1');
      await h.documents.save(h.crId, null, path, 'B', 'edit-2');
      await h.documents.save(h.crId, null, path, 'A', 'edit-1');
      expect((await h.documents.latest(h.crId, path))?.content).toBe('B');
      await h.documents.save(h.crId, null, path, 'A', 'edit-3');
      const history = await h.documents.history(h.crId, path);
      expect(history.map((row) => [row.content, row.writeIntentId])).toEqual([
        ['A', 'edit-1'],
        ['B', 'edit-2'],
        ['A', 'edit-3'],
      ]);
      await h.documents.save(h.crId, null, path, 'B', 'edit-2');
      await h.documents.save(h.crId, null, path, 'A', 'edit-3');
      expect(await h.documents.history(h.crId, path)).toEqual(history);
      expect((await h.documents.latest(h.crId, path))?.content).toBe('A');
    });
    it('selects immutable metadata without content, intersecting exact paths and record owners', async () => {
      const path = 'metadata/design.md';
      const anotherPath = 'metadata/plan.yaml';
      const first = await h.documents.save(h.crId, h.recordIds[0], path, 'first design');
      const second = await h.documents.save(h.crId, h.recordIds[1], path, 'accepted design');
      await h.documents.save(h.crId, h.recordIds[0], anotherPath, 'plan');
      await h.documents.save(h.crId, null, path, 'external capture');
      const selected = await h.documents.revisionMetadata(h.crId, {
        paths: [path],
        recordIds: h.recordIds,
      });
      expect(selected.map((row) => row.id)).toEqual([first, second]);
      const history = await h.documents.history(h.crId, path);
      expect(selected).toEqual(
        history.slice(0, 2).map(({ content: _content, ...metadata }) => metadata),
      );
      expect(selected.every((row) => !('content' in row))).toBe(true);
      expect(await h.documents.revisionMetadata(h.otherCrId, { paths: [path] })).toEqual([]);
      expect(await h.documents.revisionMetadata(h.crId, { paths: [] })).toEqual([]);
      expect(await h.documents.revisionMetadata(h.crId, { recordIds: [] })).toEqual([]);
      expect(
        (await h.documents.revisionMetadata(h.crId, { paths: [path] })).map(
          (row) => row.activityRecordId,
        ),
      ).toEqual([h.recordIds[0], h.recordIds[1], null]);
      expect((await h.documents.revisionMetadata(h.crId)).map((row) => row.sequence)).toEqual(
        (await h.documents.revisionMetadata(h.crId))
          .map((row) => row.sequence)
          .toSorted((a, b) => a - b),
      );
    });
  });
}
