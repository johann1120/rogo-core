// The saved requirement-proof result and its existing approval force, shared by phase/final review.
// The producer executes the check; consumers read it and never infer execution from file presence.
import type {
  CompletionAssessment,
  CompletionAssessmentInput,
  CompletionBinding,
  CompletionCondition,
  CompletionEvidence,
} from '@rogo/api-schemas';

import { payloadDigest } from '../../../shared/core/domain/content-digest.js';
import type { CheckItem, CheckResult } from '../doer-reviewer/check.js';
import { assessCompletion } from '../doer-reviewer/completion-assessment.js';
import { savedCheckIn } from '../doer-reviewer/recorded-checks.js';
import {
  type MissingRequirementCase,
  type MissingRequirementSpec,
  missingCasesIn,
  missingSpecsIn,
  REQUIREMENT_SPECS_CHECK_ID,
  type RequirementSpecsFinding,
  requirementSpecsFindingSchema,
} from '../structured-contract/checks/requirement-specs.js';
import { verificationSourceLevelOf } from './requirement-specs-facts.js';

export type SavedRequirementSpecs = CheckResult<RequirementSpecsFinding> & {
  readonly notChecked?: string;
  readonly sourceNames?: string;
  readonly waiverApplicable?: boolean;
};

export type SavedRequirementProofRead =
  | { readonly outcome: 'legacy'; readonly reason: string }
  | { readonly outcome: 'saved'; readonly result: SavedRequirementSpecs | null };

/** Missing old results remain explicit; only a named compatibility caller may revalidate them. */
export function readSavedRequirementProof(
  output: unknown,
  levelId: string,
  applicableWaivers?: ReadonlySet<string>,
): SavedRequirementProofRead {
  const saved = savedCheckIn(output, REQUIREMENT_SPECS_CHECK_ID);
  if (saved.outcome === 'not_checked') return { outcome: 'legacy', reason: saved.reason };
  const findings = saved.check.findings.map((finding) =>
    requirementSpecsFindingSchema.safeParse(finding),
  );
  if (findings.some((finding) => !finding.success)) {
    return {
      outcome: 'saved',
      result: {
        checkId: saved.check.checkId,
        findings: [],
        items: [],
        notChecked: 'findings_unread',
      },
    };
  }
  const result: SavedRequirementSpecs = {
    checkId: saved.check.checkId,
    ...(saved.check.applicability === undefined
      ? {}
      : { applicability: saved.check.applicability }),
    ...(saved.check.waiver !== undefined && { waiver: saved.check.waiver }),
    ...(saved.check.waiverBinding !== undefined && { waiverBinding: saved.check.waiverBinding }),
    ...(saved.check.originalItems !== undefined && {
      originalItems: saved.check.originalItems.map(
        (item): CheckItem => ({
          kind: item.kind,
          id: item.id,
          outcome: item.outcome,
          ...(item.codes === undefined ? {} : { codes: item.codes }),
        }),
      ),
    }),
    ...(applicableWaivers === undefined
      ? {}
      : {
          waiverApplicable:
            saved.check.waiver !== undefined && applicableWaivers.has(saved.check.waiver.id),
        }),
    findings: findings.flatMap((finding) => (finding.success ? [finding.data] : [])),
    items: saved.check.items.map(
      (item): CheckItem => ({
        kind: item.kind,
        id: item.id,
        outcome: item.outcome,
        ...(item.codes !== undefined && { codes: item.codes }),
      }),
    ),
  };
  return {
    outcome: 'saved',
    result:
      result.items.length === 0 &&
      result.findings.length === 0 &&
      result.applicability === undefined
        ? null
        : withRequirementSourceNames(result, levelId),
  };
}

export function withRequirementSourceNames(
  result: SavedRequirementSpecs | null | undefined,
  levelId: string,
): SavedRequirementSpecs | null {
  const source = result?.findings[0]?.source;
  if (result == null) return null;
  if (source === undefined) return result;
  const names = verificationSourceLevelOf(levelId, source)?.verifying.verificationNames;
  return names === undefined ? result : { ...result, sourceNames: names };
}

export type RequirementProofBlock =
  | { readonly kind: 'unavailable'; readonly reason: string }
  | {
      readonly kind: 'missing';
      readonly source: string;
      readonly names?: string;
      readonly missing: MissingRequirementSpec[];
      // The named tests no spec of their requirement declares; [] in a result from before them.
      readonly missingCases: MissingRequirementCase[];
    };

/** C11's calibrated admission: named missing specs or cases and unreadable findings block; other items advise. */
export function requirementProofBlock(
  saved: SavedRequirementSpecs | null | undefined,
): RequirementProofBlock | null {
  if (saved?.waiver !== undefined && saved.waiverApplicable !== false) return null;
  if (saved?.notChecked !== undefined) return { kind: 'unavailable', reason: saved.notChecked };
  const findings = (saved?.findings ?? []).filter((finding) => finding.missing.length > 0);
  const first = findings[0];
  return first === undefined
    ? null
    : {
        kind: 'missing',
        source: first.source,
        ...(saved?.sourceNames !== undefined && { names: saved.sourceNames }),
        missing: missingSpecsIn(findings),
        missingCases: missingCasesIn(findings),
      };
}

