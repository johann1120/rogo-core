// CrCleanupReader on this stack's database, plus Temporal's word on a CR's
// workflow (box-disk-maintenance 5.8). Read-only.
//
// Current eligibility and the failure / cancel time come from the canonical checkpoint.
// Resource ownership stays on the CR row; a missing checkpoint never authorizes cleanup.
//
// Temporal is reached through a describe handed in by wiring, so this adapter
// imports nothing under an `infrastructure/temporal/` folder:
//   RUNNING                                       → open
//   COMPLETED, FAILED, CANCELLED, TERMINATED,
//   TIMED_OUT, or WorkflowNotFoundError           → closed
//   anything else, an error, or no answer within
//   `describeTimeoutMs`                           → unknown

import type { PrismaClient } from '@prisma/client';
import type { CrStatus } from '@rogo/api-schemas';
import { WorkflowNotFoundError } from '@temporalio/client';
import { getLogger } from '../../../../logger.js';

import { workflowIdFor } from '../../../core/domain/workflow-id.js';
import type {
  CleanupCr,
  CrCleanupReader,
  CrWorkflowState,
} from '../../../core/ports/CrCleanupReader.port.js';
import { statusOf } from '../../../core/state/index.js';
import { storedCrProjections } from './stored-cr-projections.js';

// What a describe of the workflow says; `status.name` as Temporal's client names it.
export type DescribeWorkflow = (workflowId: string) => Promise<{ status: { name: string } }>;

export interface PrismaCrCleanupReaderOptions {
  describe: DescribeWorkflow;
  describeTimeoutMs?: number;
}

const CLOSED = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'TERMINATED', 'TIMED_OUT']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SELECT = {
  id: true,
  repositoryId: true,
  crNumber: true,
  slug: true,
  worktreePath: true,
  featureBranchName: true,
  repository: { select: { name: true } },
} as const;

interface Row {
  id: string;
  repositoryId: string;
  crNumber: number;
  slug: string;
  worktreePath: string | null;
  featureBranchName: string | null;
  repository: { name: string };
}

export class PrismaCrCleanupReader implements CrCleanupReader {
  private readonly describeTimeoutMs: number;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly options: PrismaCrCleanupReaderOptions,
  ) {
    this.describeTimeoutMs = options.describeTimeoutMs ?? 10_000;
  }

  async byIds(ids: readonly string[]): Promise<CleanupCr[]> {
    // A label can say anything; only a uuid can be a CR id (and Postgres
    // refuses a non-uuid against the column).
    const valid = [...new Set(ids.filter((id) => UUID_RE.test(id)))];
    if (valid.length === 0) return [];
    const rows = await this.prisma.changeRequest.findMany({
      where: { id: { in: valid } },
      select: SELECT,
    });
    return this.withStates(rows);
  }

  async withWorktreeByStatus(statuses: readonly CrStatus[]): Promise<CleanupCr[]> {
    if (statuses.length === 0) return [];
    const rows = await this.prisma.changeRequest.findMany({
      where: { worktreePath: { not: null } },
      select: SELECT,
    });
    const wanted = new Set(statuses);
    const canonical = await this.withStates(rows);
    return canonical.filter((row) => wanted.has(row.status));
  }

  async workflowState(crId: string): Promise<CrWorkflowState> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<'unknown'>((resolve) => {
      timer = setTimeout(() => {
        getLogger().debug(
          { changeRequestId: crId, timeoutMs: this.describeTimeoutMs },
          'cleanup.workflow_state_unknown',
        );
        resolve('unknown');
      }, this.describeTimeoutMs);
    });
    const asked = this.options
      .describe(workflowIdFor(crId))
      .then((described): CrWorkflowState => {
        if (described.status.name === 'RUNNING') return 'open';
        return CLOSED.has(described.status.name) ? 'closed' : 'unknown';
      })
      .catch((error: unknown): CrWorkflowState => {
        if (error instanceof WorkflowNotFoundError) return 'closed';
        getLogger().debug({ changeRequestId: crId, err: error }, 'cleanup.workflow_state_unknown');
        return 'unknown';
      });
    try {
      return await Promise.race([asked, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async withStates(rows: Row[]): Promise<CleanupCr[]> {
    if (rows.length === 0) return [];
    const projections = await storedCrProjections(
      this.prisma,
      rows.map((row) => row.id),
    );
    const states = new Map(projections.map(({ state }) => [state.crId, state]));
    return rows.flatMap((r) => {
      const state = states.get(r.id);
      if (state === undefined) return [];
      return [
        {
          id: r.id,
          repositoryId: r.repositoryId,
          repoName: r.repository.name,
          crNumber: r.crNumber,
          slug: r.slug,
          status: statusOf(state),
          worktreePath: r.worktreePath,
          featureBranchName: r.featureBranchName,
          failedAt:
            state.lifecycle.kind === 'terminal' && state.lifecycle.outcome === 'failed'
              ? new Date(state.lifecycle.at)
              : null,
          cancelledAt:
            state.lifecycle.kind === 'terminal' && state.lifecycle.outcome === 'cancelled'
              ? new Date(state.lifecycle.at)
              : null,
        },
      ];
    });
  }
}
