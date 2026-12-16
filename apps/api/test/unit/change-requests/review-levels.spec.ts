// What each review level actually CHANGES, at the gate-rule layer
// (review-levels Phase 5).
//
// The point of these is that a level is not a tone of voice. Each assertion
// below is a rule that fires at one level and not another, so "L2" means
// something a reader can check rather than something a prompt asked for.
//
// The `null` level — a lone run, or a verdict a person posted through the
// review surface — is deliberately unconstrained by all of them: those runs
// are not at a level, and substituting the floor would impose L2's
// obligations on a form that has no field for them.

import { describe, expect, it } from 'vitest';

import type { CodeReviewGateContext } from '../../../src/change-requests/core/activities/code-review/gate.js';
import { codeReviewGateReason } from '../../../src/change-requests/core/activities/code-review/gate.js';
import { submitCodeReviewSchema } from '../../../src/change-requests/core/activities/code-review/schema.js';
import { designReviewContract } from '../../../src/change-requests/core/activities/design-review/contract.js';
import type { DesignReviewGateContext } from '../../../src/change-requests/core/activities/design-review/gate.js';
import { designReviewGateReason } from '../../../src/change-requests/core/activities/design-review/gate.js';
import { designReviewVerdictSchema } from '../../../src/change-requests/core/activities/design-review/schema.js';
import type { PlanReviewGateContext } from '../../../src/change-requests/core/activities/plan-review/gate.js';
import { planReviewGateReason } from '../../../src/change-requests/core/activities/plan-review/gate.js';
import { submitPlanReviewSchema } from '../../../src/change-requests/core/activities/plan-review/schema.js';
import type { AssuranceLevel } from '../../../src/change-requests/core/domain/assurance-level.js';
import { toldAssuranceLevel } from '../../../src/change-requests/core/domain/assurance-level.js';
import { judgeGate } from '../../../src/change-requests/core/structured-contract/obligations.js';

const NO_DOCS = { profile: null, pathExists: null, acceptedDecisionIds: [] };
const NO_ATTESTATION = { producers: [], pathExists: null };

// ── the level is TOLD, never sniffed ────────────────────────────────────────

describe('toldAssuranceLevel', () => {
  it('reads the level the gate stated', () => {
    expect(toldAssuranceLevel({ assuranceLevel: 3 })).toBe(3);
  });

  it('is null when nothing told it — not the floor', () => {
    expect(toldAssuranceLevel({})).toBeNull();
    expect(toldAssuranceLevel({ assuranceLevel: 'high' })).toBeNull();
    expect(toldAssuranceLevel({ assuranceLevel: 4 })).toBeNull();
  });
});

// ── design review: "yes, if" → toHold ───────────────────────────────────────

function designCtx(level: AssuranceLevel | null): DesignReviewGateContext {
  return {
    revisionId: 1,
    knownSections: ['design#approach'],
    mustAnswerQuestionIds: [],
    adoptedQuestionIds: [],
    documents: NO_DOCS,
    attestation: NO_ATTESTATION,
    assuranceLevel: level,
  };
}

function designVerdict(over: Record<string, unknown> = {}) {
  return designReviewVerdictSchema.parse({
    verdict: 'revise',
    revisionId: 1,
    comments: [
      {
        id: 'c1',
        doc: 'design/design.md',
        sectionId: 'design#approach',
        comment: ['the migration is a flag day'],
        kind: 'must_fix',
      },
    ],
    conditions: [],
    mustAnswer: [],
    documentConformance: [],
    ...over,
  });
}

// "Yes, if" is retired (design-review-convergence 8.3): a level no longer decides whether a
// must_fix owes a condition. Every blocking finding, at every level, says what would make the
// work hold (`toHold`) — the review protocol's rule, appended by the contract's capability.
const AGENT_PROTOCOL = {
  submittedBy: 'agent' as const,
  threadsOn: false,
  run: { activityType: 'design_review_l2', memberKey: null },
  round: 1,
  threads: [],
};

describe('design review — "yes, if" retired for toHold', () => {
  it('no longer refuses an L2 must_fix that names no condition (its own gate)', () => {
    expect(designReviewGateReason(designVerdict(), designCtx(2))).toBeNull();
  });

  it('refuses a must_fix without toHold, at every level, through the protocol rule', () => {
    for (const level of [1, 2, 3, null] as const) {
      const refused = judgeGate(designReviewContract, designVerdict(), {
        ...designCtx(level),
        reviewProtocol: AGENT_PROTOCOL,
      });
      expect(refused?.codes).toEqual(['blocking_finding_without_to_hold']);
    }
  });

  it('accepts a must_fix that says what would make it hold, with no condition', () => {
    const held = designVerdict({
      comments: [
        {
          id: 'c1',
          doc: 'design/design.md',
          sectionId: 'design#approach',
          comment: ['the migration is a flag day'],
          kind: 'must_fix',
          toHold: 'the migration runs online, in two steps',
        },
      ],
    });
    expect(
      judgeGate(designReviewContract, held, { ...designCtx(3), reviewProtocol: AGENT_PROTOCOL }),
    ).toBeNull();
  });

  it('leaves an out-of-scope suggestion alone — only a blocking finding owes toHold', () => {
    const asking = designVerdict({
      verdict: 'approve',
      comments: [
        {
          id: 'c1',
          doc: 'design/design.md',
          sectionId: 'design#approach',
          comment: ['the reporting service could share this shape later'],
          kind: 'suggestion',
          outOfScope: true,
        },
      ],
    });
    expect(
      judgeGate(designReviewContract, asking, { ...designCtx(3), reviewProtocol: AGENT_PROTOCOL }),
    ).toBeNull();
  });
});

