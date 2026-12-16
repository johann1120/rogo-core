// The gate comment ledger, shadow (_plans/jev/jev-pilots-implementation.md 5.1, 5.2; #21): when
// a reviewer opens round N ≥ 2 of a gate, every item the gate's earlier rejections asked for is
// put to `gate_comment_addressed` against the delivery the round reviews — one Noul per item, one
// row per (item, delivery), many items to a request (`startDecideBatch`). The answers are only
// recorded: nothing reads them back yet (7.3 is built and left off).
//
// Asked from the reviewer's history build (`gate-history-builder.ts`), never awaited: the build
// returns what it returns today whatever the model does. Parallel reviewers of one round ask the
// same subjects, and the claim gives each item one row.

import type { GatePosition } from '../../gate-history/gate.js';
import { buildGateTrail, type GateTrail, type StepFolder } from '../../gate-history/trail.js';
import { type DecideBatchRun, decideHasRoute, startDecideBatch } from '../decide.js';
import { decidePurpose } from '../purposes.js';
import type { DecisionScope, DecisionSubject } from '../types.js';
import { type DeliveryReads, deliveryOf, deliveryState, type LedgerDelivery } from './delivery.js';
import { type LedgerItem, ledgerItems } from './items.js';
import { addressedQuestion, itemState } from './questions.js';
import { type LedgerGate, ledgerGateOf, ledgerSubject } from './subject.js';

export const GATE_LEDGER_PURPOSE = 'gate_comment_addressed';

// What one round of a gate asks: the items of every round before it, against its delivery.
export interface LedgerPlan {
  readonly round: number;
  readonly gate: LedgerGate;
  readonly delivery: LedgerDelivery;
  readonly items: readonly LedgerItem[];
}

// Whether the ledger is asked at all.
export function ledgerOn(): boolean {
  return decidePurpose(GATE_LEDGER_PURPOSE).mode !== 'off';
}

// Whether the ledger's model can be reached from this box: asked before any of its reads (the
// trail, the documents or the diff, the cited files, the scope), so a box with no route for its
// model or a fallback — production today — does no git or database work for it on any gate round.
export function ledgerRouted(): Promise<boolean> {
  return decideHasRoute(GATE_LEDGER_PURPOSE);
}

// Round `round`'s plan from the gate's trail through it. Null below round 2, without a delivery,
// or with nothing to ask.
export function ledgerPlanFromTrail(
  position: GatePosition,
  trail: GateTrail,
  round: number,
): LedgerPlan | null {
  if (round < 2) return null;
  const gate = ledgerGateOf(position);
  if (gate === null) return null;
  const delivery = deliveryOf(trail, round);
  if (delivery === null) return null;
  const items = ledgerItems(trail.rounds.filter((r) => r.cycle < round));
  if (items.length === 0) return null;
  return { round, gate, delivery, items };
}

// The plan a reviewer's run starts, from its gate's folders read through the round in flight.
export function ledgerPlan(
  position: GatePosition,
  folders: readonly StepFolder[],
): LedgerPlan | null {
  if (position.role !== 'reviewer' || position.cycle < 2) return null;
  const trail = buildGateTrail({ ...position, cycle: position.cycle + 1 }, folders);
  return ledgerPlanFromTrail(position, trail, position.cycle);
}

export interface LedgerAt {
  readonly changeRequestId: string;
  // The phase row of a phase gate; null at the change request's level.
  readonly phaseId: string | null;
}

// Each item of a plan with its row's subject.
export function ledgerSubjects(
  at: LedgerAt,
  plan: LedgerPlan,
): { readonly item: LedgerItem; readonly subject: DecisionSubject }[] {
  const identity = {
    changeRequestId: at.changeRequestId,
    gateStepIndex: plan.gate.stepIndex,
    phaseId: at.phaseId,
    round: plan.round,
    commit: plan.delivery.commit,
  };
  return plan.items.map((item) => ({ item, subject: ledgerSubject(identity, item.key) }));
}

export interface StartLedgerInput {
  readonly at: LedgerAt;
  readonly position: GatePosition;
  readonly plan: LedgerPlan;
  readonly reads: DeliveryReads;
  readonly scope: DecisionScope;
  readonly correlationId?: string | null;
}

export function startLedger(input: StartLedgerInput): DecideBatchRun {
  return startDecideBatch(GATE_LEDGER_PURPOSE, {
    state: deliveryState(input.position, input.plan.delivery, input.reads),
    items: ledgerSubjects(input.at, input.plan).map(({ item, subject }) => ({
      subject,
      state: itemState(item),
      questions: [addressedQuestion(item)],
    })),
    scope: { ...input.scope, changeRequestId: input.at.changeRequestId },
    correlationId: input.correlationId ?? null,
  });
}
