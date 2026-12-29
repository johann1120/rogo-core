// The plan filing store's contract (_plans/plans-in-rogo-work-units.md, 5.6), run against each
// implementation: a plan identity reserved once, completed once, its filings listed by plan file
// oldest first, nothing of another customer.

import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import type {
  IPlanFilingStore,
  LegacyPlanFilingRecord,
  PlanFiled,
} from '../../src/product/core/ports/PlanFilingStore.port.js';

const FILED: PlanFiled = {
  formatVersion: 2,
  areas: [{ ref: 'A1', areaId: randomUUID(), created: true }],
  workItems: [{ ref: 'W1', workItemId: randomUUID(), created: true }],
  dependencies: [],
};

function identity(customerId = randomUUID(), repositoryId = randomUUID()) {
  return {
    customerId,
    repositoryId,
    planPath: '_plans/invoice-exports.md',
    digest: `sha256:${'a'.repeat(64)}`,
    checkId: randomUUID(),
    by: 'ada@example.com',
  };
}

export function describePlanFilingStoreContract(
  name: string,
  factory: () => {
    port: IPlanFilingStore;
    seedLegacy(record: LegacyPlanFilingRecord): Promise<void>;
  },
): void {
  describe(`PlanFilingStore contract — ${name}`, () => {
    it('reserves a plan identity once', async () => {
      const { port } = factory();
      const id = identity();
      const first = await port.reserve(id);
      expect(first.reserved).toBe(true);
      expect(first.filing).toMatchObject({ ...id, status: 'filing', filed: null, filedAt: null });
      const second = await port.reserve({ ...id, checkId: randomUUID(), by: 'bo@example.com' });
      expect(second).toEqual({ filing: first.filing, reserved: false });
    });

    it('inventories unfinished v1 filings, atomically blocks new commands and retains untouched history', async () => {
      const h = factory(),
        key = identity();
      const legacy: LegacyPlanFilingRecord = {
        ...key,
        id: randomUUID(),
        formatVersion: 1,
        status: 'filing',
        filed: null,
        createdAt: new Date().toISOString(),
        filedAt: null,
      };
      await h.seedLegacy(legacy);
      expect(await h.port.unfinished(key.customerId)).toEqual([legacy]);
      expect(await h.port.unfinished(randomUUID())).toEqual([]);
      await expect(
        h.port.reserve({
          ...identity(key.customerId, key.repositoryId),
          planPath: '_plans/new.md',
        }),
      ).rejects.toMatchObject({ code: 'PLAN_CHANGED' });
      await expect(h.port.complete(key.customerId, legacy.id, FILED)).rejects.toMatchObject({
        code: 'PLAN_CHANGED',
      });
      const raw = {
        features: [{ featureId: randomUUID() }],
        workItems: [{ workItemId: randomUUID() }],
        dependencies: [{ old: 'receipt' }],
        extra: 'retained',
      };
      const done: LegacyPlanFilingRecord = {
        ...legacy,
        status: 'filed',
        filed: raw,
        filedAt: new Date().toISOString(),
      };
      await h.seedLegacy(done);
      expect(await h.port.ofPlan(key.customerId, key.repositoryId, key.planPath)).toEqual([done]);
      expect(await h.port.unfinished(key.customerId)).toEqual([]);
      expect(
        (
          await h.port.reserve({
            ...identity(key.customerId, key.repositoryId),
            planPath: '_plans/new.md',
          })
        ).filing.formatVersion,
      ).toBe(2);
    });

    it('completes once, with what it filed', async () => {
      const { port } = factory();
      const { filing } = await port.reserve(identity());
      const done = await port.complete(filing.customerId, filing.id, FILED);
      expect(done.completed).toBe(true);
      expect(done.filing).toMatchObject({ id: filing.id, status: 'filed', filed: FILED });
      expect(done.filing.filedAt).not.toBeNull();
      const again = await port.complete(filing.customerId, filing.id, {
        ...FILED,
        workItems: [],
      });
      expect(again).toEqual({ filing: done.filing, completed: false });
    });

    it("lists one plan file's filings, every digest, oldest first, and none of another customer", async () => {
      const { port } = factory();
      const id = identity();
      const first = await port.reserve(id);
      const second = await port.reserve({ ...id, digest: `sha256:${'b'.repeat(64)}` });
      await port.reserve({ ...id, planPath: '_plans/other.md' });
      const listed = await port.ofPlan(id.customerId, id.repositoryId, id.planPath);
      expect(listed.map((f) => f.id)).toEqual([first.filing.id, second.filing.id]);
      await expect(port.ofPlan(randomUUID(), id.repositoryId, id.planPath)).resolves.toEqual([]);
      await expect(port.complete(randomUUID(), first.filing.id, FILED)).rejects.toThrow();
    });
  });
}
