// The `Check` port (design-levels-adoption 1.2): one deterministic function over a delivery and
// what it is judged against, answering per obligation or per part. ONE function per check — the
// doer's submit gate runs it, and the reviewer is shown its result rather than deriving it again
// (`recorded-checks.ts`). Every check is registered once, in the check registry
// (`core/levels/checks.ts`), by its id; a level names the ones its delivery is held to
// (`LevelDefinition.checks`).
//
// A check's findings are data — the typed findings of the gate it moved out of, rendered at that
// gate's edge as before, so the doer is told exactly what it was told. A `blocking` check's
// findings refuse the submit; an `advisory` check's never do (principle 9: a new check starts
// advisory, logged and shown, and is promoted only once the record shows it reliable) — they are
// recorded on the delivery for its reviewer instead.
//
// Pure: no I/O, no clock.

import type {
  CompletionCondition,
  CompletionSource,
  CompletionTransition,
  CrCheckWaiver,
  CrSubmissionBinding,
} from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

/** What one check says of one obligation or one part of a delivery. */
export type CheckOutcome =
  // It holds.
  | 'clear'
  // It does not: a finding names it.
  | 'flagged'
  | 'waived'
  // The check could not tell — what it would need was not read. Never a refusal.
  | 'not_checked';

export interface CheckItem {
  // An obligation (`<documentId>#<n>`) or a part of the delivery (a path, an id, a component).
  readonly kind: 'obligation' | 'part';
  readonly id: string;
  readonly outcome: CheckOutcome;
  // The codes of the findings naming it, where it is flagged; why it could not be told, where it is
  // not checked and the check says why.
  readonly codes?: readonly string[];
}

export interface CheckCompletionPolicy {
  readonly adapter?: 'recorded' | 'requirement_proof';
  readonly source?: CompletionSource;
  readonly transitions?: readonly CompletionTransition[];
  readonly proof?: CompletionCondition['proof'];
  readonly unknown?: CompletionCondition['unknown'];
}

export interface CheckResult<TFinding> {
  readonly applicability?: 'applicable' | 'not_yet_required' | 'not_applicable' | 'unavailable';
  readonly waiver?: CrCheckWaiver;
  readonly waiverBinding?: CrSubmissionBinding;
  readonly originalItems?: readonly CheckItem[];
  readonly checkId: string;
  // What it found wrong, in its own order.
  readonly findings: readonly TFinding[];
  // Per obligation or per part: what it says of each it looked at.
  readonly items: readonly CheckItem[];
}

export type CheckMode = 'blocking' | 'advisory';

export interface Check<TDelivery, TContext, TFinding> {
  // Its registry id, `<scope>.<name>` (`design.locator-resolve`).
  readonly id: string;
  // One line: what it holds a delivery to — what a reviewer is told it checked.
  readonly describe: string;
  readonly mode: CheckMode;
  readonly completion?: CheckCompletionPolicy;
  run(delivery: TDelivery, context: TContext): CheckResult<TFinding>;
}

// A check of any shape, as a registry holds it — each is read back through its own typed entry.
export type AnyCheck = Check<never, never, unknown>;

/** One admission declaration serves submission and every later saved-outcome assessment. */
export function checkAdmissionOf(
  mode: CheckMode,
): Pick<CompletionCondition, 'enforcement' | 'admission' | 'unknown'> {
  return {
    enforcement: mode === 'blocking' ? 'mandatory' : 'advisory',
    admission: mode === 'blocking' ? 'existing' : 'advisory',
    unknown: 'review',
  };
}

/** A check result's findings as a gate counts them: none from an advisory check. */
export function blockingFindings<TFinding>(
  check: Pick<Check<unknown, unknown, TFinding>, 'mode'>,
  result: CheckResult<TFinding>,
): readonly TFinding[] {
  return checkAdmissionOf(check.mode).enforcement === 'mandatory' && result.waiver === undefined
    ? result.findings
    : [];
}

// The coordinator places only grants matching this exact candidate and prepared facts on the
// context. Checks stay pure: the original findings remain, and the result says waived.
export function withCheckWaiver<TFinding>(
  result: CheckResult<TFinding>,
  ctx: unknown,
): CheckResult<TFinding> {
  if (!isRecord(ctx) || !Array.isArray(ctx['submissionWaivers'])) return result;
  const waiver = (ctx['submissionWaivers'] as CrCheckWaiver[]).find(
    (entry) => entry.checkId === result.checkId,
  );
  return waiver === undefined
    ? result
    : {
        ...result,
        waiver,
        ...(isRecord(ctx['submissionWaiverBinding']) && {
          waiverBinding: ctx['submissionWaiverBinding'] as CrSubmissionBinding,
        }),
        originalItems: result.originalItems ?? result.items,
        items:
          result.items.length === 0
            ? [{ kind: 'part', id: result.checkId, outcome: 'waived' }]
            : result.items.map((item) => ({ ...item, outcome: 'waived' })),
      };
}

/** One item per id, flagged where `flagged` names it with the codes it is named under. */
export function itemsOf(
  kind: CheckItem['kind'],
  ids: Iterable<string>,
  flagged: ReadonlyMap<string, readonly string[]>,
  notChecked: ReadonlySet<string> = new Set(),
): CheckItem[] {
  return [...new Set(ids)].map((id) => {
    const codes = flagged.get(id);
    if (codes !== undefined) return { kind, id, outcome: 'flagged', codes };
    return { kind, id, outcome: notChecked.has(id) ? 'not_checked' : 'clear' };
  });
}

/** `flagged` with `ids` added under `code`. */
export function flag(
  flagged: Map<string, string[]>,
  ids: Iterable<string>,
  code: string,
): Map<string, string[]> {
  for (const id of ids) {
    const codes = flagged.get(id) ?? [];
    if (!codes.includes(code)) codes.push(code);
    flagged.set(id, codes);
  }
  return flagged;
}
