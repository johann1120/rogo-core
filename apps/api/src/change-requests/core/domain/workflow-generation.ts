// A change request's workflow generation (_plans/change-request-agent-interface.md 4.4): which run
// of `cr-<id>` this is, when it is not the first. A change request has one workflow id for life
// (`workflow-id.ts`); `recover_cr` restarts a run that cannot replay by terminating it and starting
// a new run under the same id. Everything derived from the workflow id alone — the workflow's event
// ids (`<workflowId>:<seq>`) and the activity record ids (`<workflowId>/<activityId>`) — would
// repeat the old run's, and `event_log.event_id` is unique. So a restarted run carries its
// generation, and both derivations are scoped by it: `cr-<id>~g<n>`.
//
// Absent (every first run, and every history recorded before this existed) the scope is the
// workflow id itself, exactly as before: nothing an existing run derives changes.
//
// Pure, no imports: the workflow bundle and the generation interceptor import it.

// Where a restarted run carries it to its activities: the start's memo (read by the workflow
// interceptor, `infrastructure/temporal/workflow-generation-interceptor.ts`) and each activity's
// first argument (read by the executor and the audit interceptor).
export const GENERATION_MEMO_KEY = 'rogoGeneration';
export const RESTART_OF_MEMO_KEY = 'rogoRestartOf';
export const GENERATION_ARG = 'workflowGeneration';
// Continue-as-new keeps the generation but starts a fresh activity-id sequence.
export const EXECUTION_EPOCH_ARG = 'workflowExecutionEpoch';

// A generation is a positive integer; anything else is no generation.
export function generationOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

// What event ids and record ids are derived under: the workflow id, or `<workflowId>~g<n>`.
export function generationScope(workflowId: string, generation: number | undefined): string {
  return generation === undefined ? workflowId : `${workflowId}~g${String(generation)}`;
}

// The generation an activity's first argument carries, if any.
export function generationOfArg(arg: unknown): number | undefined {
  if (typeof arg !== 'object' || arg === null || Array.isArray(arg)) return undefined;
  return memberOf(arg, GENERATION_ARG);
}

export function executionEpochOfArg(arg: unknown): number | undefined {
  if (typeof arg !== 'object' || arg === null || Array.isArray(arg)) return undefined;
  return memberOf(arg, EXECUTION_EPOCH_ARG);
}

// A named member of an object, read without indexing it by a variable.
export function memberOf(value: object | undefined, key: string): number | undefined {
  if (value === undefined) return undefined;
  return generationOf(new Map(Object.entries(value)).get(key));
}
