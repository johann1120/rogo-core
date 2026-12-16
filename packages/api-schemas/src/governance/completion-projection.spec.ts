import { describe, expect, it } from 'vitest';
import type { CompletionAssessment, CompletionPart } from './completion-assessment.js';
import {
  readCompletionSourceReceipt,
  renderSavedCompletion,
  savedCompletionOf,
} from './completion-projection.js';

function assessment(id = 'saved-blocked-receipt-digest', eligible = false): CompletionAssessment {
  const binding = {
    generation: 0,
    deliveries: [],
    planRevision: null,
    conditionSetRevision: 'v1',
    tree: null,
    treeExclusion: null,
    verificationProfile: null,
    verificationFingerprint: null,
    settings: null,
    commands: [],
    environment: null,
  };
  const condition = {
    id: 'P1.S1',
    source: { kind: 'plan' as const, id: 'P1.S1', revision: 'accepted-plan' },
    owner: { level: 'developer', recordId: 'doer', capability: 'scoped_revise' as const },
    transitions: ['close_phase' as const],
    proof: 'final_status' as const,
    enforcement: 'mandatory' as const,
    admission: 'existing' as const,
    unknown: 'block' as const,
    permittedWork: ['README.md'],
  };
  const evidence = {
    conditionId: condition.id,
    sourceRecordId: 'doer',
    receiptId: null,
    state: eligible ? ('proved' as const) : ('failed' as const),
    attribution: 'candidate' as const,
    reason: eligible ? 'The requested line is complete' : 'The requested line is still blocked',
    binding,
  };
  return {
    transition: 'close_phase',
    targetAttempt: 'closer',
    binding,
    inputDigest: id,
    eligible,
    conditions: [condition],
    evidence: [evidence],
    unresolved: eligible
      ? []
      : [
          {
            reasonId: 'plan.condition_failed',
            conditionId: condition.id,
            owner: condition.owner,
            permittedWork: ['README.md'],
            evidence,
          },
        ],
    advisory: [],
    authorizations: [],
  };
}
function output(completion: CompletionPart, extra: Record<string, unknown> = {}) {
  return {
    shape: 'structured',
    contractId: 'fixture@1',
    identity: { side: 'doer', recordId: 'doer' },
    payload: {},
    completion,
    ...extra,
  };
}

