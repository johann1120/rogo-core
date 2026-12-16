// The IPlanFileStore port CONTRACT: parse-on-read, whole-file write,
// read-mutate-write as one call, and a malformed file reading as null rather
// than throwing (invariant 9, `plan-phases-and-steps.md`).

import type { PlanFile } from '@rogo/api-schemas';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { IPlanFileStore } from '../../src/change-requests/core/ports/PlanFileStore.port.js';

export interface PlanFileStoreContractHarness {
  port: IPlanFileStore;
  worktreePath: string;
  crDocsDir: string;
  changeRequestId: string;
  readRetained(): Promise<string | null>;
  seedInvalid(): Promise<void>;
  reset(): Promise<void>;
  teardown?(): Promise<void>;
}

function samplePlan(overrides: Partial<PlanFile> = {}): PlanFile {
  return {
    version: 1,
    cr: 'CR-1',
    summary: 'Test plan',
    status: 'planned',
    phases: [
      {
        id: 'P1',
        title: 'Phase one',
        status: 'pending',
        satisfies: ['R1'],
        files: ['src/a.ts'],
        beyondCode: [],
        steps: [
          {
            id: 'S1',
            title: 'Do the thing',
            does: ['Implement it'],
            files: ['src/a.ts'],
            doneMeans: ['It works'],
            after: [],
            status: 'pending',
          },
        ],
      },
    ],
    ...overrides,
  };
}

export function describePortContract(
  name: string,
  factory: () => Promise<PlanFileStoreContractHarness>,
): void {
  describe(`IPlanFileStore contract — ${name}`, () => {
    let h: PlanFileStoreContractHarness;
    beforeAll(async () => {
      h = await factory();
    });
    afterEach(async () => {
      await h.reset();
    });
    afterAll(async () => {
      await h.teardown?.();
    });

    it('reads null when no plan has been written', async () => {
      await expect(h.port.read(h.worktreePath, h.crDocsDir, h.changeRequestId)).resolves.toBeNull();
    });

    it('reads back exactly what was written', async () => {
      const plan = samplePlan();
      await h.port.write(h.worktreePath, h.crDocsDir, plan, h.changeRequestId);
      await expect(h.port.read(h.worktreePath, h.crDocsDir, h.changeRequestId)).resolves.toEqual(
        plan,
      );
    });

    it('write replaces the whole file, not a merge', async () => {
      await h.port.write(
        h.worktreePath,
        h.crDocsDir,
        samplePlan({ summary: 'First' }),
        h.changeRequestId,
      );
      await h.port.write(
        h.worktreePath,
        h.crDocsDir,
        samplePlan({ summary: 'Second' }),
        h.changeRequestId,
      );
      const plan = await h.port.read(h.worktreePath, h.crDocsDir, h.changeRequestId);
      expect(plan?.summary).toBe('Second');
    });

    it('update mutates the object and persists the result', async () => {
      await h.port.write(h.worktreePath, h.crDocsDir, samplePlan(), h.changeRequestId);
      const updated = await h.port.update(
        h.worktreePath,
        h.crDocsDir,
        (plan) => ({
          ...plan,
          status: 'in_progress',
        }),
        h.changeRequestId,
      );
      const retained = await h.readRetained();
      expect(retained).not.toBeNull();
      expect(parse(retained ?? '')).toEqual(updated);
      expect(updated.status).toBe('in_progress');
      await expect(h.port.read(h.worktreePath, h.crDocsDir, h.changeRequestId)).resolves.toEqual(
        updated,
      );
    });

    it('update throws when there is no plan to update', async () => {
      await expect(
        h.port.update(h.worktreePath, h.crDocsDir, (plan) => plan, h.changeRequestId),
      ).rejects.toThrow();
    });

    it('a malformed file reads as null, never throws', async () => {
      await h.seedInvalid();
      await expect(h.port.read(h.worktreePath, h.crDocsDir, h.changeRequestId)).resolves.toBeNull();
    });
  });
}
