// Top-level orchestrator for one activity execution. Looks up the
// activity + CR, resolves the assigned agent, inserts an ActivityRecord,
// gathers context, runs the agent, and writes the result back. Phase 5's
// Temporal interpreter will be the production caller.

import type { AgentResult } from '../../../agent-execution/core/domain/agent.js';
import type { ExecuteActivityInput } from '../domain/inputs.js';

export interface ExecuteActivityResult {
  activityRecordId: string;
  result: AgentResult;
}

// Runtime handles for one execution. Kept OFF `ExecuteActivityInput` on
// purpose: that is the serialisable workflow→activity wire DTO; an AbortSignal
// is a process-local object and rides as the second argument.
export interface ExecuteActivityOptions {
  // Aborted when the hosting Temporal activity is cancelled. The executor
  // threads it onto `AgentContext.signal`; an aborted run is recorded as
  // `failed` (never `succeeded`) and rejects with `ActivityCancelledError`.
  signal?: AbortSignal;
  // Epoch ms when the hosting attempt times out. The executor threads it onto
  // `AgentContext.deadlineAt`; absent = unknown (no deadline nudge).
  deadlineAt?: number;
}

export interface IActivityExecutor {
  execute(
    input: ExecuteActivityInput,
    opts?: ExecuteActivityOptions,
  ): Promise<ExecuteActivityResult>;
}

let _impl: IActivityExecutor | undefined;

export function registerActivityExecutor(impl: IActivityExecutor): void {
  _impl = impl;
}

export function getActivityExecutor(): IActivityExecutor {
  if (!_impl) {
    throw new Error('IActivityExecutor not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetActivityExecutor(): void {
  _impl = undefined;
}
