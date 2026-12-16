// The review protocol per contract (design-review-convergence 8.2): every doer and reviewer
// contract declares its adapter; a payload stored before the protocol fields still parses; the
// fields parse where they are spread — a past doer's `replies` and a past reviewer's `closes` and
// finding `threadId` too, kept on the stored payload and read by no adapter since the review
// threads went (obligation-list-review-and-scoped-revision 5.4); each adapter reads its own
// payload's findings, decisions and changes; and the protocol rule joins the ledger rule in one
// denial at the same composition point (`judgeGate`).

/* eslint-disable security/detect-non-literal-fs-filename -- fixtures under this checkout's test folder */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../../src/change-requests/core/activities/index.js';
import type {
  DoerProtocolAdapter,
  ReviewerProtocolAdapter,
  ReviewProtocolGateContext,
} from '../../../../src/change-requests/core/review-protocol/adapter.js';
import { judgeGate } from '../../../../src/change-requests/core/structured-contract/obligations.js';
import { getStructuredContract } from '../../../../src/change-requests/core/structured-contract/registry.js';
import { ledgerDigestOf } from '../../../../src/governance/core/obligation-ledger/ledger.js';

import { must } from './_entries.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures');
const fixture = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(path.join(FIXTURES, name), 'utf8')) as Record<string, unknown>;

beforeAll(() => {
  registerActivityContracts();
});

function contractOf(id: string) {
  return getStructuredContract(id);
}

function readStored(id: string, payload: unknown): unknown {
  const contract = contractOf(id);
  return (contract.storedSchema ?? contract.schema).parse(payload);
}

function reviewerAdapter(id: string): ReviewerProtocolAdapter<unknown, unknown> {
  const adapter = contractOf(id).reviewProtocol;
  if (adapter?.side !== 'reviewer') throw new Error(`${id} is no reviewer`);
  return adapter;
}

function doerAdapter(id: string): DoerProtocolAdapter<unknown, unknown> {
  const adapter = contractOf(id).reviewProtocol;
  if (adapter?.side !== 'doer') throw new Error(`${id} is no doer`);
  return adapter;
}

// Payloads as they were stored before the protocol's fields existed.
const LEGACY_REVIEWS: Record<string, Record<string, unknown>> = {
  'design_review@1': {
    verdict: 'revise',
    revisionId: 1,
    comments: [
      {
        id: 'c1',
        doc: 'design/design.md',
        sectionId: 'design#approach',
        comment: ['The retry writes twice.'],
        kind: 'must_fix',
      },
    ],
  },
  'plan_review@1': {
    verdict: 'revise',
    comments: [{ id: 'c1', phaseId: 'P2', comment: ['P2 cannot ship alone.'], kind: 'must_fix' }],
  },
  'code_review@1': {
    verdict: 'revise',
    findings: [
      {
        id: 'f1',
        file: 'src/retry.ts',
        line: 14,
        quote: 'await write(row);',
        finding: ['The retry writes twice.'],
        category: 'correctness',
        severity: 'blocking',
      },
    ],
    summary: ['One blocking finding.'],
  },
  'cr_review@1': {
    decision: 'rejected',
    comments: ['The retry writes twice.'],
    issues: [{ severity: 'blocker', description: ['The retry writes twice.'] }],
  },
};

const LEGACY_DOERS: Record<string, () => unknown> = {
  'solution_design@1': () => fixture('prior-outputs/cr-3/solution_architect.json')['payload'],
  'release_plan@1': () => fixture('release-plan/cr-3-release-plan.json'),
  'developer@1': () => ({
    summary: ['Retries are keyed.'],
    fileChanges: [
      {
        filePath: 'src/retry.ts',
        operation: 'modify',
        isTest: false,
        summary: ['Keys the retry.'],
      },
    ],
  }),
};

describe('every doer and reviewer contract declares the protocol', () => {
  it.each([
    ['solution_design@1', 'doer', ['section']],
    ['release_plan@1', 'doer', ['phase', 'step']],
    ['developer@1', 'doer', ['path_line', 'test']],
    ['design_review@1', 'reviewer', ['section']],
    ['plan_review@1', 'reviewer', ['phase', 'step']],
    ['code_review@1', 'reviewer', ['path_line', 'test']],
    ['cr_review@1', 'reviewer', ['any']],
  ])('%s is a %s with anchors %j', (id, side, anchorKinds) => {
    const adapter = contractOf(id).reviewProtocol;
    expect(adapter?.side).toBe(side);
    expect(adapter?.anchorKinds).toEqual(anchorKinds);
  });
});

describe('stored payloads parse without the protocol fields', () => {
  it.each(Object.entries(LEGACY_REVIEWS))('%s', (id, payload) => {
    const read = readStored(id, payload);
    const adapter = reviewerAdapter(id);
    expect(adapter.questionsOf(read)).toEqual([]);
    expect(adapter.findingsOf(read)).toHaveLength(1);
  });

  it.each(Object.entries(LEGACY_DOERS))('%s', (id, payload) => {
    const read = readStored(id, payload());
    expect(doerAdapter(id).decisionsOf(read)).toBeInstanceOf(Array);
  });
});

