// A blocking finding's target (verified-review-cycle 5.2): the ONE part — or claim — of the
// reviewed doer delivery it is about, in that doer's part vocabulary (`checkpoint.ts`
// `deliveredPartsOf`: the parts a revise edits, a claim as `claim <id>`). Beside the obligation it
// disputes (the ledger rule, 7.4), it is what a later round reads the finding by: the carry keys
// on the part (5.6), the closed rows and the concern id on obligation + target (5.5, 8.1,
// `concern-key.ts`).
//
// What names it: the finding's `target` when the reviewer wrote one, else its anchor. Either is
// resolved against the reviewed delivery's parts, the first step that names any deciding:
//
//   1. the text IS a part (`file src/a.ts`, `claim k3`, `P2.S1`, `summary`);
//   2. the parts the doer adapter's `partsAt` names for it, as an anchor or a locator
//      (`claim:k3` → `claim k3`, `detailed-design#summary` → `summary`, `src/a.ts:14` → the
//      developer's `src/a.ts`; a trailing `*` names every part with that prefix), that the
//      delivery has;
//   3. the parts whose key — what follows their kind word — is the text (`k3` → `claim k3`,
//      `src/a.ts` → `file src/a.ts`).
//
// Exactly one part: the target. With a `target`, none or several is refused
// (`blocking_finding_target_unknown`); without one, an anchor that names none or several is
// refused as naming no target (`blocking_finding_without_target`). A would-be part — a narrative
// sub-part or a claim the delivery does not have yet — is no part of the reviewed payload: an
// omission targets the part that must change to hold it.
//
// Binding only where it can be read: a reviewer whose adapter declares `findingTargets`, given the
// delivery it reviews (`ReviewProtocolGateContext.reviewed`), whose doer adapter has `partsAt`,
// `partsOf` and `partValue`. Anything else — the final review, a reviewer whose gate holds no
// delivery of its producer, a doer that revises whole — keeps today's rule: no target asked.
//
// PURE.

import type {
  ReviewedDelivery,
  ReviewProtocolAdapter,
  ReviewProtocolGateContext,
} from './adapter.js';
import { partMatches } from './adapter.js';
import { deliveredPartsOf } from './checkpoint.js';
import type { ProtocolFinding } from './deliveries.js';

// Where a finding's target came from.
export type TargetSource = 'target' | 'anchor';

export type FindingTargetOutcome =
  // The one part it targets.
  | { part: string; from: TargetSource }
  // No `target`, and the anchor names no part (`parts` empty) or several.
  | { missing: true; anchor: string | null; parts: string[] }
  // A `target` naming no part of the reviewed delivery (`parts` empty), or several.
  | { unknown: true; target: string; parts: string[] };

/** Whether findings on this delivery are bound to a part: its doer adapter can name them. */
export function targetsBind(reviewed?: ReviewedDelivery): reviewed is ReviewedDelivery {
  const { adapter } = reviewed ?? {};
  return (
    adapter?.side === 'doer' &&
    adapter.partsAt !== undefined &&
    adapter.partsOf !== undefined &&
    adapter.partValue !== undefined
  );
}

/** The parts of the reviewed delivery a target or an anchor names, in the delivery's order. */
export function partsNamedBy(text: string, reviewed: ReviewedDelivery): string[] {
  const named = text.trim();
  if (named === '' || !targetsBind(reviewed)) return [];
  const parts = deliveredPartsOf(reviewed.adapter, reviewed.payload).parts.map((p) => p.part);
  if (parts.includes(named)) return [named];
  const patterns = reviewed.adapter.partsAt?.(named, reviewed.payload) ?? [];
  const at = parts.filter((part) => partMatches(part, patterns));
  if (at.length > 0) return at;
  return parts.filter((part) => {
    const space = part.indexOf(' ');
    return space !== -1 && part.slice(space + 1) === named;
  });
}

/** What one finding targets on the reviewed delivery. */
export function findingTargetOf(
  finding: Pick<ProtocolFinding, 'target' | 'anchor'>,
  reviewed: ReviewedDelivery,
): FindingTargetOutcome {
  const target = finding.target?.trim() ?? '';
  if (target !== '') {
    const parts = partsNamedBy(target, reviewed);
    const [only] = parts;
    return parts.length === 1 && only !== undefined
      ? { part: only, from: 'target' }
      : { unknown: true, target, parts };
  }
  const anchor = finding.anchor?.trim() ?? '';
  const parts = anchor === '' ? [] : partsNamedBy(anchor, reviewed);
  const [only] = parts;
  return parts.length === 1 && only !== undefined
    ? { part: only, from: 'anchor' }
    : { missing: true, anchor: anchor === '' ? null : anchor, parts };
}

