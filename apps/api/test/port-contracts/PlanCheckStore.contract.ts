// The plan check store's contract (_plans/plans-in-rogo-work-units.md, 4.3), run against each
// implementation: a check is kept once per key — customer, repository, plan path, plan digest and
// context digest — and read back whole, by its key or by its id within its customer.

/* eslint-disable security/detect-non-literal-fs-filename -- the fixtures under test/fixtures/plan-grid */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import type {
  IPlanCheckStore,
  LegacyPlanCheckRecord,
  PlanCheckKeep,
} from '../../src/product/core/ports/PlanCheckStore.port.js';
import { parsePlanGrid } from '../../src/product/core/work/plan-grid.js';

const GRID = parsePlanGrid(
  readFileSync(path.join(import.meta.dirname, '../fixtures/plan-grid/multi-area.md'), 'utf8'),
).grid;

const SCOPE = { clientId: randomUUID(), productId: randomUUID(), projectId: randomUUID() };

function check(over: Partial<PlanCheckKeep> = {}): PlanCheckKeep {
  return {
    scope: SCOPE,
    customerId: randomUUID(),
    repositoryId: randomUUID(),
    planPath: '_plans/invoice-exports.md',
    digest: `sha256:${'a'.repeat(64)}`,
    contextDigest: `sha256:${'b'.repeat(64)}`,
    grid: GRID,
    edges: [{ later: 'W2', earlier: { ref: 'W1' }, why: 'the batch' }],
    errors: [],
    warnings: [{ code: 'phase_too_small', message: 'P2 delivers nothing of its own.', at: 'P2' }],
    fit: {
      status: 'checked',
      answer: {
        newAreas: [],
        workItems: [{ workItem: 'W1', verdict: 'right_size', reason: 'One PR.' }],
      },
    },
    ...over,
  };
}

export function describePlanCheckStoreContract(
  name: string,
  factory: () => {
    port: IPlanCheckStore;
    seedLegacy(record: LegacyPlanCheckRecord): Promise<void>;
    teardown?(): Promise<void>;
  },
): void {
  describe(`PlanCheckStore contract — ${name}`, () => {
    it('keeps a check and reads it back whole, by its key and by its id', async () => {
      const { port } = factory();
      const kept = await port.keep(check());
      expect(kept.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(kept).toMatchObject({
        ...check({ customerId: kept.customerId, repositoryId: kept.repositoryId }),
      });
      expect(Number.isNaN(Date.parse(kept.createdAt))).toBe(false);
      await expect(port.find({ ...kept })).resolves.toEqual(kept);
      await expect(port.get(kept.customerId, kept.id)).resolves.toEqual(kept);
    });

    it('keeps one per key: a second keep returns the first, unchanged', async () => {
      const { port } = factory();
      const first = await port.keep(check());
      const second = await port.keep({
        ...check({ customerId: first.customerId, repositoryId: first.repositoryId }),
        warnings: [],
      });
      expect(second).toEqual(first);
    });

    it('tells keys apart by each part', async () => {
      const { port } = factory();
      const first = await port.keep(check());
      const same = { customerId: first.customerId, repositoryId: first.repositoryId };
      for (const other of [
        check({ ...same, planPath: '_plans/other.md' }),
        check({ ...same, digest: `sha256:${'c'.repeat(64)}` }),
        check({ ...same, contextDigest: `sha256:${'d'.repeat(64)}` }),
        check({ ...same, repositoryId: randomUUID() }),
      ]) {
        await expect(port.find({ ...other })).resolves.toBeNull();
        const kept = await port.keep(other);
        expect(kept.id).not.toBe(first.id);
      }
    });

    it('retains v1 check payloads as explicit raw history without parsing them as current grids', async () => {
      const h = factory(),
        current = check();
      const legacy: LegacyPlanCheckRecord = {
        customerId: current.customerId,
        repositoryId: current.repositoryId,
        planPath: current.planPath,
        digest: current.digest,
        contextDigest: current.contextDigest,
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        formatVersion: 1,
        raw: {
          grid: { features: [{ featureId: randomUUID() }], oldField: 'keep' },
          edges: [{ old: 'edge' }],
          result: { fit: { legacy: 'verdict' }, errors: [{ code: 'unknown_feature' }] },
        },
      };
      await h.seedLegacy(legacy);
      expect(await h.port.get(legacy.customerId, legacy.id)).toEqual(legacy);
      expect(await h.port.find(legacy)).toEqual(legacy);
      await expect(h.port.keep(current)).rejects.toMatchObject({ code: 'PLAN_CHANGED' });
    });

    it('names the customer and project a check belongs to, by its id alone', async () => {
      const { port } = factory();
      const kept = await port.keep(check());
      await expect(port.ownerOf(kept.id)).resolves.toEqual({
        customerId: kept.customerId,
        projectId: SCOPE.projectId,
      });
      await expect(port.ownerOf(randomUUID())).resolves.toBeNull();
    });

    it('finds nothing of another customer', async () => {
      const { port } = factory();
      const kept = await port.keep(check());
      await expect(port.get(randomUUID(), kept.id)).resolves.toBeNull();
      await expect(port.find({ ...kept, customerId: randomUUID() })).resolves.toBeNull();
      await expect(port.get(kept.customerId, randomUUID())).resolves.toBeNull();
    });
  });
}
