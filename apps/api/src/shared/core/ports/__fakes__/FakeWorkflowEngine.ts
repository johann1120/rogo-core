// Records every workflow engine call so REST handler tests can assert
// dispatch. Workflow LOGIC is tested via TestWorkflowEnvironment in the
// workflow specs (P5-D4) — this fake does NOT run workflow code.

import type {
  CrWorkflowInput,
  StartCrWorkflowResult,
} from '../../../../change-requests/core/domain/inputs.js';
import { workflowIdFor } from '../../../../change-requests/core/domain/workflow-id.js';
import { WorkflowAlreadyStartedError } from '../../domain/errors.js';
import {
  type IWorkflowEngine,
  type WorkflowHealth,
  type WorkflowRun,
  WorkflowRunClosedError,
  type WorkflowSignalInput,
  type WorkflowUpdateInput,
} from '../WorkflowEngine.port.js';

import type { InMemoryStore } from './store.js';

export class FakeWorkflowEngine implements IWorkflowEngine {
  constructor(private readonly store: InMemoryStore) {}

  async startCrWorkflow(input: CrWorkflowInput): Promise<StartCrWorkflowResult> {
    const workflowId = workflowIdFor(input.changeRequestId);
    const run = this.store.workflowRuns?.get(workflowId);
    // As Temporal's default reuse policy: an id whose run closed may start again.
    const closed = run !== undefined && run.status !== 'running';
    if (this.store.startedWorkflows.has(workflowId) && !closed) {
      throw new WorkflowAlreadyStartedError(workflowId);
    }
    this.store.startedWorkflows.set(workflowId, {
      workflowId,
      input,
      startedAt: new Date(),
    });
    this.store.workflowRuns ??= new Map();
    this.store.workflowRuns.set(workflowId, {
      runId: `run-${String(this.store.workflowRuns.size + 1)}-${workflowId}-g${String(input.generation ?? 0)}`,
      status: 'running',
      generation: input.generation ?? null,
      restartOf: input.restartOf ?? null,
    });
    return { workflowId, correlationId: input.correlationId };
  }

  async describeRun(workflowId: string): Promise<WorkflowRun | null> {
    const run = this.store.workflowRuns?.get(workflowId);
    return run === undefined ? null : { ...run };
  }

  // Closes the latest run as Temporal would; a closed, unknown or other run throws.
  async terminate(workflowId: string, reason: string, runId?: string): Promise<void> {
    const run = this.store.workflowRuns?.get(workflowId);
    if (run?.status !== 'running' || (runId !== undefined && run.runId !== runId)) {
      throw new WorkflowRunClosedError(workflowId, runId);
    }
    run.status = 'terminated';
    this.store.stuckWorkflows?.delete(workflowId);
    this.store.pendingActivities?.delete(workflowId);
    this.store.terminatedWorkflows ??= [];
    this.store.terminatedWorkflows.push({ workflowId, runId: run.runId, reason });
  }

  // A test declares what a workflow looks like: stuck (`store.stuckWorkflows`)
  // and the activity it waits on (`store.pendingActivities`).
  async health(workflowId: string): Promise<WorkflowHealth> {
    const pending = this.store.pendingActivities?.get(workflowId) ?? null;
    const stuck = this.store.stuckWorkflows?.get(workflowId);
    const runId = this.store.workflowRuns?.get(workflowId)?.runId ?? null;
    if (!stuck) return { stuck: false, attempt: 1, reason: null, pending, runId };
    return { stuck: true, attempt: stuck.attempt, reason: stuck.reason, pending, runId };
  }

  async signal(input: WorkflowSignalInput): Promise<void> {
    if (this.store.signalShouldFail) {
      throw this.store.signalShouldFail;
    }
    this.store.sentSignals.push({
      workflowId: input.workflowId,
      signal: input.signal,
      args: input.args ?? [],
    });
  }

  async update<T>(input: WorkflowUpdateInput): Promise<T> {
    if (this.store.updateShouldFail !== undefined) throw this.store.updateShouldFail;
    this.store.sentUpdates.push(structuredClone(input));
    const result =
      this.store.workflowUpdateResults.get(input.updateId) ??
      this.store.workflowUpdateResults.get(input.workflowId);
    if (result === undefined)
      throw new Error('FakeWorkflowEngine.update requires a canned receipt');
    return structuredClone(result) as T;
  }

  async query<T>(workflowId: string, name: string): Promise<T> {
    // Prefer a per-query-name canned result (`${workflowId}:${name}`) so a test
    // can script getStatus and getProgress differently (B5 exercises both);
    // fall back to the by-workflowId result the older control tests set.
    const byName = this.store.workflowQueryResults.get(`${workflowId}:${name}`);
    if (byName !== undefined) return byName as T;
    const canned = this.store.workflowQueryResults.get(workflowId);
    if (canned !== undefined) return canned as T;
    // `getState` with nothing canned: the live workflow is where its projection is
    // (cr-assist-tool-limits Phase 4) — no workflow runs here, so nothing can be further on.
    const crId = workflowId.startsWith('cr-') ? workflowId.slice(3) : null;
    const projected = crId === null ? undefined : this.store.crProjections.get(crId);
    if (name === 'getState' && projected !== undefined) {
      return structuredClone({
        state: projected.state,
        generation: projected.generation,
        seq: projected.seq,
        updatedAt: projected.updatedAt,
      }) as T;
    }
    throw new Error('FakeWorkflowEngine.query is not implemented — use TestWorkflowEnvironment');
  }

  async cancel(workflowId: string): Promise<void> {
    this.store.cancelledWorkflows.add(workflowId);
  }
}