describe('the protocol fields parse where they are spread', () => {
  const CLOSES = [{ threadId: 'T1', outcome: 'resolved', why: 'Keyed now.' }];
  const QUESTIONS = [{ id: 'q1', text: 'Which key?' }];
  const COVERAGE = { checked: ['the retry'], notChecked: ['the migration'] };
  const FINDING = { threadId: 'T2', toHold: 'Key it.', confidence: 'medium', outOfScope: false };

  it('design review: per comment and per verdict', () => {
    const base = must(LEGACY_REVIEWS['design_review@1']);
    const read = readStored('design_review@1', {
      ...base,
      comments: [{ ...(base['comments'] as object[])[0], ...FINDING }],
      closes: CLOSES,
      questions: QUESTIONS,
      coverage: COVERAGE,
    });
    const adapter = reviewerAdapter('design_review@1');
    expect(adapter.findingsOf(read)).toEqual([
      {
        id: 'c1',
        anchor: 'design#approach',
        text: 'The retry writes twice.',
        blocking: true,
        kind: 'must_fix',
        toHold: 'Key it.',
        confidence: 'medium',
        outOfScope: false,
      },
    ]);
    // A past verdict's closes and thread id: kept on the stored payload, read by no adapter.
    expect((read as { closes?: unknown }).closes).toEqual(CLOSES);
    expect((read as { comments: { threadId?: string }[] }).comments[0]?.threadId).toBe('T2');
    expect(adapter.questionsOf(read)).toEqual(QUESTIONS);
  });

  it('plan review: the phase is the anchor', () => {
    const base = must(LEGACY_REVIEWS['plan_review@1']);
    const read = readStored('plan_review@1', {
      ...base,
      comments: [{ ...(base['comments'] as object[])[0], toHold: 'Merge P2 into P1.' }],
      closes: CLOSES,
    });
    expect(reviewerAdapter('plan_review@1').findingsOf(read)).toEqual([
      {
        id: 'c1',
        anchor: 'P2',
        text: 'P2 cannot ship alone.',
        blocking: true,
        kind: 'must_fix',
        toHold: 'Merge P2 into P1.',
      },
    ]);
  });

  it('code review: file:line is the anchor, `blocking` blocks', () => {
    const read = readStored('code_review@1', {
      ...LEGACY_REVIEWS['code_review@1'],
      coverage: { ...COVERAGE, weakestPointResponses: [{ index: 1, text: 'Checked it.' }] },
    });
    expect(reviewerAdapter('code_review@1').findingsOf(read)).toEqual([
      { id: 'f1', anchor: 'src/retry.ts:14', text: 'The retry writes twice.', blocking: true },
    ]);
  });

  it('final review: issues numbered by position, a blocker blocks, no anchor', () => {
    const base = must(LEGACY_REVIEWS['cr_review@1']);
    const read = readStored('cr_review@1', {
      ...base,
      issues: [
        { ...(base['issues'] as object[])[0], outOfScope: true, toHold: 'File it.' },
        { severity: 'minor', description: ['Naming.'] },
      ],
    });
    expect(reviewerAdapter('cr_review@1').findingsOf(read)).toEqual([
      {
        id: 'i1',
        anchor: null,
        text: 'The retry writes twice.',
        blocking: true,
        toHold: 'File it.',
        outOfScope: true,
      },
      { id: 'i2', anchor: null, text: 'Naming.', blocking: false },
    ]);
  });

  it('refuses a thread id Rogo would never assign', () => {
    const contract = contractOf('design_review@1');
    expect(
      contract.schema.safeParse({
        ...LEGACY_REVIEWS['design_review@1'],
        closes: [{ threadId: 'c1', outcome: 'resolved', why: 'x' }],
      }).success,
    ).toBe(false);
  });

  it('doers: a past delivery’s replies, decisions, assumptions, weakest points, answers', () => {
    const REPLIES = [{ threadId: 'T1', kind: 'fixed', anchor: 'src/retry.ts:14' }];
    const DECISIONS = [{ choice: 'Key by row id', rejected: ['A lock'], reason: 'No lock table.' }];
    const developer = readStored('developer@1', {
      ...(must(LEGACY_DOERS['developer@1'])() as object),
      replies: REPLIES,
      decisions: DECISIONS,
      assumptions: [{ text: 'Rows have ids.' }],
      weakestPoints: [{ text: 'The backfill.', obligationIds: ['check.side-effects#2'] }],
      answers: [{ questionId: 'q1', text: 'The row id.' }],
    });
    // A past delivery's replies to the retired threads: kept on the stored payload, read by no
    // adapter.
    expect((developer as { replies?: unknown }).replies).toEqual(REPLIES);
    expect(doerAdapter('developer@1').decisionsOf(developer)).toEqual(DECISIONS);
    const plan = readStored('release_plan@1', {
      ...fixture('release-plan/cr-3-release-plan.json'),
      replies: REPLIES,
      decisions: DECISIONS,
    });
    expect((plan as { replies?: unknown }).replies).toEqual(REPLIES);
    expect(doerAdapter('release_plan@1').decisionsOf(plan)).toEqual(DECISIONS);
    const design = readStored('solution_design@1', {
      ...(must(LEGACY_DOERS['solution_design@1'])() as object),
      replies: REPLIES,
      weakestPoints: [{ text: 'The backfill.' }],
    });
    expect((design as { replies?: unknown }).replies).toEqual(REPLIES);
  });
});

