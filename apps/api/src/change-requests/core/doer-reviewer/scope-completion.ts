// Prepared scope facts. Plan trace and the code-map owner's mandatory rules retain their force.
import type {
  CompletionAssessment,
  CompletionAssessmentInput,
  CompletionBinding,
  CompletionCondition,
  CompletionEvidence,
  CompletionRoute,
  CrFunctionalAreaEntry,
  FunctionalAreaCheckFinding,
} from '@rogo/api-schemas';

import type { AreaCheckOutcome } from '../scope/functional-area-check.js';
import { functionalAreaRecovery, functionalAreaRemedy } from '../scope/functional-area-remedy.js';
import { assessCompletion } from './completion-assessment.js';

export interface ScopeCompletionInput {
  readonly transition: CompletionAssessmentInput['transition'];
  readonly targetAttempt: string | null;
  readonly binding: CompletionBinding;
  readonly level: string;
  readonly recordId: string;
  readonly ownerRecordId?: string | null;
  readonly planRevision: string | null;
  readonly phasePaths: readonly string[] | null;
  readonly plannedPaths: readonly string[] | null;
  readonly functionalAreas: AreaCheckOutcome;
  readonly areaRevision: string;
  readonly areaEntries: readonly CrFunctionalAreaEntry[];
  readonly aggregate: boolean;
  readonly completesChange: boolean;
}

interface ScopeFact {
  id: string;
  revision: string;
  mandatory: boolean;
  transitions: CompletionCondition['transitions'];
  state: CompletionEvidence['state'];
  reason: string;
  capability: CompletionRoute;
  permittedWork: string[];
}

export function scopeCompletion(input: ScopeCompletionInput): CompletionAssessment {
  const facts = [planFact(input), ...areaFacts(input, 'phase'), ...areaFacts(input, 'beforePr')];
  return assessCompletion({
    transition: input.transition,
    targetAttempt: input.targetAttempt,
    binding: input.binding,
    conditions: facts.map((fact) => ({
      id: fact.id,
      source: { kind: 'scope', id: fact.id, revision: fact.revision },
      owner: {
        level: input.level,
        recordId: input.ownerRecordId === undefined ? input.recordId : input.ownerRecordId,
        capability: fact.capability,
      },
      transitions: fact.transitions,
      proof: 'inspection',
      enforcement: fact.mandatory ? 'mandatory' : 'advisory',
      admission: fact.mandatory ? 'existing' : 'advisory',
      unknown: fact.mandatory ? 'block' : 'review',
      permittedWork: fact.permittedWork,
      requiresInputIdentity: true,
    })),
    evidence: facts.map((fact) => ({
      conditionId: fact.id,
      sourceRecordId: input.recordId,
      receiptId: null,
      state: fact.state,
      attribution: 'none',
      reason: fact.reason,
      binding: input.binding,
    })),
    authorizations: [],
  });
}

function planFact(input: ScopeCompletionInput): ScopeFact {
  const outside = input.phasePaths?.filter((file) => !input.plannedPaths?.includes(file));
  const known = input.phasePaths !== null && input.plannedPaths !== null;
  let state: ScopeFact['state'] = 'unavailable';
  if (known) state = outside?.length === 0 ? 'proved' : 'failed';
  return {
    id: `scope.plan_paths@${input.recordId}`,
    revision: input.planRevision ?? 'unavailable',
    mandatory: false,
    transitions: ['finish_attempt', 'approve_delivery', 'close_phase', 'approve_aggregate'],
    state,
    reason: known
      ? `Actual phase paths outside its referenced plan: ${namedPaths(outside)}`
      : 'The referenced plan or phase-local delivered paths could not be read',
    capability: input.aggregate ? 'final_fix_design_change' : 'person_correction',
    permittedWork: [...(input.plannedPaths ?? [])],
  };
}

function areaFacts(input: ScopeCompletionInput, stage: 'phase' | 'beforePr'): ScopeFact[] {
  const transitions: CompletionCondition['transitions'] =
    stage === 'phase'
      ? ['finish_attempt', 'approve_delivery', 'close_phase']
      : beforePrTransitions(input);
  const base: ScopeFact = {
    id: `scope.functional_area:${stage}@${input.recordId}`,
    revision: input.areaRevision,
    mandatory: true,
    transitions,
    state: 'unavailable',
    reason: 'The delivered code-map facts could not be read',
    capability: 'person_correction',
    permittedWork: [],
  };
  const outcome = input.functionalAreas;
  if (outcome.kind === 'skipped')
    return [
      { ...base, state: 'not_applicable', reason: 'This change has no gated functional area list' },
    ];
  if (outcome.kind === 'failed') return [{ ...base, reason: outcome.reason }];
  if (input.binding.tree === null)
    return [{ ...base, reason: 'The delivered tree identity could not be captured' }];
  // eslint-disable-next-line security/detect-object-injection -- stage is the closed phase/beforePr tuple
  const findings = outcome.check[stage];
  if (findings.length === 0)
    return [
      {
        ...base,
        state: 'proved',
        reason: 'The code-map owner found no applicable scope violation',
      },
    ];
  return findings.map((finding) => areaFindingFact(input, base, finding));
}

function beforePrTransitions(input: ScopeCompletionInput): CompletionCondition['transitions'] {
  return input.completesChange
    ? ['finish_attempt', 'approve_delivery', 'close_phase', 'approve_aggregate']
    : ['approve_aggregate'];
}

function areaFindingFact(
  input: ScopeCompletionInput,
  base: ScopeFact,
  finding: FunctionalAreaCheckFinding,
): ScopeFact {
  const remedy = functionalAreaRemedy(finding);
  const capability = functionalAreaRecovery(
    finding,
    input.areaEntries,
    base.transitions.includes('approve_aggregate') && (input.aggregate || !input.completesChange),
  );
  return {
    ...base,
    id: `${base.id}:${finding.rule}`,
    state: 'failed',
    reason: remedy.reason,
    capability,
    permittedWork: capability === 'scoped_revise' ? [...(input.plannedPaths ?? [])] : [],
  };
}

function namedPaths(paths: readonly string[] | undefined): string {
  return paths === undefined || paths.length === 0 ? '(none)' : paths.join(', ');
}
