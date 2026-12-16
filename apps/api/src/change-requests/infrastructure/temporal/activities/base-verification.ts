// `baseVerificationFn` (_plans/early-lint-and-lint-limits.md 3.3): the Temporal activity running the
// repository's checks on a change request's base (`core/verification/base-verification.ts`) while
// its design steps run. One attempt, on its own proxy; a timer heartbeat while the commands run, and
// Temporal's cancellation killing their process group before the attempt settles
// (`withAttemptLifecycle`). It takes one of the worker's base-run slots. A run whose base gates the
// Planner (`gatesPlanner`, _plans/base-verification-runs-the-developer-gate-checks.md 2.4) waits
// for its slot however long — the Planner waits for it, and the wait counts against its own time;
// a run from a history before the gate gives the wait up when its change request's plan starts,
// recorded unavailable. Either way it tells the workflow its outcome and the park the stored fact
// asks for (`baseParkForCurrentBase`, 2.2): `base_red` or `base_unavailable` with its message, or
// none. `recordBaseVerificationUnavailableFn` records the run's own failure (its time out, a dead
// worker) the workflow caught, and answers the same way.

import { isRecord } from '@rogo/api-schemas/primitives';

import { getLogger } from '../../../../logger.js';
import { VERIFICATION_BASE_RUN_CONCURRENCY } from '../../../../platform/core/domain/settings/review-and-ship.js';
import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import type { BasePark } from '../../../core/verification/base-park.js';
import {
  baseParkForCurrentBase,
  baseRunChecksOf,
  recordBaseVerificationUnavailable,
  recordedForCurrentBase,
} from '../../../core/verification/base-verification.js';
import { withActivity } from './_correlation.js';
import { withAttemptLifecycle } from './attempt-lifecycle.js';
import { BASE_RUN_SLOTS, type BaseRunSlots } from './base-run-slots.js';
import { retryIdentity } from './execute-activity.js';

export interface BaseVerificationFnInput {
  changeRequestId: string;
  correlationId: string;
  // The Planner's step key: in a history from before the gate, once the run's position is there, a
  // run still waiting for a slot gives up.
  plannerStepKey: string;
  // The base gates the Planner (the workflow's `base-verification-gates-v1`): the run waits for its
  // slot and never gives up. Absent in a history from before the gate.
  gatesPlanner?: boolean;
}

// What the workflow is told: the record it ran as (none when it did not run), its outcome, and the
// park the stored fact asks for — built in core, so the workflow keeps no copy of the fact. `park`
// is absent from a history recorded before the gate.
export interface BaseVerificationFnResult {
  activityRecordId: string | null;
  outcome: string | null;
  park?: BasePark | null;
}

// The activity type it runs as (`verification/definitions.ts`).
export const BASE_VERIFICATION_ACTIVITY = 'base_verification';

export interface RecordBaseVerificationUnavailableFnInput {
  changeRequestId: string;
  correlationId: string;
  reason: string;
}

// What the record activity answers: the fact's outcome as it now stands and the park it asks for.
// A history recorded before the gate has none (the activity returned nothing).
export interface RecordBaseVerificationUnavailableFnResult {
  outcome: string | null;
  park: BasePark | null;
}

type BaseVerificationPorts = Pick<
  WorkerPorts,
  'changeRequests' | 'crStore' | 'settings' | 'executor' | 'repositories'
>;

// The key of the checks the base run makes today (`baseRunChecksOf`): a fact keyed by other commands
// is no result for them. Read from the repository's settings, as the handler resolves them.
async function checksKeyOf(
  ports: Pick<WorkerPorts, 'changeRequests' | 'repositories'>,
  changeRequestId: string,
): Promise<string> {
  const cr = await ports.changeRequests.findById(changeRequestId);
  const repo = cr === null ? null : await ports.repositories.findById(cr.repositoryId);
  return baseRunChecksOf(repo?.settings ?? {}).key;
}

export function makeBaseVerificationFn(
  ports: BaseVerificationPorts,
  slots: BaseRunSlots = BASE_RUN_SLOTS,
) {
  return function baseVerificationFn(
    input: BaseVerificationFnInput,
  ): Promise<BaseVerificationFnResult> {
    return withActivity(input.correlationId, () =>
      withAttemptLifecycle({}, (signal) => runOnBase(ports, slots, input, signal)),
    );
  };
}

