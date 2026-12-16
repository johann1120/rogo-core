// Whether a change request's workflow can still act, memoised. The health
// probe is a Temporal round-trip, and both the CR page (its snapshot, refetched
// on every burst of change) and PipelineView (the Dashboard and the Work Items
// chips) ask it. Health moves on the order of seconds, so one probe per CR per
// five seconds is plenty, and one memo shared by every reader means a page and
// the Dashboard open side by side cost one probe, not two. Pruned on every
// read: the map holds only the CRs someone looked at in the window.

import type {
  IWorkflowEngine,
  WorkflowHealth,
} from '../../../shared/core/ports/WorkflowEngine.port.js';
import { workflowIdFor } from '../domain/workflow-id.js';

const HEALTH_MEMO_MS = 5000;

export class WorkflowHealthCache {
  private readonly memo = new Map<string, { at: number; value: WorkflowHealth }>();

  constructor(
    // Resolved at each probe, so the cache can be built before the engine is
    // registered.
    private readonly engine: () => Pick<IWorkflowEngine, 'health'>,
    private readonly now: () => number = Date.now,
  ) {}

  async health(changeRequestId: string): Promise<WorkflowHealth> {
    const now = this.now();
    for (const [id, entry] of this.memo) {
      if (now - entry.at >= HEALTH_MEMO_MS) this.memo.delete(id);
    }
    const hit = this.memo.get(changeRequestId);
    if (hit !== undefined) return hit.value;
    const value = await this.engine().health(workflowIdFor(changeRequestId));
    this.memo.set(changeRequestId, { at: now, value });
    return value;
  }
}
