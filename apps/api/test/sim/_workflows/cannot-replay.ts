// A workflow whose every workflow task fails — what a run that cannot replay its history against the
// current code looks like to Temporal: the task is retried, its attempt climbs past 1, and the run
// never moves (`recover-cannot-replay.sim.spec.ts`). Only a non-Temporal error does this: it fails
// the workflow TASK, not the workflow.

export async function cannotReplayWorkflow(): Promise<void> {
  await Promise.resolve();
  throw new Error('[TMPRL1100] Nondeterminism error: the history does not match the code');
}
