import type {
  CompletionAssessmentInput,
  CompletionAuthorization,
  CompletionBinding,
  CompletionCondition,
  CompletionEvidence,
} from '@rogo/api-schemas';
import { completionAssessmentSchema, completionHandoffSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { assessCompletion } from '../../../src/change-requests/core/doer-reviewer/completion-assessment.js';
import {
  COMPLETION_POLICY_REVISION,
  COMPLETION_SOURCES,
} from '../../../src/change-requests/core/doer-reviewer/completion-sources.js';
import { LEVELS } from '../../../src/change-requests/core/levels/levels.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';

const binding: CompletionBinding = {
  generation: 1,
  deliveries: [{ level: 'fixture', recordId: 'accepted' }],
  deliveryDigests: [{ recordId: 'accepted', digest: 'payload-1' }],
  planRevision: 'plan-1',
  conditionSetRevision: COMPLETION_POLICY_REVISION,
  tree: 'tree-1',
  treeExclusion: 'v1',
  verificationProfile: 'quick',
  verificationFingerprint: 'fingerprint-1',
  settings: 'settings-1',
  commands: ['pnpm check'],
  environment: 'env-1',
};
const condition: CompletionCondition = {
  id: 'plan:P1.S1',
  source: { kind: 'plan', id: 'P1.S1', revision: 'plan-1' },
  owner: { level: 'fixture', recordId: 'accepted', capability: 'scoped_revise' },
  transitions: ['finish_attempt', 'approve_delivery', 'close_phase'],
  proof: 'final_status',
  enforcement: 'mandatory',
  admission: 'existing',
  unknown: 'block',
  permittedWork: ['README.md'],
};
const evidence: CompletionEvidence = {
  conditionId: condition.id,
  sourceRecordId: 'accepted',
  receiptId: null,
  state: 'failed',
  attribution: 'candidate',
  reason: 'S1 blocked',
  binding,
};
const input: CompletionAssessmentInput = {
  transition: 'approve_delivery',
  targetAttempt: 'review-1',
  binding,
  conditions: [condition],
  evidence: [evidence],
  authorizations: [],
};

describe('completion assessment', () => {
  it('freezes the source inventory and condition-set revision into new run definitions', () => {
    const steps = [...buildDefaultDefinition('cr').steps, ...buildDefaultDefinition('phase').steps];
    for (const level of LEVELS) {
      expect(level.completion?.revision).toBe(COMPLETION_POLICY_REVISION);
      const gate = steps.find(
        (step) => step.kind === 'gate_cycle' && step.config.levelId === level.id,
      );
      expect(gate?.kind === 'gate_cycle' ? gate.config.completionPolicy : undefined).toEqual(
        level.completion,
      );
      for (const source of level.completion?.sources ?? []) {
        expect(COMPLETION_SOURCES.some((entry) => entry.source === source)).toBe(true);
      }
    }
  });

  it.each([
    ...LEVELS.map((level) => level.id),
    'a-new-fixture',
  ])('%s uses the same transition contract', (level) => {
    const assessed = assessCompletion({
      ...input,
      conditions: [{ ...condition, owner: { ...condition.owner, level } }],
    });
    expect(assessed.eligible).toBe(false);
    expect(assessed.unresolved[0]).toMatchObject({
      reasonId: 'plan.condition_failed',
      conditionId: condition.id,
      owner: { level },
      permittedWork: ['README.md'],
      evidence,
    });
    expect(completionAssessmentSchema.safeParse(assessed).success).toBe(true);
    expect(
      assessCompletion({ ...input, evidence: [{ ...evidence, state: 'proved' }] }).eligible,
    ).toBe(true);
  });

  it.each(
    COMPLETION_SOURCES,
  )('declares $source proof and transition independently of admission', (source) => {
    for (const transition of source.transitions) {
      const prepared: CompletionCondition = {
        ...condition,
        source: { kind: source.source, id: 'source-1', revision: 'revision-1' },
        transitions: [...source.transitions],
        proof: source.proof[0] ?? 'inspection',
      };
      expect(assessCompletion({ ...input, transition, conditions: [prepared] }).eligible).toBe(
        false,
      );
      expect(
        assessCompletion({
          ...input,
          transition,
          conditions: [{ ...prepared, admission: 'advisory' }],
        }).eligible,
      ).toBe(true);
    }
    expect(source.adapter).not.toBe('');
  });

  it.each([
    'proved',
    'not_applicable',
    'not_yet_required',
  ] as const)('%s evidence holds only applicable conditions', (state) => {
    expect(assessCompletion({ ...input, evidence: [{ ...evidence, state }] }).eligible).toBe(true);
    expect(assessCompletion({ ...input, transition: 'record_submission' }).eligible).toBe(true);
  });

  it.each([
    'unavailable',
    'waived',
  ] as const)('%s alone never proves a mandatory condition', (state) => {
    const assessed = assessCompletion({ ...input, evidence: [{ ...evidence, state }] });
    expect(assessed.eligible).toBe(false);
    expect(assessed.unresolved[0]?.reasonId).toBe('plan.evidence_unavailable');
  });

  it('keeps unknown review judgement and new advisory admission separate from mandatory evidence', () => {
    expect(
      assessCompletion({
        ...input,
        evidence: [],
        conditions: [{ ...condition, unknown: 'review' }],
      }),
    ).toMatchObject({
      eligible: true,
      unresolved: [],
      advisory: [{ reasonId: 'plan.evidence_unavailable' }],
    });
    expect(
      assessCompletion({ ...input, conditions: [{ ...condition, admission: 'advisory' }] }),
    ).toMatchObject({ eligible: true, unresolved: [], advisory: [{ evidence }] });
  });

  it('rejects missing, conflicting and stale evidence without silently choosing a receipt', () => {
    for (const entries of [
      [],
      [evidence, { ...evidence, state: 'proved' as const }],
      [{ ...evidence, state: 'proved' as const, binding: { ...binding, tree: 'different' } }],
    ]) {
      expect(assessCompletion({ ...input, evidence: entries })).toMatchObject({
        eligible: false,
        unresolved: [{ evidence: null, reasonId: 'plan.evidence_unavailable' }],
      });
    }
  });

  const grant: CompletionAuthorization = {
    id: 'person-grant',
    actor: 'person-1',
    reason: 'Accept this blocked step',
    kind: 'gate_override',
    transition: 'approve_delivery',
    targetAttempt: 'review-1',
    conditionIds: [condition.id],
    binding,
  };

  it('authorizes the exact transition and preserves failed input facts idempotently', () => {
    const approved = assessCompletion({ ...input, authorizations: [grant] });
    expect(approved).toMatchObject({ eligible: true, authorizations: [grant] });
    expect(evidence.state).toBe('failed');
    expect(assessCompletion({ ...input, authorizations: [grant] })).toEqual(approved);
    expect(
      assessCompletion({ ...input, transition: 'close_phase', authorizations: [grant] }).eligible,
    ).toBe(false);
  });

  it('cannot authorize a legacy transition whose generation or target is unknown', () => {
    expect(
      assessCompletion({ ...input, targetAttempt: null, authorizations: [grant] }).eligible,
    ).toBe(false);
    expect(
      assessCompletion({
        ...input,
        binding: { ...binding, generation: null },
        authorizations: [{ ...grant, binding: { ...binding, generation: null } }],
      }).eligible,
    ).toBe(false);
  });

  it('distinguishes closer acceptance, gate override and check waiver', () => {
    expect(
      assessCompletion({
        ...input,
        transition: 'close_phase',
        authorizations: [{ ...grant, kind: 'closer_acceptance', transition: 'close_phase' }],
      }).eligible,
    ).toBe(true);
    expect(
      assessCompletion({ ...input, authorizations: [{ ...grant, kind: 'check_waiver' }] }).eligible,
    ).toBe(false);
    expect(
      assessCompletion({
        ...input,
        conditions: [{ ...condition, source: { ...condition.source, kind: 'obligation' } }],
        authorizations: [{ ...grant, kind: 'check_waiver' }],
      }).eligible,
    ).toBe(true);
  });

  it.each(
    Object.keys(binding) as (keyof CompletionBinding)[],
  )('changing %s cannot inherit evidence or authorization', (key) => {
    let replacement: unknown = 'changed';
    if (key === 'generation') replacement = 2;
    if (key === 'commands') replacement = ['other'];
    if (key === 'deliveries') replacement = [{ level: 'fixture', recordId: 'other' }];
    if (key === 'deliveryDigests') replacement = [{ recordId: 'accepted', digest: 'other' }];
    const changed = { ...binding, [key]: replacement };
    expect(assessCompletion({ ...input, binding: changed, authorizations: [grant] }).eligible).toBe(
      false,
    );
    expect(assessCompletion({ ...input, binding: changed }).inputDigest).not.toBe(
      assessCompletion(input).inputDigest,
    );
  });

  it('refuses ambiguous declarations', () => {
    expect(() => assessCompletion({ ...input, conditions: [condition, condition] })).toThrow(
      'unique ids',
    );
  });

  it('cannot record an incomplete handoff without an unresolved mandatory condition', () => {
    expect(
      completionHandoffSchema.safeParse({
        kind: 'handoff_incomplete',
        assessment: assessCompletion(input),
      }).success,
    ).toBe(true);
    expect(
      completionHandoffSchema.safeParse({
        kind: 'handoff_incomplete',
        assessment: assessCompletion({ ...input, evidence: [{ ...evidence, state: 'proved' }] }),
      }).success,
    ).toBe(false);
  });
});
