// A design gate that went round twice (in-session-doer-validation 11.3), for the gate cycle
// view's specs. Cycle 1: the architect's run had two refused submits, one ready-for-review turn
// and two judge rounds (`#10` contradicted, then supported — fixed); the L3 review ran as a
// panel (m1 approved, m2 disputed `#10`, the consolidator confirmed m2's dispute and sent the
// design back); the security lens asked two questions, the doer answered both, and the security
// re-run sent it back too. Cycle 2: the revised design, and both reviewers approved.

import type { ObligationLedger } from '@rogo/api-schemas';

import {
  definition,
  gateStep,
  panelConsolidator,
  panelMember,
  record,
  snapshot,
} from '../../../../shared/lib/__fixtures__/snapshot';
import { cycleOf } from '../../../lib/gateValidators';
import type { ActivityRecordRow, CrSnapshot } from '../../../lib/snapshotTypes';

export const GATE_ID = 'step-design-gate';
export const PRODUCER = 'solution_architect';
export const L3 = 'design_review_l3';
export const SECURITY = 'design_review_security';
export const OBLIGATION = 'check.harness-change#10';
export const LAST_REJECTION = 'documentConformance.0.items.9.locator: quote the line you cite.';
export const JUDGE_SENTENCE = 'The design keeps the old launch path.';
export const JUDGE_QUOTE = 'launch: legacy';

export const LEDGER: ObligationLedger = {
  digest: 'feedfacefeedface',
  obligations: [
    {
      id: OBLIGATION,
      documentId: 'check.harness-change',
      n: 10,
      text: 'A harness adds no compose service.',
      level: 'must',
      evidence: 'quote_line',
      digest: 'aaaaaaaa',
    },
    {
      id: 'std.naming#1',
      documentId: 'std.naming',
      n: 1,
      text: 'Files are kebab-case.',
      level: 'explain',
      evidence: 'cite_file',
      digest: 'bbbbbbbb',
    },
  ],
};

function judged(round: number, obligationId: string, result: string, extra = {}) {
  return {
    round,
    obligationId,
    documentId: obligationId.split('#')[0],
    level: obligationId === OBLIGATION ? 'must' : 'explain',
    locator: 'harnesses/dsh/launch-profile.ts:4',
    workDigest: `digest-${String(round)}`,
    result,
    call: result,
    at: '2026-10-16T10:01:00Z',
    ...extra,
  };
}

export const VALIDATION_RECORD = {
  version: 1,
  activityRecordId: 'rec-design-1',
  judge: {
    rounds: [
      { round: 1, startedAt: '2026-10-16T10:01:00Z', calls: 2, asked: [], exchange: 'sent' },
      { round: 2, startedAt: '2026-10-16T10:02:00Z', calls: 1, asked: [] },
    ],
    results: [
      judged(1, OBLIGATION, 'contradicts', {
        sentence: JUDGE_SENTENCE,
        quote: JUDGE_QUOTE,
        model: 'openrouter/deepseek-v4-flash',
      }),
      judged(1, 'std.naming#1', 'supports'),
      judged(2, OBLIGATION, 'supports'),
    ],
    replies: [],
  },
  readyCheck: [
    {
      issuedAt: '2026-10-16T10:00:30Z',
      questions: [
        { ref: OBLIGATION, obligationId: OBLIGATION, level: 'must' },
        { ref: 'std.naming#1', obligationId: 'std.naming#1', level: 'explain' },
        { ref: 'weakest-1' },
      ],
    },
  ],
  droppedFollowUps: [],
};

const cycle = (n: number) => ({
  parameters: {
    cycle: n,
    gateBudget: {
      physicalCycle: n,
      reviewRounds: n,
      roundAllowance: 3,
      baseRoundAllowance: 3,
      checkFailures: 0,
      checkAllowance: 5,
    },
  },
});

function review(verdict: 'approve' | 'revise', extra: Record<string, unknown> = {}) {
  return {
    shape: 'structured',
    contractId: 'design_review@1',
    payload: { verdict, revisionId: 1, comments: [], conditions: [], mustAnswer: [] },
    decision: verdict === 'approve' ? 'approved' : 'rejected',
    ...extra,
  };
}

function attestation(assessment: 'confirmed' | 'disputed', reason?: string) {
  return {
    documentId: 'check.harness-change',
    obligationId: OBLIGATION,
    activityType: PRODUCER,
    assessment,
    ...(reason !== undefined && { reason }),
  };
}

export const designOne = record({
  id: 'rec-design-1',
  activityType: PRODUCER,
  agentId: 'agent-architect',
  inputData: { execution: { agentId: 'agent-architect', model: 'claude-sonnet-5-5' } },
  outputData: {
    shape: 'structured',
    payload: {
      readyCheck: [
        { ref: OBLIGATION, outcome: 'changed', proof: 'Quoted the right line.' },
        { ref: 'std.naming#1', outcome: 'confirmed', proof: 'kebab-case.' },
      ],
    },
    obligationLedger: LEDGER,
    validationRecord: VALIDATION_RECORD,
  },
  submitRejections: [
    {
      kind: 'gate',
      issues: [],
      codes: ['citation_line_out_of_range', 'quote_line_mismatch'],
    },
    {
      kind: 'schema',
      issues: [{ path: 'documentConformance.0.items.9.locator', code: 'too_big' }],
    },
  ],
  lastRejection: LAST_REJECTION,
  startedAt: '2026-10-16T10:00:00Z',
  completedAt: '2026-10-16T10:41:00Z',
});