describe('saved completion projection', () => {
  it('keeps accepted submission, approved review and blocked closure separate', () => {
    const saved = assessment();
    const view = savedCompletionOf(
      output(
        { assessments: [saved], current: saved.inputDigest },
        {
          contractId: 'code_review@1',
          identity: { side: 'reviewer' },
          decision: 'approved',
          payload: { verdict: 'approve' },
        },
      ),
    );
    expect(view.facts).toEqual({ submission: 'accepted', review: 'approved' });
    expect(view.assessments).toEqual([saved]);
    expect(renderSavedCompletion(view)).toContain(
      'Submission accepted.\nReview approved.\nCompletion blocked for phase closure.',
    );
    expect(renderSavedCompletion(view)).toContain('The requested line is still blocked');
    expect(renderSavedCompletion(view)).toContain('Plan P1.S1 (Developer)');
    expect(renderSavedCompletion(view)).toContain('Revise within the authorized work (README.md)');
  });
  it('never calls a structured draft an accepted submission', () => {
    const view = savedCompletionOf(
      output(
        { assessments: [assessment()], current: 'saved-blocked-receipt-digest' },
        { shape: 'structured_draft' },
      ),
    );
    expect(view.facts.submission).toBe('draft');
    expect(renderSavedCompletion(view)).toContain('Draft submission.');
    expect(renderSavedCompletion(view)).not.toContain('Submission accepted');
  });
  it('ignores unpointed failure history after recovery and labels a retained old handoff as history', () => {
    const failed = assessment();
    const passed = assessment('recovered', true);
    const view = savedCompletionOf(
      output({
        assessments: [passed, failed],
        current: 'recovered',
        sourceAssessments: [{ source: 'plan', inputDigest: 'recovered' }],
      }),
    );
    expect(view.assessments).toEqual([passed]);
    expect(renderSavedCompletion(view)).not.toContain('still blocked');
    const retained = savedCompletionOf(
      output({
        assessments: [passed, failed],
        current: 'recovered',
        handoff: { kind: 'handoff_incomplete', assessment: failed },
      }),
    );
    expect(retained.assessments).toEqual([passed]);
    expect(retained.handoffHistorical).toBe(true);
    expect(renderSavedCompletion(retained)).toContain('Earlier incomplete handoff (history):');
  });
  it('selects an explicit handoff without selecting unrelated assessment history', () => {
    const failed = assessment();
    const view = savedCompletionOf(
      output({
        assessments: [assessment('unselected', true)],
        handoff: { kind: 'handoff_incomplete', assessment: failed },
      }),
    );
    expect(view.assessments).toEqual([failed]);
    expect(view.handoffHistorical).toBe(false);
  });
  it('uses one pointer selector and resolves only the supplied exact external record and digest', () => {
    const saved = assessment();
    const producer = output({
      assessments: [assessment('quick', true)],
      sourceAssessments: [{ source: 'plan', inputDigest: 'quick' }],
      externalSourceAssessments: [
        { source: 'plan', recordId: 'managed', inputDigest: saved.inputDigest },
      ],
    });
    const target = output({
      assessments: [saved],
      sourceAssessments: [{ source: 'plan', inputDigest: saved.inputDigest }],
    });
    expect(readCompletionSourceReceipt(producer, 'plan').outcome).toBe('external');
    const view = savedCompletionOf(producer, new Map([['managed', target]]));
    expect(view.sources[0]).toMatchObject({ outcome: 'external', assessment: saved });
    for (const map of [
      new Map(),
      new Map([['newest', target]]),
      new Map([['managed', output({ assessments: [saved] })]]),
    ]) {
      const unavailable = savedCompletionOf(producer, map);
      expect(unavailable.sources[0]).toMatchObject({ outcome: 'unavailable', assessment: null });
      expect(unavailable.assessments).toEqual([]);
      expect(renderSavedCompletion(unavailable)).toContain('proof is unavailable');
    }
  });
  it('does not recompute saved authorized eligibility or replace original failed evidence', () => {
    const failed = assessment();
    const authorized: CompletionAssessment = {
      ...failed,
      eligible: true,
      unresolved: [],
      authorizations: [
        {
          id: 'grant',
          actor: 'Owner',
          reason: 'Accept this exact unfinished item',
          kind: 'closer_acceptance',
          transition: 'close_phase',
          targetAttempt: 'closer',
          conditionIds: ['P1.S1'],
          binding: failed.binding,
        },
      ],
    };
    const view = savedCompletionOf(
      output({ assessments: [authorized], current: authorized.inputDigest }),
    );
    const text = renderSavedCompletion(view);
    expect(view.assessments[0]?.eligible).toBe(true);
    expect(text).toContain('Evidence — failed: The requested line is still blocked');
    expect(text).toContain('Owner authorized this transition: Accept this exact unfinished item');
    expect(text).not.toContain(failed.inputDigest);
  });
  it('labels a synthetic source by its kind and owner while keeping opaque identities out of product text', () => {
    const saved = assessment('digest-hidden-from-product');
    const original = saved.conditions?.[0];
    if (original === undefined) throw new Error('condition fixture missing');
    saved.conditions = [
      {
        ...original,
        source: { ...original.source, id: 'scope.paths@123e4567-e89b-12d3-a456-426614174000' },
      },
    ];
    const text = renderSavedCompletion(
      savedCompletionOf(output({ assessments: [saved], current: saved.inputDigest })),
    );
    expect(text).toContain('Plan (Developer)');
    expect(text).not.toContain('123e4567');
    expect(text).not.toContain(saved.inputDigest);
  });
  it('keeps absent, unreadable and present but unselected completion distinct', () => {
    expect(savedCompletionOf({}).state).toBe('absent');
    expect(savedCompletionOf({ completion: { invalid: true } }).state).toBe('unreadable');
    const view = savedCompletionOf(output({ assessments: [assessment()] }));
    expect(view.state).toBe('saved');
    expect(view.assessments).toEqual([]);
    expect(renderSavedCompletion(view)).toContain('No completion assessment was selected');
  });
});
