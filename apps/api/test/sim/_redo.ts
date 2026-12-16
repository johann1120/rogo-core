// What a redo does to the run, for sims on the real v9 workflow (_plans/one-redo-always-available.md):
// the api terminates the running generation (`CrRecovery.redoFrom` → `finishRestart`), clears its
// last checkpoint from the target step on into the next generation (`clearFor`'s
// `recover_restart`, as `reserveRestartSeed` does), and starts the workflow again on that seed with
// the memo naming the run it replaces. `redo-from-phase-step.sim.spec.ts` does the same inline.
//
// Also the scripted world those sims share: a recorder of every `executeActivityFn` call and every
// projected state, and a poll for "the run sits still in this state".

import type { CrProgressState } from '@rogo/api-schemas';
import type { TestWorkflowEnvironment } from '@temporalio/testing';

import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import {
  GENERATION_MEMO_KEY,
  RESTART_OF_MEMO_KEY,
} from '../../src/change-requests/core/domain/workflow-generation.js';
import {
  type CrClearingEffects,
  clearFor,
  pipelineOf,
} from '../../src/change-requests/core/state/index.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { untilWaiting } from './_parked.js';
import { seedV9Progress } from './_v9.js';

export type Handle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;

// The run's state once `predicate` holds and it waits: every activity it scheduled closed and its
// last workflow task completed (`untilWaiting`), and the query agrees with the last projection.
export async function settledAt(
  handle: Handle,
  states: readonly CrProgressState[],
  predicate: (state: CrProgressState) => boolean,
  withinMs = 8000,
): Promise<CrProgressState> {
  const until = Date.now() + withinMs;
  for (;;) {
    const { state } = await handle.query<{ state: CrProgressState }>('getState');
    if (predicate(state)) {
      await untilWaiting(handle, withinMs);
      const settled = (await handle.query<{ state: CrProgressState }>('getState')).state;
      if (predicate(settled) && settled.seq === states.at(-1)?.seq) return settled;
    }
    if (state.lifecycle.kind === 'terminal' || Date.now() > until)
      throw new Error(`the run did not reach the expected state: ${JSON.stringify(state.park)}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export interface RedoneRun {
  handle: Handle;
  seed: CrProgressState;
  effects: CrClearingEffects;
}

// Terminate `first` (the redo replaces its run) and start the next generation from `before`
// cleared from `targetStepKey` on. `beforeStart` runs between the two — where the api applies the
// redo's effects to the rows (`prepareRedo`, `applyRedoEffects`).
export async function redoFrom(
  env: TestWorkflowEnvironment,
  first: Handle,
  input: CrWorkflowInput,
  before: CrProgressState,
  targetStepKey: string,
  options: {
    taskQueue: string;
    beforeStart?: (seed: CrProgressState, effects: CrClearingEffects) => Promise<void> | void;
  },
): Promise<RedoneRun> {
  await first.terminate(`redo from ${targetStepKey}`);
  const generation = before.generation + 1;
  const cleared = clearFor(
    before,
    { kind: 'recover_restart', targetStepKey, reservedGeneration: generation },
    pipelineOf(before),
  );
  await options.beforeStart?.(cleared.state, cleared.effects);
  // As recovery does: the reserved progress is written to the store, the run reads it there.
  seedV9Progress(env.nativeConnection, cleared.state);
  const handle = await env.client.workflow.start(crWorkflow, {
    workflowId: first.workflowId,
    taskQueue: options.taskQueue,
    args: [{ ...input, generation, continues: true, restartOf: first.firstExecutionRunId }],
    memo: { [GENERATION_MEMO_KEY]: generation, [RESTART_OF_MEMO_KEY]: first.firstExecutionRunId },
  });
  return { handle, seed: cleared.state, effects: cleared.effects };
}
