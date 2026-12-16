// A level's submit gate as an ordered list of steps (design-levels-adoption 1.3): the level's own
// rules — what its payload alone must say — and, in their place among them, the registered checks
// it is held to (`check.ts`). Every step is asked and every finding is kept, in step order, as
// `allFindings` does for a list of rules (`structured-contract/gate-findings.ts`), so a gate whose
// mechanical rules moved into the registry still words one denial exactly as it did.
//
// A check step reads its delivery and its context off the gate's payload and context: the check
// declares the narrow shape it needs, the gate says where that is. An advisory check's findings
// never refuse (`blockingFindings`). Every check step's whole result — blocking and advisory, clear
// items included — is what `checkResultsOf` gives the delivery's record (`recorded-checks.ts`).
//
// Pure: no I/O, no clock.

import {
  blockingFindings,
  type Check,
  type CheckMode,
  type CheckResult,
  withCheckWaiver,
} from './check.js';
import type { LevelDefinition } from './level.js';

export interface GateStep<TPayload, TCtx, TFinding> {
  // What this step refuses the payload for, in its order.
  findings(payload: TPayload, ctx: TCtx): readonly TFinding[];
  // A check step's whole result — advisory findings and per-item outcomes included. Absent: a
  // level rule, which says only what it refuses.
  result?(payload: TPayload, ctx: TCtx): CheckResult<unknown>;
  // A check step's registered check: its id and mode. Absent: a level rule.
  readonly check?: { readonly id: string; readonly mode: CheckMode };
}

/** A level rule — one finding or none — as a step. */
export function ruleStep<TPayload, TCtx, TFinding>(
  rule: (payload: TPayload, ctx: TCtx) => TFinding | null,
): GateStep<TPayload, TCtx, TFinding> {
  return {
    findings: (payload, ctx) => {
      const finding = rule(payload, ctx);
      return finding === null ? [] : [finding];
    },
  };
}

/** A registered check as a step, its delivery and context read off the gate's. */
export function checkStep<TPayload, TCtx, TDelivery, TContext, TFinding>(
  check: Check<TDelivery, TContext, TFinding>,
  delivery: (payload: TPayload, ctx: TCtx) => TDelivery,
  context: (payload: TPayload, ctx: TCtx) => TContext,
): GateStep<TPayload, TCtx, TFinding> {
  const result = (payload: TPayload, ctx: TCtx): CheckResult<TFinding> =>
    withCheckWaiver(check.run(delivery(payload, ctx), context(payload, ctx)), ctx);
  return {
    findings: (payload, ctx) => blockingFindings(check, result(payload, ctx)),
    result,
    check: { id: check.id, mode: check.mode },
  };
}

/** Every step asked, every finding kept, in step order. */
export function stepFindings<TPayload, TCtx, TFinding>(
  steps: readonly GateStep<TPayload, TCtx, TFinding>[],
  payload: TPayload,
  ctx: TCtx,
): TFinding[] {
  return steps.flatMap((step) => step.findings(payload, ctx));
}

/**
 * The result of every check step, in step order: what a delivery's record keeps of its checks. A
 * check that cannot run on the context it is handed — one the gate did not judge the payload with,
 * missing what the check reads — is recorded `not_checked` (`check_unrunnable`), never left out: a
 * record without it would read as clear (plan-review-on-the-shared-doer-reviewer-base 4.1).
 */
export function checkResultsOf<TPayload, TCtx, TFinding>(
  steps: readonly GateStep<TPayload, TCtx, TFinding>[],
  payload: TPayload,
  ctx: TCtx,
): CheckResult<unknown>[] {
  return steps.flatMap((step) => {
    if (step.result === undefined) return [];
    try {
      return [step.result(payload, ctx)];
    } catch {
      // silent-catch-ok: the answer is the result itself — the check recorded `not_checked`
      // (`check_unrunnable`) on the delivery, shown to its reviewer; the gate ran the same pure
      // function on the context it judged, so only a context it never judged can throw here.
      const checkId = step.check?.id ?? '';
      return [
        {
          checkId,
          findings: [],
          items: [
            { kind: 'part', id: checkId, outcome: 'not_checked', codes: ['check_unrunnable'] },
          ],
        },
      ];
    }
  });
}

/** The ids of the checks a gate's steps run, in step order. */
export function gateCheckIds<TPayload, TCtx, TFinding>(
  steps: readonly GateStep<TPayload, TCtx, TFinding>[],
): string[] {
  return steps.flatMap((step) => (step.check === undefined ? [] : [step.check.id]));
}

/**
 * Every way a gate's check steps (`ran`, in step order) depart from what its level declares
 * (`LevelDefinition.checks`); `[]` when they agree. The declaration is the source of truth: the
 * gate runs each declared check exactly once and no other, in the declared order — save the ones
 * `runElsewhere` names, which the engine runs for every contract by its capabilities rather than
 * a level's gate (`judgeGate`: the obligation ledger, the claims). Where a check sits among the
 * level's own rules is the gate's — the order of a denial's findings — so the steps, not the
 * declaration, place it.
 */
export function gateDeclarationErrors(
  level: Pick<LevelDefinition, 'id' | 'checks'>,
  ran: readonly string[],
  runElsewhere: readonly string[],
): string[] {
  const declared = level.checks.filter((id) => !runElsewhere.includes(id));
  const errors: string[] = [
    ...ran
      .filter((id) => !level.checks.includes(id))
      .map((id) => `its gate runs "${id}", which the level does not declare`),
    ...ran
      .filter((id) => runElsewhere.includes(id))
      .map((id) => `its gate runs "${id}", which the engine runs for every contract`),
    ...ran
      .filter((id, index) => ran.indexOf(id) !== index)
      .map((id) => `its gate runs "${id}" twice`),
    ...declared
      .filter((id) => !ran.includes(id))
      .map((id) => `it declares "${id}", which its gate never runs`),
  ];
  if (errors.length === 0 && declared.join('\n') !== ran.join('\n')) {
    errors.push(`its gate runs ${ran.join(', ')}, not the declared order ${declared.join(', ')}`);
  }
  return errors;
}

/**
 * A level's gate steps, held to its declaration when the gate is built: a check the level does
 * not declare, one it declares that no step runs, or one out of the declared order fails the
 * import (as `createLevelRegistry` does), never a run.
 */
export function levelGateSteps<TPayload, TCtx, TFinding>(
  level: Pick<LevelDefinition, 'id' | 'checks'>,
  steps: readonly GateStep<TPayload, TCtx, TFinding>[],
  runElsewhere: readonly string[],
): readonly GateStep<TPayload, TCtx, TFinding>[] {
  const errors = gateDeclarationErrors(level, gateCheckIds(steps), runElsewhere);
  if (errors.length > 0) {
    throw new Error(
      `The gate of level "${level.id}" departs from its declaration: ${errors.join('; ')}`,
    );
  }
  return steps;
}
