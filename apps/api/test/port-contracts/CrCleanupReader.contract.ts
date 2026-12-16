// The CrCleanupReader port CONTRACT (box-disk-maintenance 5.8): what every
// adapter must say about this stack's change requests — the rows among some
// ids (nothing for an id that is not one), the rows with a worktree by status,
// each failed one with the moment it last failed (not a later edit), each
// cancelled one with the moment it was cancelled, and
// Temporal's word on its workflow. Run against the fake in `pnpm check`
// (CrCleanupReader.fake.spec.ts) and against PrismaCrCleanupReader on the e2e
// database in `check:all`
// (test/e2e/change-requests/cr-cleanup-reader.contract.e2e.spec.ts).

import { randomUUID } from 'node:crypto';

import type { CrStatus } from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type {
  CrCleanupReader,
  CrWorkflowState,
} from '../../src/change-requests/core/ports/CrCleanupReader.port.js';

export interface SeededCr {
  readonly id: string;
  readonly repositoryId: string;
  readonly repoName: string;
  readonly crNumber: number;
  readonly slug: string;
  readonly featureBranchName: string | null;
}

export interface CrCleanupReaderContractHarness {
  port: CrCleanupReader;
  // A change request in `status`; a worktree path means its branch was cut
  // (it then has a branch name too).
  seed(status: CrStatus, worktreePath: string | null): Promise<SeededCr>;
  // The row moves to `toStatus`, recorded as happening at `at`.
  transition(crId: string, toStatus: CrStatus, at: Date): Promise<void>;
  // Any later edit of the row that is not a status change.
  edit(crId: string): Promise<void>;
  // What Temporal says of this CR's workflow from now on; never set, it has
  // never heard of it.
  setWorkflow(crId: string, state: CrWorkflowState): void;
  teardown?(): Promise<void>;
}

const DAY = 86_400_000;
const T0 = new Date('2026-09-01T09:00:00.000Z');
// When a seeded `failed` or `cancelled` CR ended.
export const INITIAL_FAILURE_AT = T0;
const days = (n: number): Date => new Date(T0.getTime() + n * DAY);

export function describeCrCleanupReaderContract(
  name: string,
  factory: () => Promise<CrCleanupReaderContractHarness>,
): void {
  describe(`CrCleanupReader contract — ${name}`, () => {
    let h: CrCleanupReaderContractHarness;

    beforeAll(async () => {
      h = await factory();
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it('answers the rows among the ids, with what the reaper needs of each', async () => {
      const cr = await h.seed('completed', '/wt/contract-a');
      const [row] = await h.port.byIds([cr.id]);
      expect(row).toEqual({
        id: cr.id,
        repositoryId: cr.repositoryId,
        repoName: cr.repoName,
        crNumber: cr.crNumber,
        slug: cr.slug,
        status: 'completed',
        worktreePath: '/wt/contract-a',
        featureBranchName: cr.featureBranchName,
        failedAt: null,
        cancelledAt: null,
      });
    });

    it('leaves out an id that is no CR here, one that is not a uuid, and repeats', async () => {
      const cr = await h.seed('cancelled', null);
      const rows = await h.port.byIds([cr.id, randomUUID(), 'not-a-uuid', '', cr.id]);
      expect(rows.map((r) => r.id)).toEqual([cr.id]);
      expect(await h.port.byIds([])).toEqual([]);
    });

    it('a failed CR carries its newest failure, and an edit after it does not move it', async () => {
      const cr = await h.seed('implementation', '/wt/contract-b');
      await h.transition(cr.id, 'failed', days(0));
      await h.transition(cr.id, 'implementation', days(1));
      await h.transition(cr.id, 'failed', days(2));
      await h.edit(cr.id);
      const [row] = await h.port.byIds([cr.id]);
      expect(row?.status).toBe('failed');
      expect(row?.failedAt?.getTime()).toBe(days(2).getTime());
    });

    it('a CR that failed once and moved on has no failure time', async () => {
      const cr = await h.seed('implementation', '/wt/contract-c');
      await h.transition(cr.id, 'failed', days(0));
      await h.transition(cr.id, 'cancelled', days(1));
      const [row] = await h.port.byIds([cr.id]);
      expect(row).toMatchObject({ status: 'cancelled', failedAt: null });
      expect(row?.cancelledAt?.getTime()).toBe(days(1).getTime());
    });

    it('a cancelled CR carries the moment it was cancelled; a completed one has none', async () => {
      const cancelled = await h.seed('cancelled', '/wt/contract-g');
      const completed = await h.seed('completed', '/wt/contract-h');
      const rows = await h.port.byIds([cancelled.id, completed.id]);
      expect(rows.find((r) => r.id === cancelled.id)).toMatchObject({
        status: 'cancelled',
        failedAt: null,
        cancelledAt: INITIAL_FAILURE_AT,
      });
      expect(rows.find((r) => r.id === completed.id)).toMatchObject({ cancelledAt: null });
    });

    it('a CR cancelled and then restarted has no cancel time', async () => {
      const cr = await h.seed('implementation', '/wt/contract-i');
      await h.transition(cr.id, 'cancelled', days(0));
      await h.transition(cr.id, 'implementation', days(1));
      const [row] = await h.port.byIds([cr.id]);
      expect(row).toMatchObject({ status: 'implementation', failedAt: null, cancelledAt: null });
    });

    it('a seeded failed checkpoint has its canonical failure time without an event', async () => {
      const cr = await h.seed('failed', '/wt/contract-d');
      const [row] = await h.port.byIds([cr.id]);
      expect(row).toMatchObject({ status: 'failed', failedAt: INITIAL_FAILURE_AT });
    });

    it('lists by status only the rows with a worktree recorded', async () => {
      const withTree = await h.seed('cancelled', '/wt/contract-e');
      const without = await h.seed('cancelled', null);
      const failed = await h.seed('implementation', '/wt/contract-f');
      await h.transition(failed.id, 'failed', days(3));

      const cancelled = (await h.port.withWorktreeByStatus(['cancelled'])).map((r) => r.id);
      expect(cancelled).toContain(withTree.id);
      expect(cancelled).not.toContain(without.id);
      expect(cancelled).not.toContain(failed.id);
      const cancelledRows = await h.port.withWorktreeByStatus(['cancelled']);
      expect(cancelledRows.find((r) => r.id === withTree.id)?.cancelledAt).toEqual(
        INITIAL_FAILURE_AT,
      );

      const failedRows = await h.port.withWorktreeByStatus(['failed']);
      expect(failedRows.find((r) => r.id === failed.id)?.failedAt?.getTime()).toBe(
        days(3).getTime(),
      );
      expect(await h.port.withWorktreeByStatus([])).toEqual([]);
    });

    it('says what Temporal says of the workflow; one it never heard of is closed', async () => {
      const open = await h.seed('implementation', null);
      const closed = await h.seed('implementation', null);
      const unsure = await h.seed('implementation', null);
      const unheard = await h.seed('implementation', null);
      h.setWorkflow(open.id, 'open');
      h.setWorkflow(closed.id, 'closed');
      h.setWorkflow(unsure.id, 'unknown');
      expect(await h.port.workflowState(open.id)).toBe('open');
      expect(await h.port.workflowState(closed.id)).toBe('closed');
      expect(await h.port.workflowState(unsure.id)).toBe('unknown');
      expect(await h.port.workflowState(unheard.id)).toBe('closed');
    });
  });
}
