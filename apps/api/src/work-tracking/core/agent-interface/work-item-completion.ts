import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { WorkItemCompletion } from '../ports/WorkItemCompletion.port.js';
import { completeIfStillReady } from '../work-items/complete-guarded.js';
import { completionExpectationOf } from '../work-items/completion.js';
import { factsOf } from './facts.js';

export class GuardedWorkItemCompletion implements WorkItemCompletion {
  async complete(customerId: string, workItemId: string, viewer: Viewer): Promise<boolean> {
    const facts = await factsOf(customerId, workItemId, viewer);
    const result = await completeIfStillReady(
      customerId,
      workItemId,
      completionExpectationOf(facts),
      viewer,
    );
    return result.completed;
  }
}
