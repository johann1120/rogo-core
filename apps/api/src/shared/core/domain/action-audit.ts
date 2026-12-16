// The action-audit context (_plans/change-request-agent-interface.md 2.7): what an agent's act
// carries into the services it calls, so the line each one writes says which tool asked, on whose
// decision, why, and under which approval and execution.
//
// Here, in the shared domain, because three areas pass it: platform's approvals build it when a
// person approves a stored request, change-requests' act tools build it when the policy lets the
// agent act alone, and every service an act reaches (`sendControlSignal`, `redoFromStep`,
// `overrideReview`, the reconciler; the ticket-decision service, the Dispatcher operations and
// `recover_cr` when they are built) takes it as an optional last argument. A caller that passes
// none — a person's route, the Dispatcher, the timer — writes its line exactly as before.
//
// The audit shape it becomes is `@rogo/audit-events`' `agent` object; the conversion, with the
// reason scrubbed and capped, is `platform/core/audit/action.ts`.

// `alone`: the policy let the agent act; `approval`: a person approved the stored request.
export type ActionDecision = 'alone' | 'approval';

// What came of the act. `done`: it took effect now; `reused`: a repeat of an execution already
// done, nothing sent again; `refused` / `failed`: a caller that records a refusal or a failure.
export type ActionOutcome = 'done' | 'reused' | 'refused' | 'failed';

export interface ActionAuditContext {
  // The interface's tool: `retry_step`, `redo_from_step`, `pause_cr`, …
  readonly tool: string;
  // Only full Ask actions bypass a card; preserve that decision on every audit fact.
  readonly access?: 'full' | 'confined';
  readonly decision: ActionDecision;
  // The agent's reason, as it gave it; scrubbed and capped on its way into a fact.
  readonly reason: string;
  // Who asked, as `actorId` records it: a System's `system:<id>`, or a person through a model's
  // `via:<conversationId>:<sub>` / `via:editor:<client>:<sub>` (11-rogo-toolsets).
  readonly requestedBy: string;
  // The person who approved (their subject); null on an act alone.
  readonly approvedBy: string | null;
  // The approval request; null on an act alone.
  readonly requestId: string | null;
  // The durable execution id the mutation runs under. A service that can find an execution's
  // effect by it (a redo's request row) reuses that effect on a repeat instead of acting twice;
  // one whose effect is idempotent by nature (pause, resume, cancel) records it.
  readonly executionId: string | null;
  // Set by a caller that already knows the outcome (the Dispatcher's recorded action, an
  // approval's refusal); a service that acts writes the outcome it saw.
  readonly outcome?: ActionOutcome;
  // A person through a model: the conversation and its model, or the editor. Absent for a System.
  readonly via?: ActionVia;
}

// How a person reached the tool (11-rogo-toolsets): the conversation and the session's model
// (null when not known), or their own editor.
export type ActionVia =
  | { readonly conversationId: string; readonly model: string | null }
  | { readonly editor: 'claude_code' | 'codex' };
