// The base run in the workflow (_plans/early-lint-and-lint-limits.md 3.4–3.5): the repository's
// checks on the change request's base (`baseVerificationFn`), started when the run begins and the
// Planner has not yet succeeded, held beside the design steps, and waited for before the Planner's
// step. Only behind `wf.patched(BASE_VERIFICATION_PATCH)`: a history recorded before the marker
// schedules none of it and replays unchanged.
//
// Behind `wf.patched(BASE_VERIFICATION_GATES_PATCH)` (_plans/base-verification-runs-the-developer-
// gate-checks.md 2.2–2.4) the base gates the change request: the run's settled answer carries the
// park its stored fact asks for (built in core, `base-park.ts`; the workflow keeps no copy of the
// fact), and `parkDue` hands it to the workflow at the first step boundary after it settles — and
// at the wait before the Planner, the backstop. A red base parks for Restart only (`base_red`); one
// that could not be checked — its time out, its crash, a refused run — parks for Resume, which runs
// the checks again (`base_unavailable`, `again`). Its own failure (a time out, a dead worker) is
// caught here and recorded unavailable through the store and logged; in a history before the gate
// it parks nothing. Before a redo's reset, a design correction or a cancel's cleanup, the run is
// cancelled and waited for (`WAIT_CANCELLATION_COMPLETED` on its proxy): nothing it writes outlives
// the worktree it ran in. The scheduled activity counts as pending on the checkpoint wrapper, so
// continue-as-new waits for it (`StateRuntime.continueIfSuggested`).

import * as wf from '@temporalio/workflow';

import { describeTemporalFailure } from '../../../../shared/infrastructure/temporal/describe-temporal-failure.js';
import type { WorkflowStepRow } from '../../../core/domain/workflow.js';
import { type BasePark, unavailableBasePark } from '../../../core/verification/base-park.js';
import type { Activities } from '../activities/index.js';

export const BASE_VERIFICATION_PATCH = 'base-verification-v1';
// The base gates the change request: a red or unavailable base parks it (2.2–2.4).
export const BASE_VERIFICATION_GATES_PATCH = 'base-verification-gates-v1';

// What a settled run said: its outcome and the park its stored fact asks for (null: go on).
interface BaseSettled {
  outcome: string | null;
  park: BasePark | null;
}

// The step whose plan a red base must reach.
export const PLANNER_ACTIVITY = 'release_planner';

export function isPlannerRow(row: WorkflowStepRow): boolean {
  if (row.kind === 'activity') return row.activityType === PLANNER_ACTIVITY;
  return row.kind === 'gate_cycle' && row.config.producerActivityType === PLANNER_ACTIVITY;
}

interface RunIds {
  changeRequestId: string;
  correlationId: string;
}

export class BaseVerificationRun {
  private held: { scope: wf.CancellationScope; settled: Promise<void>; gates: boolean } | undefined;
  // The held run's answer, once it settled; cleared when it is stopped.
  private answer: BaseSettled | undefined;

  constructor(
    private readonly system: Pick<
      Activities,
      'baseVerificationFn' | 'recordBaseVerificationUnavailableFn'
    >,
    private readonly ids: () => RunIds,
  ) {}

  /** Starts the run once, while the Planner (at `plannerStepKey`) has not succeeded; null: it has. */
  start(plannerStepKey: string | null): void {
    if (this.held !== undefined || plannerStepKey === null) return;
    if (!wf.patched(BASE_VERIFICATION_PATCH)) return;
    const gates = wf.patched(BASE_VERIFICATION_GATES_PATCH);
    const ids = this.ids();
    const scope = new wf.CancellationScope();
    const settled = scope.run(async () => {
      let answer: BaseSettled;
      try {
        const result = await this.system.baseVerificationFn({
          ...ids,
          plannerStepKey,
          ...(gates && { gatesPlanner: true }),
        });
        answer = { outcome: result.outcome, park: result.park ?? null };
      } catch (error) {
        answer = await this.recordFailure(error, ids);
      }
      this.answer = answer;
      if (gates)
        wf.log.info('base_verification.settled', {
          ...ids,
          outcome: answer.outcome,
          park: answer.park?.reason ?? null,
        });
    });
    this.held = { scope, settled, gates };
  }

  // The run's own failure, recorded unavailable — never a cancellation, which its canceller owns.
  // What the record answers is the park; a record that itself failed parks unavailable with why.
  private async recordFailure(error: unknown, ids: RunIds): Promise<BaseSettled> {
    if (wf.isCancellation(error)) return { outcome: null, park: null };
    const described = describeTemporalFailure(error);
    wf.log.warn('base_verification.failed', { ...described, ...ids });
    const reason = `the base checks did not finish: ${described.message}`;
    try {
      // The workflow and the activity ship in one worker: a run under this code is answered.
      const recorded = await wf.CancellationScope.nonCancellable(() =>
        this.system.recordBaseVerificationUnavailableFn({ ...ids, reason }),
      );
      return { outcome: recorded.outcome, park: recorded.park };
    } catch (recordError) {
      wf.log.warn('base_verification.unrecorded', {
        ...describeTemporalFailure(recordError),
        ...ids,
      });
      return { outcome: 'unavailable', park: unavailableBasePark(reason) };
    }
  }

  /** Waits for the run to settle — before the Planner's step. A no-op when none was started. */
  async settled(): Promise<void> {
    await this.held?.settled;
  }

  get started(): boolean {
    return this.held !== undefined;
  }

  /**
   * The park the settled run asks for, while the base gates the change request (the gates marker);
   * null while it runs, when it asks for none, or in a history before the gate.
   */
  parkDue(): BasePark | null {
    if (this.held?.gates !== true) return null;
    return this.answer?.park ?? null;
  }

  /** Resume on an unavailable base: the run stopped, started again and settled (2.2). */
  async again(plannerStepKey: string | null): Promise<void> {
    await this.stop();
    this.start(plannerStepKey);
    await this.settled();
  }

  /** Cancels the run and waits for it to settle — before a redo, a correction or the cleanup. */
  async stop(): Promise<void> {
    const held = this.held;
    if (held === undefined) return;
    held.scope.cancel();
    await held.settled;
    this.held = undefined;
    this.answer = undefined;
  }
}
