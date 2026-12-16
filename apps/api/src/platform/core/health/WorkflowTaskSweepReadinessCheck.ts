import { formatDuration } from '@rogo/api-schemas/primitives';

import type { ReadinessOutcome } from '../domain/system-status.js';
import type { IReadinessCheck } from '../ports/ReadinessCheck.port.js';

// "Does any change request's workflow fail to replay, and is anything looking?"
// (_plans/developer-loop-speed-and-judge-convergence.md 7.3).
//
// The invariant monitor's sweep asks Temporal's health of every in-flight change request and logs
// `workflow.task.failing` while one cannot replay (7.1). This check reads that sweep's last result
// — it never asks Temporal itself, so the status costs nothing more — and fails when the sweep
// found a workflow it could not replay, or when the sweep stopped coming. NON-BLOCKING: a wedged
// workflow strands its own change request, never the system; `degraded` names it on every page.
//
// It reads the sweep of THIS process. The in-process monitor (`INVARIANT_MONITOR_INTERVAL_MS`)
// runs in the api, which serves the status; with it off (the Temporal-scheduled mode sweeps in the
// worker) there is nothing here to read, and the check says so without failing.

/** One change request the last sweep found unable to replay. */
export interface StuckWorkflow {
  readonly changeRequestId: string;
  readonly crNumber: number;
  readonly attempt: number;
  readonly reason: string | null;
}

/** What the last sweep saw of the workflows. */
export interface WorkflowTaskSweep {
  readonly at: Date;
  // In-flight change requests whose workflow was asked.
  readonly probed: number;
  readonly stuck: readonly StuckWorkflow[];
}

export interface WorkflowTaskSweepDeps {
  readonly lastSweep: () => WorkflowTaskSweep | null;
  // The monitor's interval in this process; 0 when it does not run here.
  readonly intervalMs: number;
  readonly now?: () => number;
}

// A sweep older than this many intervals has stopped: the monitor died or hangs.
const LATE_AFTER_INTERVALS = 3;

// `90 s`, `2 min`.
function age(ms: number): string {
  return formatDuration(ms, { style: 'secondsThenMinutes' });
}

function named(stuck: StuckWorkflow): string {
  const who = `CR-${String(stuck.crNumber)}`;
  const why = stuck.reason === null ? '' : `: ${stuck.reason}`;
  return `${who} (workflow task attempt ${String(stuck.attempt)}${why})`;
}

export class WorkflowTaskSweepReadinessCheck implements IReadinessCheck {
  readonly id = 'workflows.replay';
  readonly title = 'Every in-flight change request’s workflow task replays';
  readonly blocking = false;

  constructor(private readonly deps: WorkflowTaskSweepDeps) {}

  run(): Promise<ReadinessOutcome> {
    return Promise.resolve(this.outcome());
  }

  private outcome(): ReadinessOutcome {
    const sweep = this.deps.lastSweep();
    const { intervalMs } = this.deps;
    if (sweep === null) {
      return {
        passed: true,
        detail:
          intervalMs > 0
            ? `No sweep yet: the invariant monitor sweeps every ${age(intervalMs)}.`
            : 'The invariant monitor does not sweep in this process (INVARIANT_MONITOR_INTERVAL_MS is 0): a workflow that cannot replay is found only when its change request is read.',
      };
    }
    const sinceMs = (this.deps.now?.() ?? Date.now()) - sweep.at.getTime();
    if (sweep.stuck.length > 0) {
      const [first] = sweep.stuck;
      return {
        passed: false,
        detail: `The sweep ${age(sinceMs)} ago found ${String(sweep.stuck.length)} workflow(s) that cannot replay: ${sweep.stuck.map((s) => named(s)).join('; ')}. Redo the change request from its step.`,
        ...(first !== undefined && {
          fix: {
            label: `Redo CR-${String(first.crNumber)}`,
            href: `/change-requests/${first.changeRequestId}?act=redo`,
          },
        }),
      };
    }
    if (intervalMs > 0 && sinceMs > LATE_AFTER_INTERVALS * intervalMs) {
      return {
        passed: false,
        detail: `The invariant monitor's last sweep was ${age(sinceMs)} ago (it sweeps every ${age(intervalMs)}): a workflow that cannot replay would go unseen.`,
      };
    }
    return {
      passed: true,
      detail: `The sweep ${age(sinceMs)} ago asked ${String(sweep.probed)} workflow(s); none fails to replay.`,
    };
  }
}
