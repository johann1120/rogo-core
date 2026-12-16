// What a decision's answer did on its own (_plans/jev/jev-pilots-implementation.md 7.2): one action
// per decision, written on its `change_requests.model_decisions` row BEFORE the action is taken, and
// settled after with what came of it. The record is what makes an automatic action happen at most
// once — a second asker, a redelivered event or a restarted process finds it and does nothing —
// and what keeps it from looping: a change request acts at most once on each (level, phase, step),
// so a second park on the same step never acts again.
//
// A record with no outcome is an action that was recorded and never settled: the process stopped
// between the record and the signal. It is never retried: the park waits for a person.

export type DecisionActionKind = 'resume';

export interface DecisionAction {
  // The decision whose answer acts; its row carries the record.
  readonly decisionId: string;
  readonly purpose: string;
  readonly changeRequestId: string;
  readonly kind: DecisionActionKind;
  // The park acted on: its `cr.blocked` event id, and where it parked.
  readonly parkEventId: string;
  readonly level: 'cr' | 'phase';
  readonly phaseId: string | null;
  readonly stepIndex: number;
  // The actor id the action is taken as (`system:decisions`).
  readonly by: string;
  readonly recordedAt: Date;
}

// sent: the signal went out; stale: the re-check just before it found the park over or the control
// service refusing; failed: the signal itself failed.
export type DecisionActionOutcome = 'sent' | 'stale' | 'failed';

export interface DecisionActionRow extends DecisionAction {
  // Null until settled.
  readonly outcome: DecisionActionOutcome | null;
  readonly detail: string | null;
  readonly settledAt: Date | null;
}

export type RecordActionResult =
  | { readonly recorded: true }
  | {
      readonly recorded: false;
      // decision_acted: this decision has its action already; step_acted: another decision of the
      // change request acted on the same (purpose, kind, level, phase, step); no_decision: no row
      // of this change request and purpose has the id.
      readonly why: 'decision_acted' | 'step_acted' | 'no_decision';
    };

// Where an action acts, as its record keys it: unique per change request and purpose.
export function actionKeyOf(
  action: Pick<DecisionAction, 'kind' | 'level' | 'phaseId' | 'stepIndex'>,
): string {
  return [action.kind, action.level, action.phaseId ?? 'cr', String(action.stepIndex)].join(':');
}

export interface IDecisionActions {
  // Writes the action on its decision's row, unless that row has one already or another decision
  // of the change request and purpose holds the same action key. Atomic: of two concurrent
  // records, one is written.
  record(action: DecisionAction): Promise<RecordActionResult>;
  // What came of a recorded action. Settling twice keeps the first outcome.
  settle(
    decisionId: string,
    outcome: DecisionActionOutcome,
    detail: string | null,
    at: Date,
  ): Promise<void>;
  // Every action recorded for a change request, oldest first.
  forChangeRequest(changeRequestId: string): Promise<DecisionActionRow[]>;
}

let _impl: IDecisionActions | undefined;

export function registerDecisionActions(impl: IDecisionActions): void {
  _impl = impl;
}

export function getDecisionActions(): IDecisionActions {
  if (!_impl) {
    throw new Error('IDecisionActions not wired. Call wireSharedPorts() first.');
  }
  return _impl;
}

export function resetDecisionActions(): void {
  _impl = undefined;
}
