import { describe, expect, it } from 'vitest';

import { record } from '../../../shared/lib/__fixtures__/snapshot';
import {
  fixingReview,
  handoffReview,
  independentApproval,
  publishedFix,
} from './review/__fixtures__/developerReviewAndFix';
import { reviewOne } from './review/__fixtures__/reviewAndFix';
import { stepHeadline } from './stepHeadline';

function contract(contractId: string, payload: Record<string, unknown>, activityType = 'x') {
  return record({ activityType, outputData: { contractId, payload } });
}

const intake = (submitted: Record<string, unknown>) =>
  stepHeadline(record({ activityType: 'request_intake', outputData: { submitted } }));

const file = (filePath: string, isTest: boolean) => ({
  filePath,
  operation: 'modify',
  isTest,
  summary: ['s'],
});

const finding = (severity: string) => ({
  id: 'f1',
  file: 'a.ts',
  line: 1,
  quote: 'const x = 1;',
  finding: ['f'],
  category: 'correctness',
  severity,
  verification: 'reproduced',
});

const sys = (activityType: string, outputData: Record<string, unknown>) =>
  stepHeadline(record({ activityType, outputData }));

describe('stepHeadline', () => {
  it('is null without a record, a contract or a readable payload', () => {
    expect(stepHeadline(null)).toBeNull();
    expect(stepHeadline(record({ activityType: 'remote_ci', outputData: null }))).toBeNull();
    expect(stepHeadline(record({ outputData: { contractId: 'design_triage@1' } }))).toBeNull();
    expect(stepHeadline(contract('developer@1', { fileChanges: 'nope' }))).toBeNull();
  });

  it('CR-10: a rejected delivery has no contractId at all, but still gets a headline', () => {
    const rejected = record({
      activityType: 'solution_architect',
      outputData: {
        deliverable: {
          state: 'invalid',
          reasons: ["failure matrix missing 'timeout', 'error'"],
        },
      },
    });
    expect(stepHeadline(rejected)).toBe("rejected — failure matrix missing 'timeout', 'error'");
  });

  it('a rejection with no reasons still reads as rejected, not blank', () => {
    expect(
      stepHeadline(record({ outputData: { deliverable: { state: 'invalid', reasons: [] } } })),
    ).toBe('rejected');
  });

  it('a long rejection reason is truncated on the rail', () => {
    const long = 'x'.repeat(200);
    const headline = stepHeadline(
      record({ outputData: { deliverable: { state: 'invalid', reasons: [long] } } }),
    );
    expect(headline?.startsWith('rejected — ')).toBe(true);
    expect(headline?.length).toBeLessThan(long.length);
    expect(headline?.endsWith('…')).toBe(true);
  });

  it('intake: the request kind, and the verdict only when it is not proceed', () => {
    expect(intake({ request: { kind: 'change' }, verdict: { outcome: 'proceed' } })).toBe('change');
    expect(intake({ request: { kind: 'change' }, verdict: { outcome: 'defer' } })).toBe(
      'change, Not now',
    );
    expect(intake({})).toBeNull();
  });

  it('design triage: depth and confidence', () => {
    expect(
      stepHeadline(
        contract('design_triage@1', { verdict: { depth: 'minimal', confidence: 'high' } }),
      ),
    ).toBe('minimal design, high confidence');
    expect(stepHeadline(contract('design_triage@1', { verdict: {} }))).toBeNull();
  });

  it('solution design: depth, components, and only the non-zero warnings', () => {
    expect(
      stepHeadline(
        contract('solution_design@1', {
          depth: 'minimal',
          components: [{ area: 'unmapped' }],
          mapProposal: [],
          openQuestions: [{ blocking: false }],
        }),
      ),
    ).toBe('minimal design, 1 component, 1 unmapped');
    expect(
      stepHeadline(
        contract('solution_design@1', {
          depth: 'full',
          components: [{ area: 'api' }, { area: 'web' }],
          mapProposal: [{ functionalArea: 'api' }],
          openQuestions: [{ blocking: true }, { blocking: true }],
        }),
      ),
    ).toBe('full design, 2 components, 1 map change, 2 blocking questions');
  });

  // mvp-rework 07 (design split): the detailed design and its review.
  it('detailed design: files, other artifacts and blocking questions when there are any', () => {
    expect(
      stepHeadline(
        contract('detailed_design@1', {
          files: [{}, {}],
          otherArtifacts: [],
          openQuestions: [{ blocking: false }],
        }),
      ),
    ).toBe('2 files');
    expect(
      stepHeadline(
        contract('detailed_design@1', {
          files: [{}],
          otherArtifacts: [{}],
          openQuestions: [{ blocking: true }],
        }),
      ),
    ).toBe('1 file, 1 other artifact, 1 blocking question');
    expect(stepHeadline(contract('detailed_design_review@1', { verdict: 'approve' }))).toBe(
      'approved',
    );
  });

  it('planning triage and release plan: counts, warnings only when non-zero', () => {
    expect(
      stepHeadline(
        record({
          outputData: {
            contractId: 'planning_triage@1',
            payload: { phases: [{}, {}], carriedQuestions: [{ blocking: true }] },
            uncoveredRequirementIds: ['R3'],
          },
        }),
      ),
    ).toBe('2 phases, 1 blocking question, 1 uncovered');
    expect(
      stepHeadline(
        contract('release_plan@1', {
          phases: [{ files: [{}, {}] }, { files: [{}] }],
          deviations: [],
        }),
      ),
    ).toBe('2 phases, 3 files');
    // 08: the planner hoists what no phase covers; a plan from before it keeps its deviations.
    expect(
      stepHeadline(
        record({
          outputData: {
            contractId: 'release_plan@1',
            payload: { phases: [{ files: [{}] }] },
            uncoveredRequirementIds: ['R3', 'R4'],
          },
        }),
      ),
    ).toBe('1 phase, 1 file, 2 uncovered');
    expect(
      stepHeadline(
        contract('release_plan@1', {
          phases: [{ files: [{}] }],
          deviations: [{ fromTriage: ['P2'], to: [], why: 'Merged.' }],
        }),
      ),
    ).toBe('1 phase, 1 file, 1 deviation');
  });

  it('reviews: the verdict label, with conditions and must-fixes', () => {
    expect(stepHeadline(contract('design_review@1', { verdict: 'approve' }))).toBe('approved');
    expect(
      stepHeadline(
        contract('plan_review@1', {
          verdict: 'approve_with_conditions',
          conditions: [{}, {}],
          comments: [{ kind: 'must_fix' }, { kind: 'suggestion' }],
        }),
      ),
    ).toBe('approved with conditions, 2 conditions, 1 must-fix');
    // Older records keep the verdict under structuredVerdict.
    expect(
      stepHeadline(
        record({
          outputData: { contractId: 'design_review@1', structuredVerdict: { verdict: 'revise' } },
        }),
      ),
    ).toBe('revision requested');
  });

  // design-review-convergence 8.4: a verdict that asked the doer questions is provisional.
  it('reviews: a verdict that asked the doer questions says it is provisional', () => {
    expect(
      stepHeadline(
        record({
          outputData: {
            contractId: 'design_review@1',
            payload: { verdict: 'revise', comments: [{ kind: 'must_fix' }] },
            questions: [{ id: 'q1' }, { id: 'q2' }],
          },
        }),
      ),
    ).toBe('revision requested, 1 must-fix, provisional — 2 questions');
  });

  it('developer: files and tests, "no tests" when there are none', () => {
    expect(
      stepHeadline(contract('developer@1', { summary: ['s'], fileChanges: [file('a.ts', false)] })),
    ).toBe('1 file, no tests');
    expect(
      stepHeadline(
        contract('developer@1', {
          summary: ['s'],
          fileChanges: [file('a.ts', false), file('a.spec.ts', true)],
        }),
      ),
    ).toBe('2 files, 1 test');
  });

  it('code review: verdict, then the loudest severity present', () => {
    expect(
      stepHeadline(
        contract('code_review@1', {
          verdict: 'approve',
          changedLoc: 10,
          summary: ['s'],
          findings: [],
        }),
      ),
    ).toBe('approved, 0 findings');
    expect(
      stepHeadline(
        contract('code_review@1', {
          verdict: 'revise',
          changedLoc: 10,
          summary: ['s'],
          findings: [finding('blocking'), finding('minor')],
        }),
      ),
    ).toBe('revision requested, 1 blocking');
  });

  // A record stored with the review window's verdict and the reviewer's line count
  // (cr-throughput-review-and-verification, Phase 0.2): the submit loses both in Phase 1, the
  // rail keeps the label for the records that carry them.
  it('code review: a record stored with split_required and changedLoc keeps its label', () => {
    expect(
      stepHeadline(
        contract('code_review@1', {
          verdict: 'split_required',
          changedLoc: 1900,
          summary: ['Past the review window.'],
          findings: [],
        }),
      ),
    ).toBe('split required, 0 findings');
    expect(
      stepHeadline(
        contract('code_review@1', {
          verdict: 'split_required',
          changedLoc: 1900,
          summary: 'Past the review window.',
          findings: [{ ...finding('major'), finding: 'f' }],
        }),
      ),
    ).toBe('split required, 1 major');
  });

  it('refutation and cr review', () => {
    expect(
      stepHeadline(
        contract('refutation@1', {
          verdicts: [
            { findingId: 'f1', outcome: 'survives', reason: ['r'] },
            { findingId: 'f2', outcome: 'refuted', reason: ['r'] },
          ],
        }),
      ),
    ).toBe('1 of 2 promoted');
    expect(
      stepHeadline(contract('cr_review@1', { decision: 'approved', comments: ['c'], issues: [] })),
    ).toBe('approved for merge');
    expect(
      stepHeadline(
        contract('cr_review@1', {
          decision: 'rejected',
          comments: ['c'],
          issues: [{ severity: 'blocker', description: ['d'] }],
        }),
      ),
    ).toBe('blocked by 1 issue');
  });

  // A record written before these fields became lists holds strings; the
  // stored schemas read each as a one-entry list, so the rail keeps its line.
  it('reads records stored before the descriptive fields became lists', () => {
    expect(
      stepHeadline(
        contract('developer@1', {
          summary: 's',
          fileChanges: [{ ...file('a.ts', false), summary: 's' }],
        }),
      ),
    ).toBe('1 file, no tests');
    expect(
      stepHeadline(
        contract('code_review@1', {
          verdict: 'revise',
          changedLoc: 10,
          summary: 's',
          findings: [{ ...finding('major'), finding: 'f', evidence: 'e' }],
        }),
      ),
    ).toBe('revision requested, 1 major');
    expect(
      stepHeadline(
        contract('refutation@1', {
          verdicts: [{ findingId: 'f1', outcome: 'survives', reason: 'r' }],
        }),
      ),
    ).toBe('1 of 1 promoted');
    expect(
      stepHeadline(
        contract('cr_review@1', {
          decision: 'rejected',
          comments: 'c',
          issues: [{ severity: 'major', description: 'd' }],
        }),
      ),
    ).toBe('blocked by 1 issue');
  });

  it('system steps: commit, verification, phase close, cr close', () => {
    expect(sys('phase_committer', { committed: false })).toBe('nothing to commit');
    expect(
      sys('phase_committer', {
        committed: true,
        sha: 'abcdef0123456789',
        scopeVerdict: {
          kind: 'checked',
          expectedAreas: [],
          files: [],
          inScope: 2,
          outOfScope: 1,
          unexpectedAreas: [],
        },
      }),
    ).toBe('committed abcdef0, 1 out of scope');
    // 15-functional-domain-gates (15.10): the functional area check's findings are counted.
    expect(
      sys('phase_committer', {
        committed: true,
        sha: 'abcdef0123456789',
        functionalAreaCheck: {
          phase: [],
          beforePr: [{ rule: 'functional_area_off_list', message: 'm', items: ['x'] }],
          lintWarnings: [],
        },
      }),
    ).toBe('committed abcdef0, 1 functional area finding');
    expect(
      sys('local_verification', {
        shape: 'system_result',
        decision: 'approved',
        checks: [{ name: 'lint', ok: true, exitCode: 0 }],
      }),
    ).toBe('1 check passed');
    expect(
      sys('local_verification', {
        shape: 'system_result',
        decision: 'rejected',
        checks: [{ name: 'test', ok: false, exitCode: 1 }],
      }),
    ).toBe('test failed');
    expect(sys('phase_closer', { phaseNumber: 1, commitSha: 'abcdef0123' })).toBe(
      'closed at abcdef0',
    );
    expect(sys('cr_closer', { merged: false })).toBe('not merged');
    expect(sys('cr_closer', { merged: true, mergeSha: '1234567890' })).toBe('merged 1234567');
  });
});

describe('stepHeadline — a review and its fix', () => {
  it.each([
    ['a fix', fixingReview(), 'Corrected by the reviewer'],
    ['a published fix', publishedFix(), 'Reviewer revision'],
    ['an independent approval', independentApproval(), 'approved, 0 findings'],
    ['a handoff verdict', handoffReview(), 'revision requested, 1 blocking'],
    ['a corrected design', reviewOne(), 'Corrected by the reviewer'],
  ])('%s', (_name, of, headline) => {
    expect(stepHeadline(of)).toBe(headline);
  });

  it('a refused delivery still reads as refused', () => {
    const refused = fixingReview({
      outputData: { deliverable: { state: 'invalid', reasons: ['no summary'] } },
    });
    expect(stepHeadline(refused)).toBe('rejected — no summary');
  });
});
