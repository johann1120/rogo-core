import type { CrStatus } from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RestateDraftInput } from '../../src/change-requests/core/domain/inputs.js';
import type { IChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';

const restatement: RestateDraftInput = {
  title: 'Restated canonical draft',
  requirements: 'New brief',
  kind: 'feature',
  metadata: {},
  intakeOutput: {},
  functionalAreas: [],
  assignments: [],
  briefSha: null,
};
interface Harness {
  port: IChangeRequestService;
  seed(raw: CrStatus, canonical: CrStatus | null, startedBy?: string): Promise<string>;
  row(id: string): Promise<{ title: string; startedBy: string | null }>;
  dispose(): Promise<void>;
}
export function describeDraftStartClaims(name: string, setup: () => Promise<Harness>): void {
  describe(`${name} canonical draft claims`, () => {
    let h: Harness;
    beforeAll(async () => {
      h = await setup();
    });
    afterAll(async () => {
      await h.dispose();
    });
    for (const canonical of ['implementation', null] as const) {
      it(`refuses restatement without a canonical draft (${String(canonical)})`, async () => {
        const id = await h.seed('draft', canonical);
        expect(await h.port.restateDraft(id, restatement)).toBeNull();
        expect((await h.row(id)).title).toBe('Original');
      });
      it(`refuses start claim without a canonical draft (${String(canonical)})`, async () => {
        const id = await h.seed('draft', canonical);
        expect(await h.port.claimStart(id, 'owner')).toBe(false);
        expect((await h.row(id)).startedBy).toBeNull();
      });
      it(`retains start ownership without a canonical draft (${String(canonical)})`, async () => {
        const id = await h.seed('draft', canonical, 'owner');
        await h.port.releaseStart(id, 'owner');
        expect((await h.row(id)).startedBy).toBe('owner');
      });
    }
    it('restates a canonical draft despite stale terminal compatibility status', async () => {
      const id = await h.seed('completed', 'draft');
      expect(await h.port.restateDraft(id, restatement)).toMatchObject({
        title: restatement.title,
      });
      expect((await h.row(id)).title).toBe(restatement.title);
    });
    it('claims a canonical draft despite stale terminal compatibility status, exactly once', async () => {
      const id = await h.seed('completed', 'draft');
      const results = await Promise.all([
        h.port.claimStart(id, 'one'),
        h.port.claimStart(id, 'two'),
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect((await h.row(id)).startedBy).toBe(results[0] ? 'one' : 'two');
      expect(await h.port.restateDraft(id, restatement)).toBeNull();
    });
    it('only returns the current owner’s canonical draft claim', async () => {
      const id = await h.seed('completed', 'draft', 'owner');
      await h.port.releaseStart(id, 'other');
      expect((await h.row(id)).startedBy).toBe('owner');
      await h.port.releaseStart(id, 'owner');
      expect((await h.row(id)).startedBy).toBeNull();
      expect(await h.port.claimStart(id, 'retry')).toBe(true);
    });
  });
}
