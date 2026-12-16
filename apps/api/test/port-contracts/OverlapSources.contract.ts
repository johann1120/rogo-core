import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  IOverlapSourceContentReader,
  IOverlapSourceReader,
} from '../../src/dispatch/core/ports/OverlapSources.port.js';

export interface OverlapSourcesHarness {
  reader: IOverlapSourceReader & IOverlapSourceContentReader;
  crId: string;
  changeBrief: (brief: string) => Promise<void>;
  teardown?: () => Promise<void>;
}
export function overlapSourcesContract(
  name: string,
  setup: () => Promise<OverlapSourcesHarness>,
): void {
  describe(`Overlap source fencing — ${name}`, () => {
    let h: OverlapSourcesHarness;
    beforeAll(async () => {
      h = await setup();
    });
    afterAll(async () => {
      await h.teardown?.();
    });
    it('captures stable metadata without evidence bodies and refuses a foreign CR', async () => {
      const first = await h.reader.capture(h.crId);
      expect(first).not.toBeNull();
      expect(await h.reader.capture(h.crId)).toEqual(first);
      expect(await h.reader.capture('00000000-0000-4000-8000-000000000000')).toBeNull();
      expect(await h.reader.delivery(h.crId, '00000000-0000-4000-8000-000000000000')).toBeNull();
      expect(first?.sources.brief).toEqual(
        expect.objectContaining({ contentHash: expect.any(String) }),
      );
      expect(JSON.stringify(first)).not.toContain('original brief');
    });
    it('a document-only edit immediately fences the old publication token', async () => {
      const before = await h.reader.capture(h.crId);
      if (before === null) throw new Error('Missing capture');
      await h.changeBrief('changed brief');
      const after = await h.reader.capture(h.crId);
      expect(after?.identity.sourceVersion).not.toBe(before.identity.sourceVersion);
      let published = false;
      expect(
        await h.reader.publishIfCurrent(h.crId, before.identity, () => {
          published = true;
          return Promise.resolve();
        }),
      ).toBe(false);
      expect(published).toBe(false);
      expect(await h.reader.brief(h.crId)).toBe('changed brief');
    });
    it('current publication runs once, and an exception releases its source lock', async () => {
      const current = await h.reader.capture(h.crId);
      if (current === null) throw new Error('Missing capture');
      await expect(
        h.reader.publishIfCurrent(h.crId, current.identity, () =>
          Promise.reject(new Error('publication failed')),
        ),
      ).rejects.toThrow('publication failed');
      let calls = 0;
      expect(
        await h.reader.publishIfCurrent(h.crId, current.identity, () => {
          calls += 1;
          return Promise.resolve();
        }),
      ).toBe(true);
      expect(calls).toBe(1);
      await h.changeBrief('after failed publication');
      expect(await h.reader.brief(h.crId)).toBe('after failed publication');
    });
  });
}
