// The fixture level's doer (design-levels-adoption 1.4): its adapter — the `DoerAdapter` port plus
// the `RevisableDoer` one, so a revise is an envelope of edits — and the slice of its contract the
// framework judges and records: its own rule (ids unique) and, in its place, the registered check
// its level names, read through the registry.

import { doerDecisionSchema, type ReviseEdit } from '@rogo/api-schemas';
import { z } from 'zod';
import { deliveryContract } from '../../../src/change-requests/core/doer-reviewer/contract.js';
import { writeDoerDelivery } from '../../../src/change-requests/core/doer-reviewer/delivery.js';

import type { GateStep } from '../../../src/change-requests/core/doer-reviewer/gate-steps.js';
import {
  checkResultsOf,
  checkStep,
  ruleStep,
  stepFindings,
} from '../../../src/change-requests/core/doer-reviewer/gate-steps.js';
import { recordedChecksOf } from '../../../src/change-requests/core/doer-reviewer/recorded-checks.js';
import type {
  DoerAdapter,
  ReviewProtocolGateContext,
  RevisableDoer,
  ReviseApplied,
} from '../../../src/change-requests/core/review-protocol/adapter.js';
import {
  changedKeys,
  decisionsIn,
} from '../../../src/change-requests/core/review-protocol/adapter.js';
import {
  gateFindingsOf,
  gateReasonOf,
} from '../../../src/change-requests/core/structured-contract/gate-findings.js';
import type { JudgedContract } from '../../../src/change-requests/core/structured-contract/obligations.js';
import type { FixtureItem, FixtureTraceContext, FixtureTraceFinding } from './check.js';
import { FIXTURE_REGISTRY } from './registry.js';

export const fixturePayloadSchema = z.object({
  items: z.array(z.object({ id: z.string(), text: z.string(), traces: z.string() })),
  decisions: z.array(doerDecisionSchema).optional(),
});

export type FixturePayload = z.infer<typeof fixturePayloadSchema>;

export interface FixtureGateContext extends FixtureTraceContext {
  reviewProtocol?: ReviewProtocolGateContext;
}

type Finding = FixtureTraceFinding | { rule: 'fixture_id_duplicate'; ids: string[] };

const itemPart = (id: string): string => `item ${id}`;

export const fixtureDoerAdapter: DoerAdapter<FixturePayload, FixtureGateContext> &
  Required<Pick<RevisableDoer<FixturePayload>, 'partsOf' | 'partsAt' | 'partValue' | 'apply'>> = {
  side: 'doer',
  anchorKinds: ['section'],
  contextOf: (ctx) => ctx.reviewProtocol,
  decisionsOf: (payload) => decisionsIn(payload),
  whatChanged: (prev, next) => changedKeys(prev.items, next.items, (item) => itemPart(item.id)),
  partsOf: (payload) => payload.items.map((item) => itemPart(item.id)),
  partsAt: (anchor, payload) =>
    payload.items.filter((i) => itemPart(i.id) === anchor).map((i) => itemPart(i.id)),
  partValue: (payload, part) => payload.items.find((item) => itemPart(item.id) === part),
  apply: (prev, edits) => applyEdits(prev, edits),
};

function applyEdits(prev: FixturePayload, edits: readonly ReviseEdit[]): ReviseApplied {
  let items = prev.items;
  for (const edit of edits) {
    const named = items.some((item) => itemPart(item.id) === edit.part);
    if (edit.op !== 'replace' || !named) return { error: `no part ${edit.part} to replace` };
    items = items.map((item) =>
      itemPart(item.id) === edit.part ? (edit.value as FixtureItem) : item,
    );
  }
  return { payload: { ...prev, items } };
}

// The doer's own rule: what its payload alone must say.
const uniqueIdsRule = (payload: FixturePayload): Finding | null => {
  const ids = payload.items.map((item) => item.id);
  const twice = [...new Set(ids.filter((id, at) => ids.indexOf(id) !== at))];
  return twice.length === 0 ? null : { rule: 'fixture_id_duplicate', ids: twice };
};

const GATE_STEPS: readonly GateStep<FixturePayload, FixtureGateContext, Finding>[] = [
  ruleStep(uniqueIdsRule),
  checkStep(
    FIXTURE_REGISTRY.check('fixture.trace'),
    (payload) => payload,
    (_payload, ctx) => ctx,
  ),
];

const render = (finding: Finding): string => `${finding.rule}: ${finding.ids.join(', ')}`;

export const fixtureDoerContract: JudgedContract<FixturePayload, FixtureGateContext> = {
  activityType: 'fixture_doer',
  reviewProtocol: fixtureDoerAdapter,
  gate: (payload, ctx) =>
    gateReasonOf(gateFindingsOf(stepFindings(GATE_STEPS, payload, ctx), render)),
};

/** The doer's output: its payload, and what its checks recorded for its reviewer. */
export function fixtureDoerOutput(payload: FixturePayload, ctx: FixtureGateContext) {
  const recorded = recordedChecksOf(
    checkResultsOf(GATE_STEPS, payload, ctx),
    (id) => FIXTURE_REGISTRY.checksOf('fixture').find((check) => check.id === id),
    (finding) => (finding as Finding).rule,
  );
  return writeDoerDelivery(
    deliveryContract({
      contractId: 'fixture@1',
      side: 'doer',
      levelId: 'fixture',
      payloadSchema: fixturePayloadSchema,
    }),
    { summary: 'Fixture delivery', payload },
    { identity: {}, checks: recorded },
  );
}
