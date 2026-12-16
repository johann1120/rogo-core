// One-method contract every Redis Streams consumer implements. Lives in
// infrastructure/ because it's a transport-shaped seam, not a domain port —
// the loop substitutes consumers (LSP) but no outer caller looks one up.

import type { WorkflowEvent } from '../../../change-requests/core/domain/workflow.js';

export interface IEventConsumer {
  consume(event: WorkflowEvent): Promise<void>;
}