// ── plan review: the verdict set widens with the level ──────────────────────

function planCtx(level: AssuranceLevel | null): PlanReviewGateContext {
  return {
    uncoveredRequirementIds: [],
    requirementIds: ['R1'],
    phaseIds: ['P1'],
    documents: NO_DOCS,
    attestation: NO_ATTESTATION,
    assuranceLevel: level,
  };
}

function planVerdict(verdict: string) {
  return submitPlanReviewSchema.parse({
    verdict,
    comments:
      verdict === 'approve'
        ? []
        : [{ id: 'c1', phaseId: 'P1', comment: ['why'], kind: 'must_fix' }],
    acceptedOutOfScope: [],
    documentConformance: [],
  });
}

describe('plan review — the verdict set widens with the level', () => {
  it('allows approve and revise at every level', () => {
    for (const level of [1, 2, 3] as const) {
      expect(planReviewGateReason(planVerdict('approve'), planCtx(level))).toBeNull();
      expect(planReviewGateReason(planVerdict('revise'), planCtx(level))).toBeNull();
    }
  });

  it('refuses defer at L1 and allows it from L2', () => {
    expect(planReviewGateReason(planVerdict('defer'), planCtx(1))).toMatch(
      /available from review level 2/,
    );
    expect(planReviewGateReason(planVerdict('defer'), planCtx(2))).toBeNull();
  });

  it('reserves hold and kill for L3', () => {
    expect(planReviewGateReason(planVerdict('kill'), planCtx(2))).toMatch(
      /available from review level 3/,
    );
    expect(planReviewGateReason(planVerdict('hold'), planCtx(2))).toMatch(
      /available from review level 3/,
    );
    expect(planReviewGateReason(planVerdict('kill'), planCtx(3))).toBeNull();
    expect(planReviewGateReason(planVerdict('hold'), planCtx(3))).toBeNull();
  });

  it('does not constrain a verdict posted outside a level-selecting gate', () => {
    expect(planReviewGateReason(planVerdict('kill'), planCtx(null))).toBeNull();
  });

  it('refuses every non-approval that says nothing — a kill most of all', () => {
    for (const verdict of ['revise', 'defer', 'hold', 'kill'] as const) {
      const payload = submitPlanReviewSchema.parse({ verdict, comments: [] });
      expect(planReviewGateReason(payload, planCtx(3)), verdict).toMatch(/requires a comment/);
    }
  });
});

// ── code review: the evidence bar ───────────────────────────────────────────

function codeCtx(level: AssuranceLevel | null): CodeReviewGateContext {
  return {
    cycle: 1,
    assuranceLevel: level,
    pathExists: () => true,
    documents: NO_DOCS,
    attestation: NO_ATTESTATION,
  };
}

function codeVerdict(severity: string, verification: string) {
  return submitCodeReviewSchema.parse({
    verdict: 'revise',
    summary: ['no'],
    findings: [
      {
        id: 'f1',
        file: 'src/a.ts',
        line: 1,
        quote: 'const x = maybeNull.value;',
        finding: ['might be null'],
        category: 'correctness',
        severity,
        verification,
      },
    ],
    documentConformance: [],
  });
}

describe('code review — repro-or-label', () => {
  it('lets an L1 peer report an unverified nit', () => {
    expect(codeReviewGateReason(codeVerdict('nit', 'unverified'), codeCtx(1))).toBeNull();
  });

  it('refuses an unverified minor or nit from L2 up', () => {
    expect(codeReviewGateReason(codeVerdict('nit', 'unverified'), codeCtx(2))).toMatch(
      /rides only above a severity bar/,
    );
    expect(codeReviewGateReason(codeVerdict('minor', 'unverified'), codeCtx(3))).toMatch(
      /rides only above a severity bar/,
    );
  });

  it('still admits an unverified MAJOR at L2 — honest, labelled, above the bar', () => {
    expect(codeReviewGateReason(codeVerdict('major', 'unverified'), codeCtx(2))).toBeNull();
  });

  it('accepts an established minor at L2', () => {
    expect(codeReviewGateReason(codeVerdict('minor', 'static_confirmed'), codeCtx(2))).toBeNull();
  });

  it('does not apply to a verdict posted outside a level-selecting gate', () => {
    expect(codeReviewGateReason(codeVerdict('nit', 'unverified'), codeCtx(null))).toBeNull();
  });
});
