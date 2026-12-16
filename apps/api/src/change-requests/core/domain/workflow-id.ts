// The ONE place the Temporal workflow id shape is written (architecture-review
// Phase 8). Since Phase 7 there is exactly one workflow per change request and
// its id is derived from the CR id, so nothing stores it: control, the
// reconciler, tickets and the engine all compute it from the CR they hold.
export function workflowIdFor(changeRequestId: string): string {
  return `cr-${changeRequestId}`;
}
