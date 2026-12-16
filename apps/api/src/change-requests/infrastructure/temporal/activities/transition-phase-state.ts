// Validated phase status transition.
//
// Repeat property: idempotent on `current === target`. A retry after the
// write landed finds the phase already at `toStatus` and returns
// `{ changed: false }` without touching the row. A phase at any other status
// than `expectedFrom` throws `InvalidPhaseTransitionError` (a `DomainError`,
// non-retryable via `withActivity`).
//
// The row's status is the workflow's own bookkeeping; `plan.yaml` is a
// second, independent write of the SAME fact for anyone reading the plan off
// the branch (`plan-phases-and-steps.md` Design §2). Mapped by array
// position: `PhaseSynthesizer` creates phase rows in submission order, so a
// row's `phaseNumber` (1-based) is the plan file's `phases[phaseNumber - 1]`
// — never by matching `id` strings, which can skip numbers after a
// deviation drops a triage phase. Only the four statuses the file's schema
// has (`in_progress`/`completed`/`failed`/`cancelled`) are written; `pending`
// and `blocked` (a row-only state for a parked gate) leave the file alone.

import { getLogger } from '../../../../logger.js';
import {
  ChangeRequestNotFoundError,
  InvalidPhaseTransitionError,
  PhaseNotFoundError,
} from '../../../../shared/core/domain/errors.js';
import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import { crDocsDirRel } from '../../../core/deliverables/index.js';
import { isValidPhaseTransition } from '../../../core/domain/phase-transitions.js';
import type { PhaseStatus } from '../../../core/domain/workflow.js';

import { withActivity } from './_correlation.js';

export interface TransitionPhaseStateInput {
  correlationId: string;
  phaseId: string;
  expectedFrom: PhaseStatus;
  toStatus: PhaseStatus;
}

export interface TransitionPhaseStateResult {
  changed: boolean;
}

const FILE_STATUSES = new Set<PhaseStatus>(['in_progress', 'completed', 'failed', 'cancelled']);

export function makeTransitionPhaseStateFn(ports: {
  phases: Pick<WorkerPorts['phases'], 'findById' | 'updateStatus'>;
  changeRequests: Pick<WorkerPorts['changeRequests'], 'findById'>;
  git: Pick<WorkerPorts['git'], 'resolveWorktreePath'>;
  planFileStore: Pick<WorkerPorts['planFileStore'], 'update'>;
}) {
  return function transitionPhaseStateFn(
    input: TransitionPhaseStateInput,
  ): Promise<TransitionPhaseStateResult> {
    return withActivity(input.correlationId, async () => {
      const log = getLogger();
      const phase = await ports.phases.findById(input.phaseId);
      if (!phase) throw new PhaseNotFoundError(input.phaseId);

      if (phase.status === input.toStatus) {
        return { changed: false };
      }
      if (phase.status !== input.expectedFrom) {
        throw new InvalidPhaseTransitionError(phase.status, input.toStatus);
      }
      if (!isValidPhaseTransition(phase.status, input.toStatus)) {
        throw new InvalidPhaseTransitionError(phase.status, input.toStatus);
      }

      await ports.phases.updateStatus(input.phaseId, input.toStatus);

      if (FILE_STATUSES.has(input.toStatus)) {
        await writePhaseStatusToFile(
          ports,
          phase.changeRequestId,
          phase.phaseNumber,
          input.toStatus,
        );
      }

      log.info(
        {
          phaseId: input.phaseId,
          fromStatus: phase.status,
          toStatus: input.toStatus,
        },
        'workflow.phase.state.transitioned',
      );

      return { changed: true };
    });
  };
}

// The phase's status into the plan: through `IPlanFileStore.update`, the CR store first and then
// the worktree's `plan.yaml`, its export (one-cr-store 9.3).
async function writePhaseStatusToFile(
  ports: {
    changeRequests: Pick<WorkerPorts['changeRequests'], 'findById'>;
    git: Pick<WorkerPorts['git'], 'resolveWorktreePath'>;
    planFileStore: Pick<WorkerPorts['planFileStore'], 'update'>;
  },
  changeRequestId: string,
  phaseNumber: number,
  toStatus: PhaseStatus,
): Promise<void> {
  const cr = await ports.changeRequests.findById(changeRequestId);
  if (!cr) throw new ChangeRequestNotFoundError(changeRequestId);
  const worktreePath = await ports.git.resolveWorktreePath(cr.repositoryId, cr.id);
  const crDocsDir = `${worktreePath}/${crDocsDirRel(cr.crNumber, cr.slug)}`;

  try {
    await ports.planFileStore.update(
      worktreePath,
      crDocsDir,
      (plan) => {
        const index = phaseNumber - 1;
        // eslint-disable-next-line security/detect-object-injection -- `index` is a phase number - 1, not user input
        const target = plan.phases[index];
        if (!target) return plan;
        const phases = plan.phases.map((p, i) =>
          i === index ? { ...p, status: toStatus as (typeof p)['status'] } : p,
        );
        const isFirstStart = toStatus === 'in_progress' && plan.status === 'planned';
        const isLastClose = toStatus === 'completed' && phaseNumber === plan.phases.length;
        let status = plan.status;
        if (isFirstStart) status = 'in_progress';
        else if (isLastClose) status = 'completed';
        return { ...plan, phases, status };
      },
      changeRequestId,
    );
  } catch (error) {
    // The plan file is a second, best-effort projection of this same fact —
    // a missing/malformed file (a CR from before this feature, or a snapshot
    // race) must never fail the phase transition itself.
    getLogger().warn(
      {
        changeRequestId,
        phaseNumber,
        toStatus,
        err: error,
      },
      'transition_phase_state.plan_file.update_failed',
    );
  }
}