/**
 * The reviewed delivery a reviewer's findings are bound to on this run, or undefined when they are
 * not: an adapter that does not declare `findingTargets`, no protocol context, no reviewed
 * delivery, or one whose doer cannot name its parts.
 */
export function boundDeliveryOf<TPayload, TGateCtx>(
  adapter: ReviewProtocolAdapter<TPayload, TGateCtx> | undefined,
  ctx: TGateCtx,
): ReviewedDelivery | undefined {
  if (adapter?.side !== 'reviewer' || adapter.findingTargets !== true) return undefined;
  const reviewed = adapter.contextOf(ctx)?.reviewed;
  return targetsBind(reviewed) ? reviewed : undefined;
}

/**
 * Each blocking finding's target part, by finding id, where it resolves to one — what the
 * reviewer's failed list is stamped with (`failed-list.ts`, `target`). Empty when findings are not
 * bound on this run.
 */
export function findingTargetsOf<TPayload, TGateCtx>(
  adapter: ReviewProtocolAdapter<TPayload, TGateCtx> | undefined,
  payload: TPayload,
  ctx: TGateCtx,
): ReadonlyMap<string, string> {
  const reviewed = boundDeliveryOf(adapter, ctx);
  if (reviewed === undefined || adapter?.side !== 'reviewer') return new Map();
  return new Map(
    adapter.findingsOf(payload).flatMap((finding): [string, string][] => {
      if (!finding.blocking) return [];
      const outcome = findingTargetOf(finding, reviewed);
      return 'part' in outcome ? [[finding.id, outcome.part]] : [];
    }),
  );
}

/**
 * A target for a canned blocking finding (the Null reviewers' `dispute` scenario): the first part
 * `anchor` names on the reviewed delivery, else that delivery's first part. `{}` when the run's
 * findings are bound to no delivery — the rule asks no target then.
 */
export function cannedTargetOf(
  protocol: Pick<ReviewProtocolGateContext, 'reviewed'> | undefined,
  anchor: string | null,
): { target?: string } {
  const reviewed = protocol?.reviewed;
  if (!targetsBind(reviewed)) return {};
  const named = anchor === null ? [] : partsNamedBy(anchor, reviewed);
  const target =
    named.at(0) ?? deliveredPartsOf(reviewed.adapter, reviewed.payload).parts.at(0)?.part;
  return target === undefined ? {} : { target };
}

// ── What a reviewer may target (model-step-tools 9.3) ────────────────────────

export type FindingPartsAnswer =
  // Findings on this run name no target: the rule asks none.
  | { bound: false; why: string }
  | {
      bound: true;
      // The reviewed delivery: whose parts these are.
      reviewed: { recordId: string; activityType: string };
      // Every part a blocking finding's `target` may name, in the delivery's order.
      parts: string[];
      // What `text` — a target or an anchor — resolves to, when one was asked.
      resolved?: FindingTargetOutcome;
    };

/**
 * The valid targets of a blocking finding on this run — the reviewed delivery's parts, as the gate
 * resolves a finding's target (`findingTargetOf`) — and, for `text`, what it would resolve to: the
 * `parts` tool, so a reviewer names a target the gate accepts instead of learning it by refusal.
 */
export function findingPartsOf(
  reviewed: ReviewedDelivery | undefined,
  text?: string,
): FindingPartsAnswer {
  if (reviewed === undefined)
    return {
      bound: false,
      why:
        'Findings on this run are bound to no delivery part (no reviewed delivery whose parts ' +
        'can be named): a blocking finding needs no `target`.',
    };
  const parts = deliveredPartsOf(reviewed.adapter, reviewed.payload).parts.map((p) => p.part);
  const asked = text?.trim() ?? '';
  return {
    bound: true,
    reviewed: { recordId: reviewed.recordId, activityType: reviewed.activityType },
    parts,
    ...(asked !== '' && { resolved: findingTargetOf({ target: asked, anchor: null }, reviewed) }),
  };
}
