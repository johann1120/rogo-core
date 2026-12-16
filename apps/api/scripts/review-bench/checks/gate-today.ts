// `gate-today` / `gate-today-hld`: the submit gate as it stands, on a delivered detailed design
// (`gate-today`) or high-level design (`gate-today-hld`, over the `review-bench-hld` corpus) at its
// base SHA.
//
// The real path of a submit, nothing re-implemented: `judgedGateContext` reads what the answers
// cite through the submit's one worktree reader (`worktree-read.ts`) and runs the contract's
// `prepareGate`; `judgeGate` then asks the contract's own rules and registered checks, the
// obligation ledger's (conformance and evidence checks, the work-citation check), the review
// protocol's, and on a revise the scope rule, and returns the one refusal. What the ledger found
// per obligation is the registered `obligation-ledger` check's result, read through the check
// registry (`core/levels/checks.ts`, design-levels-adoption 1.3) — the one function the gate runs. The
// contract is the producer's own (`detailedDesignContract`, `solutionDesignContract`); its gate
// context is its own `buildGateContext`'s, fed what the change request held at the delivery
// (`design-at-base.ts`).
//
// Advisory checks (design-levels-adoption principle 9 — `architect.interfaces`, `design.trace`):
// never a refusal, so never an item; what each recorded on the delivery's output (`toOutput`, the
// record its reviewer is shown) is reported as a note per design, every part it flagged named — the
// false-flag reading a promotion to blocking waits on.
//
// Items: every obligation on the doer's list (and any the refusal names off it). Flagged: the
// refusal names it (`GateRefusal.obligationIds`), with the codes of the ledger findings naming it.
// Not checked: a `holds` the gate passed without holding the bytes it cites (the stamp's
// `verified: not_checked`). Clear: the rest. A refusal naming no obligation — the detailed
// design's own structural rules — is reported, not scored.

import type { DocumentConformance } from '@rogo/api-schemas';
import { oneLine } from '@rogo/api-schemas/primitives';
import { recordedChecksIn } from '../../../src/change-requests/core/doer-reviewer/recorded-checks.js';
import { checkOf } from '../../../src/change-requests/core/levels/checks.js';
import { reviseOf } from '../../../src/change-requests/core/review-protocol/revise-base.js';
import {
  reviseScopeFindings,
  reviseScopeOf,
} from '../../../src/change-requests/core/review-protocol/revise-scope-rule.js';
import { judgedGateContext } from '../../../src/change-requests/core/structured-contract/build-config.js';
import { judgeGate } from '../../../src/change-requests/core/structured-contract/obligations.js';
import type { BenchCheck, CheckedItem, DesignCheckResult, DesignInput } from '../check.js';
import { stateless } from '../check.js';
import {
  type DesignSubject,
  designAtBase,
  detailedDesignSubject,
  solutionDesignSubject,
  type WithDocuments,
} from './design-at-base.js';

// What `documentConformance` the gate stamps: the payload's rows, as both producers carry them.
type Rows = readonly DocumentConformance[];

/** The gate-today check over `subject`, named `name`. */
export function gateTodayCheckFor<
  TPayload extends { documentConformance?: Rows },
  TCtx extends WithDocuments,
>(name: string, subject: DesignSubject<TPayload, TCtx>): BenchCheck {
  return {
    name,
    description: `Today's submit gate (judgeGate over the ${subject.activity} contract, evidence read by judgedGateContext) on the delivered result.json at the base SHA`,
    targets: 'obligations',
    open: () => Promise.resolve(stateless((input) => runGateToday(subject, input))),
  };
}

export const gateTodayCheck: BenchCheck = gateTodayCheckFor('gate-today', detailedDesignSubject);
export const gateTodayHldCheck: BenchCheck = gateTodayCheckFor(
  'gate-today-hld',
  solutionDesignSubject,
);

// How much of a ledger finding's prose an item keeps: enough to read why.
const DETAIL_MAX = 400;

async function runGateToday<
  TPayload extends { documentConformance?: Rows },
  TCtx extends WithDocuments,