describe('decisions and what changed, per doer', () => {
  it('the design maps its approach over its alternatives, and each recorded decision', () => {
    const design = readStored('solution_design@1', must(LEGACY_DOERS['solution_design@1'])()) as {
      alternatives: { title: string }[];
      decisions: unknown[];
    };
    const decisions = doerAdapter('solution_design@1').decisionsOf(design);
    const alternatives = design.alternatives.length > 0 ? 1 : 0;
    expect(decisions).toHaveLength(alternatives + design.decisions.length);
    if (alternatives === 1) {
      expect(decisions[0]?.rejected).toEqual(design.alternatives.slice(0, 8).map((a) => a.title));
    }
  });

  it('the design names changed fields and components by key', () => {
    const prev = readStored('solution_design@1', must(LEGACY_DOERS['solution_design@1'])()) as {
      goals: string[];
      components: { key?: string; name: string; responsibility?: unknown }[];
    };
    const next = structuredClone(prev);
    next.goals = [...next.goals, 'A new goal.'];
    const first = must(next.components[0]);
    next.components[0] = { ...first, responsibility: ['A different responsibility.'] };
    expect(doerAdapter('solution_design@1').whatChanged(prev, next)).toEqual([
      'goals',
      `component ${first.key ?? first.name}`,
    ]);
  });

  it('the plan names changed phases and steps', () => {
    const prev = readStored('release_plan@1', must(LEGACY_DOERS['release_plan@1'])()) as {
      phases: { id: string; title: string; steps: { id: string; title: string }[] }[];
    };
    const next = structuredClone(prev);
    const phase = must(next.phases[0]);
    phase.title = `${phase.title} (renamed)`;
    const step = phase.steps[0];
    if (step !== undefined) step.title = `${step.title} (renamed)`;
    expect(doerAdapter('release_plan@1').whatChanged(prev, next)).toEqual([
      phase.id,
      ...(step === undefined ? [] : [`${phase.id}.${step.id}`]),
    ]);
  });

  it('the developer names the diff’s files', () => {
    const prev = readStored('developer@1', must(LEGACY_DOERS['developer@1'])()) as {
      fileChanges: { filePath: string; summary: string[] }[];
    };
    const next = structuredClone(prev);
    next.fileChanges.push({ ...must(next.fileChanges[0]), filePath: 'src/retry.spec.ts' });
    expect(doerAdapter('developer@1').whatChanged(prev, next)).toEqual(['src/retry.spec.ts']);
  });
});

describe('one denial with the ledger (judgeGate)', () => {
  const protocol: ReviewProtocolGateContext = {
    submittedBy: 'agent',
    run: { activityType: 'design_review_l2', memberKey: null },
    round: 1,
  };
  const ledgerContext = {
    attestation: {
      producers: [
        {
          activityType: 'solution_architect',
          rows: [],
          ledger: {
            digest: ledgerDigestOf([{ id: 'check.change#1', digest: '01234567' }]),
            obligations: [
              {
                id: 'check.change#1',
                documentId: 'check.change',
                n: 1,
                text: 'Name the launch profile.',
                level: 'must' as const,
                evidence: 'cite_file' as const,
                digest: '01234567',
              },
            ],
          },
        },
      ],
      pathExists: null,
    },
  };

  // obligation-list-review 1.2: the ledger also refuses the dispute its finding does not join.
  it('a blocking finding with neither an obligation nor toHold is refused by both rules', () => {
    const payload = readStored('design_review@1', {
      ...LEGACY_REVIEWS['design_review@1'],
      upstreamConformance: [
        {
          documentId: 'check.change',
          obligationId: 'check.change#1',
          activityType: 'solution_architect',
          assessment: 'disputed',
          reason: 'Not named.',
        },
      ],
    });
    const refused = judgeGate(contractOf('design_review@1'), payload, {
      revisionId: 1,
      knownSections: ['design#approach'],
      mustAnswerQuestionIds: [],
      adoptedQuestionIds: [],
      documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
      assuranceLevel: 2,
      reviewProtocol: protocol,
      ...ledgerContext,
    });
    expect(refused?.codes).toEqual([
      'blocking_finding_off_list',
      'dispute_without_blocking_finding',
      'blocking_finding_without_to_hold',
    ]);
  });
});
