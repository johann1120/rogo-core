// A submit gate's findings, typed (design-review-convergence 1.1, 1.2).
//
// A gate's denial is prose: the corrective message the model repairs from. The
// prose cannot be counted or alerted on — "which rule refuses most, on which
// model" has no answer from a paragraph — so a contract's gate also reports its
// findings as `{ code, reason }`: `code` is the rule's stable name (the
// `rule` discriminant of a gate's typed finding, where it has one), `reason` the
// prose that finding renders to. The submit gate records the codes on the
// rejection (`SubmitRejection.codes`) and the `submit.rejected` audit event,
// beside the prose it shows the model.
//
// The rule lists below are what a gate iterates. `allFindings` asks every rule
// and keeps every finding, so one denial carries all of them: a gate that stops
// at the first failing rule costs one model round-trip per rule. `firstFinding`
// is the first-fail order the older gates still keep; they move to
// `allFindings` as they are rewritten (design-review-convergence 7.6).
//
// Pure: no I/O, no clock.

export interface GateItemRef {
  // An item in a payload's top-level list. A keyed row names its own key; a primitive list
  // (deferredSpecs, for example) needs only its value as id. No prose is parsed for identity.
  readonly field: string;
  readonly key?: string;
  readonly id: string;
}

export interface GateFinding {
  // The rule's stable name, e.g. `unknown_section`. A label to count, never prose.
  readonly code: string;
  // The corrective text this one finding renders to.
  readonly reason: string;
  // The obligations this finding names (`<documentId>#<n>`), where its rule is about some
  // (in-session-doer-validation 1.6): which answer or attestation the gate caught, recorded on
  // the rejection (`SubmitRejection.obligationIds`) and `submit.rejected` beside the codes.
  // Absent: the finding names none.
  readonly obligationIds?: readonly string[];
  readonly items?: readonly GateItemRef[];
}

// One rule of a gate: the finding it raises, or null when it holds.
export type GateRuleOf<TArgs extends readonly unknown[], TFinding> = (
  ...args: TArgs
) => TFinding | null;

/** Every rule asked, every finding kept, in rule order. */
export function allFindings<TArgs extends readonly unknown[], TFinding>(
  rules: readonly GateRuleOf<TArgs, TFinding>[],
  ...args: TArgs
): TFinding[] {
  return rules
    .map((rule) => rule(...args))
    .filter((finding): finding is TFinding => finding !== null);
}

/** The first failing rule's finding, or none — the first-fail gates' order. */
export function firstFinding<TArgs extends readonly unknown[], TFinding>(
  rules: readonly GateRuleOf<TArgs, TFinding>[],
  ...args: TArgs
): TFinding[] {
  for (const rule of rules) {
    const finding = rule(...args);
    if (finding !== null) return [finding];
  }
  return [];
}

/**
 * A gate's typed findings (`rule` discriminant) as codes and their rendered prose — and, given
 * `obligationIdsOf`, the obligations each names.
 */
export function gateFindingsOf<TFinding extends { rule: string }>(
  findings: readonly TFinding[],
  render: (finding: TFinding) => string,
  obligationIdsOf?: (finding: TFinding) => readonly string[],
  itemsOf?: (finding: TFinding) => readonly GateItemRef[],
): GateFinding[] {
  return findings.map((finding) => {
    const ids = uniqueObligationIds(obligationIdsOf?.(finding) ?? []);
    const items = itemsOf?.(finding) ?? [];
    return {
      code: finding.rule,
      reason: render(finding),
      ...(ids.length > 0 && { obligationIds: ids }),
      ...(items.length > 0 && { items }),
    };
  });
}

/**
 * The one denial for a set of findings, or null when there is none. A single
 * finding is returned bare, so the voice of one complaint is unchanged; several
 * are numbered under one instruction to fix them all.
 */
export function gateReasonOf(findings: readonly GateFinding[]): string | null {
  const [only] = findings;
  if (only === undefined) return null;
  if (findings.length === 1) return only.reason;
  return [
    `This submission fails ${String(findings.length)} checks. Fix ALL of them, then re-submit once:`,
    ...findings.map((finding, index) => `${String(index + 1)}. ${finding.reason}`),
  ].join('\n');
}

// The code a refusal is recorded under when its contract declares no
// `gateFindings`: still a code, so every rejection carries one.
export const GATE_REFUSED_CODE = 'gate_refused';

// The codes of one rejection: each rule once, in the order first seen. A rule
// that raised three problems is one rule violated — the count is the rule's.
export function uniqueCodes(codes: readonly string[]): string[] {
  return [...new Set(codes)];
}

// The obligations one rejection names, across its findings: each once, in the order first seen.
export function obligationIdsOf(findings: readonly GateFinding[]): string[] {
  return uniqueObligationIds(findings.flatMap((finding) => finding.obligationIds ?? []));
}

function uniqueObligationIds(ids: readonly string[]): string[] {
  return [...new Set(ids.filter((id) => id !== ''))];
}