>(subject: DesignSubject<TPayload, TCtx>, input: DesignInput): Promise<DesignCheckResult> {
  const { contract } = subject;
  const { payload, ctx, notes, warnings } = await designAtBase(subject, input);
  const judged = await judgedGateContext(contract, payload, ctx, input.worktree);
  const refusal = judgeGate(contract, payload, judged);
  const codesOf = new Map<string, Set<string>>();
  const reasonOf = new Map<string, string>();
  // The ledger's findings — the registered check's — and, on a revise, the scope rule's: each as
  // `judgeGate` asked it.
  const ledger = checkOf('obligation-ledger').run({ contract, payload }, judged);
  const scope = reviseScopeFindings(contract, payload, judged);
  for (const finding of [...ledger.findings, ...scope]) {
    for (const id of finding.obligationIds ?? []) {
      codesOf.set(id, (codesOf.get(id) ?? new Set()).add(finding.code));
      if (!reasonOf.has(id)) reasonOf.set(id, oneLine(finding.reason, DETAIL_MAX));
    }
  }
  const flagged = new Set(refusal?.obligationIds);
  // Per obligation on the doer's list, in its order: what the check found of it.
  const onList = ledger.items.filter((item) => item.kind === 'obligation');
  const outcomeOf = new Map(onList.map((item) => [item.id, item.outcome]));
  const ids = [...new Set([...onList.map((item) => item.id), ...flagged])];
  const items: CheckedItem[] = ids.map((id) => {
    if (flagged.has(id)) {
      const codes = [...(codesOf.get(id) ?? [])].toSorted((a, b) => a.localeCompare(b));
      return {
        kind: 'obligation',
        id,
        verdict: 'flagged',
        call: codes.join('+') || 'refused',
        ...(codes.length > 0 && { detail: `${codes.join(', ')}: ${reasonOf.get(id) ?? ''}` }),
      };
    }
    return {
      kind: 'obligation',
      id,
      verdict: outcomeOf.get(id) === 'not_checked' ? 'not_checked' : 'clear',
    };
  });
  const scored = new Set(ids);
  const ownFindings = refusal === null ? [] : (contract.gateFindings?.(payload, judged) ?? []);
  const refusals = [...ownFindings, ...scope]
    .filter((finding) => (finding.obligationIds ?? []).every((id) => !scored.has(id)))
    .map((finding) => ({ code: finding.code, reason: finding.reason }));
  return {
    items,
    refusals,
    usage: null,
    notes: [
      ...notes,
      ...advisoryNotes(contract, payload, judged),
      ...scopeNote(contract, payload, judged),
      ...(warnings.length === 0
        ? []
        : [`${String(warnings.length)} not-checked notice(s) from the evidence rules`]),
    ],
  };
}

// What the delivery's advisory checks recorded for its reviewer, one note per check: none recorded
// is a note too, so a clean design is told apart from one the check never ran on.
function advisoryNotes<TPayload, TCtx>(
  contract: { toOutput(payload: TPayload, ctx: TCtx): unknown },
  payload: TPayload,
  judged: TCtx,
): string[] {
  let output: unknown;
  try {
    output = contract.toOutput(payload, judged);
  } catch (error) {
    return [`advisory checks not read: toOutput threw — ${String(error)}`];
  }
  const recorded = recordedChecksIn(output);
  if (recorded.length === 0) return ['advisory checks: none recorded anything'];
  return recorded.map(
    (check) =>
      `advisory ${check.checkId}: ${check.codes.join(', ')} — ${check.items
        .map((item) => `${item.id} (${(item.codes ?? [item.outcome]).join('+')})`)
        .join('; ')}`,
  );
}

// What the revise scope rule did with a revise: off (no failed entry bounds it), or what it found
// outside the bound and how much of that a `fixes` row justified.
function scopeNote<TPayload, TCtx>(
  contract: Parameters<typeof reviseScopeOf<TPayload, TCtx>>[0],
  payload: TPayload,
  judged: TCtx,
): string[] {
  if (reviseOf(judged) === undefined) return [];
  const scope = reviseScopeOf(contract, payload, judged);
  if (scope === null) return ['revise scope rule off: no failed entry carries a bound'];
  return [
    `revise scope rule ran: ${String(scope.outside.length)} part(s) changed outside the failed list, ${String(scope.accepted.length)} justified by a fixes row, ${String(scope.unjustified.length)} not`,
  ];
}