export const m1 = panelMember('m1', 1, {
  activityType: L3,
  outputData: review('approve', { upstreamConformance: [attestation('confirmed', 'It holds.')] }),
});
export const m2 = panelMember('m2', 1, {
  activityType: L3,
  outputData: review('revise', {
    upstreamConformance: [attestation('disputed', 'A compose service is added.')],
  }),
});
export const l3One = panelConsolidator([m1, m2], 1, {
  activityType: L3,
  outputData: review('revise', {
    upstreamConformance: [attestation('disputed', 'm2 is right: a service is added.')],
    panel: {
      role: 'consolidator',
      disposition: [
        {
          kind: 'attestation',
          member: 'm1',
          producer: PRODUCER,
          obligationId: OBLIGATION,
          reason: 'm2 is right.',
        },
      ],
    },
  }),
});

export const securityOne = record({
  id: 'rec-security-1',
  activityType: SECURITY,
  inputData: cycle(1),
  outputData: review('approve', {
    upstreamConformance: [attestation('confirmed')],
    questions: [
      { id: 'q1', text: 'Where is the rollback?' },
      { id: 'q2', text: 'Who owns the secret?' },
    ],
  }),
});

export const answersOne = record({
  id: 'rec-answers-1',
  activityType: 'answer_review_questions',
  inputData: {
    parameters: {
      cycle: 1,
      doerActivityType: PRODUCER,
      reviewQuestions: [
        {
          id: 'Q1',
          reviewer: SECURITY,
          reviewerQuestionId: 'q1',
          recordId: 'rec-security-1',
          text: 'Where is the rollback?',
        },
        {
          id: 'Q2',
          reviewer: SECURITY,
          reviewerQuestionId: 'q2',
          recordId: 'rec-security-1',
          text: 'Who owns the secret?',
        },
      ],
    },
  },
  outputData: {
    shape: 'structured',
    contractId: 'answer_review_questions@1',
    payload: {
      answers: [
        { questionId: 'Q1', text: 'Section Rollback.' },
        { questionId: 'Q2', text: 'The platform team.' },
      ],
    },
  },
});

export const securityRerun = record({
  id: 'rec-security-1b',
  activityType: SECURITY,
  inputData: {
    parameters: {
      cycle: 1,
      supersedesRecordId: 'rec-security-1',
      reviewAnswers: [
        { questionId: 'q1', question: 'Where is the rollback?', text: 'Section Rollback.' },
      ],
    },
  },
  outputData: review('revise', {
    upstreamConformance: [attestation('disputed', 'The rollback deletes data.')],
  }),
});

export const designTwo = record({
  id: 'rec-design-2',
  activityType: PRODUCER,
  inputData: cycle(2),
});
export const l3Two = record({
  id: 'rec-l3-2',
  activityType: L3,
  inputData: cycle(2),
  outputData: review('approve', { upstreamConformance: [attestation('confirmed', 'Fixed.')] }),
});
export const securityTwo = record({
  id: 'rec-security-2',
  activityType: SECURITY,
  inputData: cycle(2),
  outputData: review('approve', { upstreamConformance: [attestation('confirmed', 'Fixed.')] }),
});

export const CYCLE_ONE: readonly ActivityRecordRow[] = [
  designOne,
  m1,
  m2,
  l3One,
  securityOne,
  answersOne,
  securityRerun,
];
export const CYCLE_TWO: readonly ActivityRecordRow[] = [designTwo, l3Two, securityTwo];

// These fixture records explicitly retain their dispatch budgets, including historical ones.
for (const entry of [...CYCLE_ONE, ...CYCLE_TWO]) {
  const attempt = cycleOf(entry);
  if (attempt === null) continue;
  entry.inputData = {
    ...entry.inputData,
    parameters: {
      ...(entry.inputData?.['parameters'] as Record<string, unknown> | undefined),
      ...cycle(attempt).parameters,
    },
  };
}

export const designGate = gateStep({
  id: GATE_ID,
  config: {
    producerActivityType: PRODUCER,
    validatorActivityTypes: [L3, SECURITY],
    maxCycles: 3,
    approvalPolicy: 'all',
    onBlock: 'notify_human',
    label: 'Design gate',
  },
});

/** The CR with the design gate's records, cycle 1 and (unless told not to) cycle 2. */
export function gateSnapshot(over: Partial<CrSnapshot> = {}, cycles = 2): CrSnapshot {
  return snapshot({
    workflowDefinition: definition([designGate]),
    crActivityRecords: [...CYCLE_ONE, ...(cycles >= 2 ? CYCLE_TWO : [])],
    activities: [
      { activityType: PRODUCER, displayName: 'Solution Architect' },
      { activityType: L3, displayName: 'Design Review L3' },
      { activityType: SECURITY, displayName: 'Design Review — Security' },
    ],
    ...over,
  });
}