// One base run: answered at once when the base is already checked; else a slot, then the
// `base_verification` activity through the executor, like every activity — its record, the system
// agent's handler (`agents/system/base-verification.ts`), its audit events and its report — and the
// slot freed.
async function runOnBase(
  ports: BaseVerificationPorts,
  slots: BaseRunSlots,
  input: BaseVerificationFnInput,
  signal: AbortSignal,
): Promise<BaseVerificationFnResult> {
  const deps = { store: ports.crStore, changeRequests: ports.changeRequests };
  const checksKey = await checksKeyOf(ports, input.changeRequestId);
  const answer = async (activityRecordId: string | null, outcome: string | null) => {
    const park = await baseParkForCurrentBase(input.changeRequestId, checksKey, deps);
    // What the workflow does next with it: park, or go on — a pass, nothing run, a stale result.
    getLogger().info(
      { activityRecordId, outcome, park: park?.reason ?? null },
      'base_verification.settled',
    );
    return { activityRecordId, outcome, park };
  };
  // Before any wait: a base already checked with these checks is not checked again.
  const recorded = await recordedForCurrentBase(input.changeRequestId, checksKey, deps);
  if (recorded !== null) return await answer(null, recorded.outcome);
  const release = await slots.acquire({
    limit: await ports.settings.get(VERIFICATION_BASE_RUN_CONCURRENCY),
    signal,
    // While the base gates the Planner the Planner waits for the slot; before the gate it gave up.
    ...(input.gatesPlanner !== true && { givesUp: () => planStarted(ports, input) }),
  });
  if (release === null) {
    const fact = await recordBaseVerificationUnavailable(
      {
        changeRequestId: input.changeRequestId,
        reason: 'no base-verification slot was free on the worker before the plan started',
        checksKey,
      },
      deps,
    );
    getLogger().warn({ outcome: fact?.outcome ?? null }, 'base_verification.no_slot');
    return await answer(null, fact?.outcome ?? null);
  }
  try {
    const call = {
      correlationId: input.correlationId,
      activityType: BASE_VERIFICATION_ACTIVITY,
      changeRequestId: input.changeRequestId,
      stepId: BASE_VERIFICATION_ACTIVITY,
    };
    // The record's id and attempt from this activity's own Temporal identity, as every executed
    // activity's (`activity-record-id.ts`): a retry upserts the same record.
    const id = retryIdentity(input);
    const executed = await ports.executor.execute(
      id === null
        ? call
        : { ...call, recordId: id.recordId, attempt: id.attempt, workflowId: id.workflowId },
      { signal },
    );
    const output: unknown = executed.result.outputData;
    const fact = isRecord(output) ? output['baseVerification'] : undefined;
    const outcome = isRecord(fact) && typeof fact['outcome'] === 'string' ? fact['outcome'] : null;
    return await answer(executed.activityRecordId, outcome);
  } finally {
    release();
  }
}

export function makeRecordBaseVerificationUnavailableFn(
  ports: Pick<WorkerPorts, 'changeRequests' | 'crStore' | 'repositories'>,
) {
  return function recordBaseVerificationUnavailableFn(
    input: RecordBaseVerificationUnavailableFnInput,
  ): Promise<RecordBaseVerificationUnavailableFnResult> {
    return withActivity(input.correlationId, async () => {
      const deps = { store: ports.crStore, changeRequests: ports.changeRequests };
      const checksKey = await checksKeyOf(ports, input.changeRequestId);
      const fact = await recordBaseVerificationUnavailable(
        { changeRequestId: input.changeRequestId, reason: input.reason, checksKey },
        deps,
      );
      const park = await baseParkForCurrentBase(input.changeRequestId, checksKey, deps);
      getLogger().warn(
        { reason: input.reason, outcome: fact?.outcome ?? null, park: park?.reason ?? null },
        'base_verification.failed',
      );
      return { outcome: fact?.outcome ?? null, park };
    });
  };
}

// Whether the change request's run has reached its Planner's step (its position, as the store holds
// it): a base run from a history before the gate, still waiting for a slot, then gives up.
async function planStarted(
  ports: Pick<WorkerPorts, 'crStore'>,
  input: BaseVerificationFnInput,
): Promise<boolean> {
  const read = await ports.crStore.read(input.changeRequestId);
  const at = read?.view.progress?.state.position;
  return at?.crStepKey === input.plannerStepKey && at.phaseId === null;
}