interface RequirementFact {
  readonly id: string;
  readonly state: CompletionEvidence['state'];
  readonly mandatory: boolean;
  readonly reason: string;
  readonly paths?: readonly string[];
}

export interface RequirementCompletionInput {
  readonly result: SavedRequirementSpecs | null;
  readonly binding: CompletionBinding;
  readonly transition: CompletionAssessmentInput['transition'];
  readonly targetAttempt: string | null;
  readonly level: string;
  readonly recordId: string | null;
  readonly requireBinding?: boolean;
  readonly permittedWork?: readonly string[];
}

/** Existence/coverage evidence remains distinct from the managed runner's execution receipt. */
export function requirementCompletion(input: RequirementCompletionInput): CompletionAssessment {
  const applicable =
    input.result?.waiver !== undefined &&
    input.result.waiverBinding !== undefined &&
    input.result.waiverApplicable === true;
  const boundWaiver = applicable
    ? { waiver: input.result.waiver, binding: input.result.waiverBinding }
    : null;
  const facts = requirementFacts(
    input.result === null ? null : { ...input.result, waiverApplicable: applicable },
  );
  const revision = payloadDigest(input.result);
  const rows = facts.map((fact) => {
    const id = `requirement.spec:${fact.id}@${input.recordId ?? 'unbound'}`;
    const permittedWork = (fact.paths ?? []).filter((file) => input.permittedWork?.includes(file));
    const condition: CompletionCondition = {
      id,
      source: { kind: 'requirement', id: fact.id, revision },
      owner: {
        level: input.level,
        recordId: input.recordId,
        capability: permittedWork.length === 0 ? 'person_correction' : 'scoped_revise',
      },
      transitions: ['approve_delivery', 'close_phase', 'approve_aggregate'],
      proof: 'inspection',
      enforcement: fact.mandatory ? 'mandatory' : 'advisory',
      admission: fact.mandatory ? 'existing' : 'advisory',
      unknown: fact.mandatory ? 'block' : 'review',
      permittedWork,
      ...(input.requireBinding === true && { requiresInputIdentity: true }),
    };
    const checkWaiver = boundWaiver === null ? null : { ...boundWaiver, originalState: fact.state };
    const evidence: CompletionEvidence = {
      conditionId: id,
      sourceRecordId: input.recordId,
      receiptId: checkWaiver?.waiver.evidenceId ?? null,
      state: checkWaiver === null ? fact.state : 'not_applicable',
      attribution: 'none',
      reason:
        checkWaiver === null
          ? fact.reason
          : `${fact.reason}; waived by ${checkWaiver.waiver.by}: ${checkWaiver.waiver.reason}`,
      ...(checkWaiver === null ? {} : { checkWaiver }),
      binding: input.binding,
    };
    return { condition, evidence };
  });
  return assessCompletion({
    transition: input.transition,
    targetAttempt: input.targetAttempt,
    binding: input.binding,
    conditions: rows.map((row) => row.condition),
    evidence: rows.map((row) => row.evidence),
    authorizations: [],
  });
}

function requirementFacts(saved: SavedRequirementSpecs | null): RequirementFact[] {
  if (saved?.applicability === 'not_yet_required' || saved?.applicability === 'not_applicable')
    return [
      {
        id: 'applicable-proof',
        state: saved.applicability,
        mandatory: false,
        reason:
          saved.applicability === 'not_yet_required'
            ? 'Named-spec proof is due at the declared final phase'
            : 'The accepted source requires no execution spec (analysis or inspection)',
      },
    ];
  if (saved?.applicability === 'unavailable' && saved.items.length === 0)
    return [
      {
        id: 'applicable-proof',
        state: 'unavailable',
        mandatory: false,
        reason: 'The saved check could not determine proof applicability',
      },
    ];
  const blocked = requirementProofBlock(saved);
  if (blocked?.kind === 'unavailable')
    return [{ id: 'saved-proof', state: 'unavailable', mandatory: true, reason: blocked.reason }];
  const missing = new Map<string, string[]>();
  for (const entry of missingSpecsIn(saved?.findings ?? [])) {
    const paths = missing.get(entry.requirementId) ?? [];
    paths.push(entry.path);
    missing.set(entry.requirementId, paths);
  }
  const undeclared = new Map<string, { cases: string[]; specs: string[] }>();
  for (const entry of missingCasesIn(saved?.findings ?? [])) {
    const row = undeclared.get(entry.requirementId) ?? { cases: [], specs: [] };
    row.cases.push(entry.case);
    for (const spec of entry.specs) if (!row.specs.includes(spec)) row.specs.push(spec);
    undeclared.set(entry.requirementId, row);
  }
  const items = new Map(
    (saved?.originalItems ?? saved?.items ?? []).map((item) => [item.id, item]),
  );
  const ids = new Set([...items.keys(), ...missing.keys(), ...undeclared.keys()]);
  if (ids.size === 0)
    return [
      {
        id: 'applicable-proof',
        state: 'not_applicable',
        mandatory: true,
        reason: 'The saved check records no applicable named-spec condition',
      },
    ];
  return [...ids].map((id): RequirementFact => {
    const item = items.get(id);
    const absent = missing.get(id);
    if (absent !== undefined)
      return {
        id,
        state: 'failed',
        mandatory: true,
        reason: `Named specs missing: ${absent.join(', ')}`,
        paths: absent,
      };
    const cases = undeclared.get(id);
    if (cases !== undefined)
      return {
        id,
        state: 'failed',
        mandatory: true,
        reason: `Named tests missing: ${cases.cases.map((title) => JSON.stringify(title)).join(', ')} — no test of that title in ${cases.specs.join(', ')}`,
        paths: cases.specs,
      };
    return {
      id,
      state: itemState(item?.outcome),
      mandatory: false,
      reason: itemReason(item),
    };
  });
}

