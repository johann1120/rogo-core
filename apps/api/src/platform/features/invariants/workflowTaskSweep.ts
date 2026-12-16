// A wedged workflow is pushed to a person (_plans/developer-loop-speed-and-judge-convergence.md
// 7.1). `health()` used to run only when someone asked — a change request's page, the pipeline
// view, the system status — so a workflow whose task could not replay went unseen until a person
// opened it. The invariant monitor's sweep asks it of every in-flight change request, and while
// one cannot replay (the in-flight rule `cannotReplay`'s own condition) logs
// `workflow.task.failing` on EVERY sweep: the Grafana alert on that line
// (`docker/grafana/provisioning/alerting/workflows.yaml`) fires while it repeats and resolves when
// it stops. `workflow.task.recovered` is logged once, when it clears — it replays again, or the
// change request is no longer in flight (redone onto a new run, cancelled, closed).
//
// The last sweep's result is kept for the system status (`workflows.replay`,
// `WorkflowTaskSweepReadinessCheck`). In memory, per process, like the violations' latch.

import { workflowIdFor } from '../../../change-requests/core/domain/workflow-id.js';
import { workflowCannotReplay } from '../../../change-requests/core/pipeline/in-flight/rules/cannot-replay.js';
import { getLogger } from '../../../logger.js';
import type { ChangeRequest } from '../../../shared/core/domain/types.js';
import {
  getWorkflowEngine,
  type IWorkflowEngine,
  type WorkflowHealth,
} from '../../../shared/core/ports/WorkflowEngine.port.js';
import type {
  StuckWorkflow,
  WorkflowTaskSweep,
} from '../../core/health/WorkflowTaskSweepReadinessCheck.js';

// The lines, as Loki and the alert rule match them.
export const WORKFLOW_TASK_FAILING = 'workflow.task.failing';
export const WORKFLOW_TASK_RECOVERED = 'workflow.task.recovered';

// The change requests whose task was failing at the last sweep, by id.
const failing = new Map<string, StuckWorkflow & { since: Date }>();
let lastSweep: WorkflowTaskSweep | null = null;

/** The last sweep's look at the workflows; null before the first. */
export function lastWorkflowTaskSweep(): WorkflowTaskSweep | null {
  return lastSweep;
}

/** Forget what was failing and the last sweep (tests; a process start does the same). */
export function resetWorkflowTaskSweep(): void {
  failing.clear();
  lastSweep = null;
}

// The engine, when this process has one wired; a process without (a unit test on bare ports)
// probes nothing.
function engineOrNull(): Pick<IWorkflowEngine, 'health'> | null {
  try {
    return getWorkflowEngine();
  } catch {
    // silent-catch-ok: probe — a process with no engine wired probes nothing
    return null;
  }
}

function recovered(crId: string, cleared: 'replays' | 'not_in_flight', now: Date): void {
  const was = failing.get(crId);
  if (was === undefined) return;
  failing.delete(crId);
  getLogger().info(
    {
      changeRequestId: crId,
      crNumber: was.crNumber,
      lastAttempt: was.attempt,
      failingForMs: now.getTime() - was.since.getTime(),
      cleared,
    },
    WORKFLOW_TASK_RECOVERED,
  );
}

/**
 * Ask the workflow of every in-flight change request whether its task replays. Logs
 * `workflow.task.failing` for each that cannot (every sweep), `workflow.task.recovered` once for
 * each that was failing and no longer is, and keeps the result as the last sweep. Never throws: a
 * probe that fails is logged and counted as not probed.
 */
export async function sweepWorkflowTasks(
  inFlight: readonly Pick<ChangeRequest, 'id' | 'crNumber'>[],
  now: () => Date = () => new Date(),
): Promise<WorkflowTaskSweep> {
  const engine = engineOrNull();
  const ids = new Set(inFlight.map((cr) => cr.id));
  for (const crId of failing.keys()) if (!ids.has(crId)) recovered(crId, 'not_in_flight', now());

  const stuck: StuckWorkflow[] = [];
  let probed = 0;
  if (engine !== null) {
    for (const cr of inFlight) {
      const workflowId = workflowIdFor(cr.id);
      let health: WorkflowHealth;
      try {
        health = await engine.health(workflowId);
      } catch (error) {
        getLogger().warn({ changeRequestId: cr.id, err: error }, 'workflow.task.probe_failed');
        continue;
      }
      probed += 1;
      if (!workflowCannotReplay(health)) {
        recovered(cr.id, 'replays', now());
        continue;
      }
      const found: StuckWorkflow = {
        changeRequestId: cr.id,
        crNumber: cr.crNumber,
        attempt: health.attempt,
        reason: health.reason,
      };
      stuck.push(found);
      const since = failing.get(cr.id)?.since ?? now();
      failing.set(cr.id, { ...found, since });
      getLogger().error(
        {
          changeRequestId: cr.id,
          crNumber: cr.crNumber,
          workflowId,
          runId: health.runId,
          attempt: health.attempt,
          reason: health.reason,
          failingForMs: now().getTime() - since.getTime(),
        },
        WORKFLOW_TASK_FAILING,
      );
    }
  }
  lastSweep = { at: now(), probed, stuck };
  return lastSweep;
}
