// This stack's change requests as the leftover reaper reads them, in memory.
// `add` puts a row in; `transition` records a status change at a moment, as
// the event log does, and the failure and cancel times are read from those
// like the real adapter reads them (the newest move to `failed` / `cancelled`,
// only while the row is in that status; a row added with `failedAt` /
// `cancelledAt` and no recorded move keeps that one).
// `workflows` scripts Temporal's word per CR (unset is `closed`, as a workflow
// Temporal never heard of is); `workflowAsks` counts the questions, so a spec
// can say Temporal was not asked. Meets test/port-contracts/CrCleanupReader.contract.ts.

import type { CrStatus } from '@rogo/api-schemas';

import type { CleanupCr, CrCleanupReader, CrWorkflowState } from '../CrCleanupReader.port.js';

export class FakeCrCleanupReader implements CrCleanupReader {
  readonly rows = new Map<string, CleanupCr>();
  readonly workflows = new Map<string, CrWorkflowState>();
  readonly workflowAsks: string[] = [];
  // Every recorded move to `failed` / `cancelled`, by CR id.
  private readonly failures = new Map<string, Date[]>();
  private readonly cancels = new Map<string, Date[]>();

  add(row: CleanupCr): CleanupCr {
    this.rows.set(row.id, row);
    return row;
  }

  // The row moves to `toStatus` at `at`.
  transition(crId: string, toStatus: CrStatus, at: Date): void {
    const row = this.rows.get(crId);
    if (row === undefined) throw new Error(`no change request ${crId}`);
    this.rows.set(crId, { ...row, status: toStatus });
    if (toStatus === 'failed') this.failures.set(crId, [...(this.failures.get(crId) ?? []), at]);
    if (toStatus === 'cancelled') this.cancels.set(crId, [...(this.cancels.get(crId) ?? []), at]);
  }

  byIds(ids: readonly string[]): Promise<CleanupCr[]> {
    return Promise.resolve(
      [...new Set(ids)].flatMap((id) => {
        const row = this.rows.get(id);
        return row === undefined ? [] : [this.read(row)];
      }),
    );
  }

  withWorktreeByStatus(statuses: readonly CrStatus[]): Promise<CleanupCr[]> {
    const wanted = new Set(statuses);
    return Promise.resolve(
      [...this.rows.values()]
        .filter((r) => r.worktreePath !== null && wanted.has(r.status))
        .map((r) => this.read(r)),
    );
  }

  workflowState(crId: string): Promise<CrWorkflowState> {
    this.workflowAsks.push(crId);
    return Promise.resolve(this.workflows.get(crId) ?? 'closed');
  }

  private read(row: CleanupCr): CleanupCr {
    return {
      ...row,
      failedAt: row.status === 'failed' ? newest(this.failures.get(row.id), row.failedAt) : null,
      cancelledAt:
        row.status === 'cancelled' ? newest(this.cancels.get(row.id), row.cancelledAt) : null,
    };
  }
}

// The newest recorded move, or the time the row was added with when none was recorded.
function newest(recorded: readonly Date[] | undefined, added: Date | null): Date | null {
  if (recorded === undefined || recorded.length === 0) return added;
  return new Date(Math.max(...recorded.map((at) => at.getTime())));
}