function itemReason(item: CheckItem | undefined): string {
  const outcome = item?.outcome ?? 'not_checked';
  const codes = item?.codes ?? [];
  return codes.length === 0 ? outcome : `${outcome}: ${codes.join(', ')}`;
}

function itemState(outcome: CheckItem['outcome'] | undefined): CompletionEvidence['state'] {
  if (outcome === 'clear') return 'proved';
  if (outcome === 'flagged') return 'failed';
  return outcome === 'waived' ? 'waived' : 'unavailable';
}

// ── The requirement trace (model-step-tools 9.4) ─────────────────────────────

export interface RequirementTraceSource {
  readonly recordId: string;
  // The phase whose delivery saved it; null for the change-request-scope fix.
  readonly phaseId: string | null;
  // `unread`: the delivery saved no result Rogo can read (a record from before the saved check).
  readonly outcome: 'saved' | 'none' | 'unread';
  readonly reason?: string;
  // Each requirement the check looked at, its outcome and codes, as the delivery saved them.
  readonly items: readonly CheckItem[];
  // Each requirement's named specs the tree did not have.
  readonly missing: readonly MissingRequirementSpec[];
  // Each requirement's named tests no spec of it declares.
  readonly missingCases: readonly MissingRequirementCase[];
  readonly waiver?: string;
}

export interface RequirementTrace {
  // Each phase's saved result, in the order the run was handed them, then the fix's.
  readonly sources: readonly RequirementTraceSource[];
  // The one the aggregate's requirement check reads: the fix, else the last phase; null for none.
  readonly deciding: string | null;
  // What that one blocks an approval with (C11's admission); null when nothing.
  readonly block: RequirementProofBlock | null;
}

/**
 * Every requirement's proof as the developer's deliveries saved it (`readSavedRequirementProof`),
 * per phase and the fix — what the final review traces each requirement to, read and never run
 * again. The deciding source is the change-request-scope fix, else the last phase.
 */
export function requirementTraceOf(
  aggregate: {
    readonly phases: readonly {
      readonly recordId: string;
      readonly phaseId: string;
      readonly output: unknown;
    }[];
    readonly fix: { readonly recordId: string; readonly output: unknown } | null;
  },
  levelId: string,
): RequirementTrace {
  const sourceOf = (
    delivery: { recordId: string; output: unknown },
    phaseId: string | null,
  ): { trace: RequirementTraceSource; saved: SavedRequirementSpecs | null } => {
    const read = readSavedRequirementProof(delivery.output, levelId);
    if (read.outcome === 'legacy')
      return {
        trace: {
          recordId: delivery.recordId,
          phaseId,
          outcome: 'unread',
          reason: read.reason,
          items: [],
          missing: [],
          missingCases: [],
        },
        saved: null,
      };
    const result = read.result;
    return {
      trace: {
        recordId: delivery.recordId,
        phaseId,
        outcome: result === null ? 'none' : 'saved',
        ...(result?.notChecked !== undefined && { reason: result.notChecked }),
        items: result?.items ?? [],
        missing: missingSpecsIn(result?.findings ?? []),
        missingCases: missingCasesIn(result?.findings ?? []),
        ...(result?.waiver !== undefined && { waiver: result.waiver.id }),
      },
      saved: result,
    };
  };
  const phases = aggregate.phases.map((phase) => sourceOf(phase, phase.phaseId));
  const fix = aggregate.fix === null ? null : sourceOf(aggregate.fix, null);
  const deciding = fix ?? phases.at(-1) ?? null;
  return {
    sources: [...phases, ...(fix === null ? [] : [fix])].map((source) => source.trace),
    deciding: deciding?.trace.recordId ?? null,
    block: deciding === null ? null : requirementProofBlock(deciding.saved),
  };
}
