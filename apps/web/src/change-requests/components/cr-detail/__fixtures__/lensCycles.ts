// A design gate at assurance level 3 that went round three times, written the way the workflow
// writes it (in-session-doer-validation 11.7; `shared-steps.ts` `runGateCycle`,
// `runValidators`, `answerQuestions`, the executor's `stepParametersOf`):
//
//   - the architect's FIRST run is the plain step before the gate loop: no cycle on it
//     (`runActivity` hands the executor no cycle). Its revise turns run under the NEXT cycle
//     (`state.currentCycle = cycle + 1`), so the design records read [unstamped, 2, 3];
//   - every validator call of round N is stamped N: the L3 review runs as a panel (two members
//     and the consolidator, `runPanel` — `site.cycle`), the concern lenses run single
//     (`callOne` — `state.currentCycle`), and every call of a round carries the round's
//     `assuranceLevel` and, when the round left a lens out, `skippedLenses`;
//   - a reviewer that asked questions gets one answer round per cycle: `answer_review_questions`
//     at cycle N, then the reviewer's re-run at cycle N naming the provisional record it
//     supersedes (`supersedesRecordId`) with the doer's answers (`reviewAnswers`). L3 never asks
//     here (CR-5: L3 delivered before the answer round, only the asking reviewers re-ran);
//   - cycle 1 leaves the cost lens out (the change named no spend); the revised design names
//     one, so cycle 2 asks it, and a lens asked once is asked in every later round
//     (`pickLenses` `lensesAsked`).
//
// Cycle 1: L3 and security send it back (security after its answer round), ops approves after
// its answer round. Cycle 2: security asks again and sends it back; ops and cost approve.
// Cycle 3: everyone approves.

import type { ObligationLedger } from '@rogo/api-schemas';

import {
  definition,
  gateStep,
  panelConsolidator,
  panelMember,
  record,
  snapshot,
} from '../../../../shared/lib/__fixtures__/snapshot';
import type { ActivityRecordRow, CrSnapshot } from '../../../lib/snapshotTypes';

export const PRODUCER = 'solution_architect';
export const L3 = 'design_review_l3';
export const SECURITY = 'design_review_security';
export const OPS = 'design_review_ops';
export const COST = 'design_review_cost';
export const ANSWERS = 'answer_review_questions';
export const LENSES = [SECURITY, OPS, COST] as const;

const OBLIGATION = 'check.harness-change#10';

// The list's digest is the obligations', not the answers': every revision of the design owes the
// same list, so every revision carries the same digest.
export const LEDGER: ObligationLedger = {
  digest: 'c0ffee00c0ffee00',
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
  ],
};

const SKIPPED_COST = [{ activityType: COST, reason: 'no new spend' }];

// What the round tells every call it makes, the executor's `cycle` merged in.
function told(cycle: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    parameters: {
      assuranceLevel: 3,
      ...(cycle === 1 && { skippedLenses: SKIPPED_COST }),
      ...extra,
      cycle,
    },
  };
}

function at(minute: number): string {
  return `2026-10-16T10:${String(minute).padStart(2, '0')}:00.000Z`;
}

function attestation(assessment: 'confirmed' | 'disputed', reason: string) {
  return {
    documentId: 'check.harness-change',
    obligationId: OBLIGATION,
    activityType: PRODUCER,
    assessment,
    reason,
  };
}

function review(
  verdict: 'approve' | 'revise',
  summary: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const assessment = verdict === 'approve' ? 'confirmed' : 'disputed';
  return {
    shape: 'structured',
    contractId: 'design_review@1',
    summary,
    payload: { verdict, revisionId: 1, comments: [], conditions: [], mustAnswer: [] },
    decision: verdict === 'approve' ? 'approved' : 'rejected',
    upstreamConformance: [attestation(assessment, summary)],
    attestedLedgers: { [PRODUCER]: LEDGER.digest },
    ...extra,
  };
}

function design(id: string, cycle: number | null, minute: number): ActivityRecordRow {
  return record({
    id,
    activityType: PRODUCER,
    inputData: cycle === null ? { execution: { agentId: 'agent-architect' } } : told(cycle),
    outputData: {
      shape: 'structured',
      summary: `Design, revision ${String(cycle ?? 1)}.`,
      obligationLedger: LEDGER,
      documentConformance: [
        { documentId: 'check.harness-change', status: 'holds', locator: 'design.md:10' },
      ],
    },
    startedAt: at(minute),
    completedAt: at(minute + 1),
  });
}

function lens(
  activityType: string,
  cycle: number,
  minute: number,
  verdict: 'approve' | 'revise',
  over: { id?: string; asks?: boolean; supersedes?: string } = {},
): ActivityRecordRow {
  const short = activityType.replace('design_review_', '');
  const id = over.id ?? `rec-${short}-c${String(cycle)}`;
  return record({
    id,
    activityType,
    inputData: told(
      cycle,
      over.supersedes === undefined
        ? {}
        : {
            supersedesRecordId: over.supersedes,
            reviewAnswers: [
              { questionId: 'q1', question: 'Where is the rollback?', text: 'Section Rollback.' },
            ],
          },
    ),
    outputData: review(
      verdict,
      `${short} cycle ${String(cycle)}${over.supersedes === undefined ? '' : ' re-run'}: ${verdict}.`,
      over.asks === true ? { questions: [{ id: 'q1', text: 'Where is the rollback?' }] } : {},
    ),
    startedAt: at(minute),
    completedAt: at(minute + 1),
  });
}

function l3Round(cycle: number, minute: number, verdict: 'approve' | 'revise') {
  const stamp = { startedAt: at(minute), completedAt: at(minute + 1) };
  const members = (['m1', 'm2'] as const).map((key) =>
    panelMember(key, cycle, {
      activityType: L3,
      inputData: {
        ...told(cycle),
        panel: { role: 'member', key },
        stepKey: `step-design-gate--${L3}~${key}/cycle-${String(cycle)}`,
        execution: { agentId: `agent-${key}`, family: key === 'm1' ? 'anthropic' : 'openai' },
      },
      outputData: review(verdict, `L3 ${key} cycle ${String(cycle)}: ${verdict}.`),
      ...stamp,
    }),
  );
  const consolidator = panelConsolidator(members, cycle, {
    activityType: L3,
    outputData: review(verdict, `L3 cycle ${String(cycle)}: ${verdict}.`),
    startedAt: at(minute + 2),
    completedAt: at(minute + 3),
  });
  const consolidatorInput = consolidator.inputData ?? {};
  return {
    members,
    consolidator: {
      ...consolidator,
      inputData: { ...consolidatorInput, ...told(cycle) },
    },
  };
}

function answers(cycle: number, minute: number): ActivityRecordRow {
  return record({
    id: `rec-answers-c${String(cycle)}`,
    activityType: ANSWERS,
    inputData: told(cycle, { doerActivityType: PRODUCER, reviewQuestions: [] }),
    outputData: { shape: 'structured', payload: { answers: [] } },
    startedAt: at(minute),
    completedAt: at(minute + 1),
  });
}

const l3c1 = l3Round(1, 3, 'revise');
const l3c2 = l3Round(2, 13, 'revise');
const l3c3 = l3Round(3, 23, 'approve');

/** Every record of the CR, in creation order — the order the snapshot lists them in. */
export const LENS_GATE_RECORDS: readonly ActivityRecordRow[] = [
  record({ id: 'rec-triage', activityType: 'design_triage', startedAt: at(0), completedAt: at(0) }),
  design('rec-design-1', null, 1),
  // Cycle 1: the round's calls in parallel, the consolidator after its members.
  ...l3c1.members,
  lens(SECURITY, 1, 3, 'approve', { id: 'rec-security-c1-provisional', asks: true }),
  lens(OPS, 1, 3, 'approve', { id: 'rec-ops-c1-provisional', asks: true }),
  l3c1.consolidator,
  answers(1, 6),
  lens(SECURITY, 1, 8, 'revise', { supersedes: 'rec-security-c1-provisional' }),
  lens(OPS, 1, 8, 'approve', { supersedes: 'rec-ops-c1-provisional' }),
  // The revise turn, filed under the next cycle.
  design('rec-design-2', 2, 10),
  // Cycle 2: cost asked now — the revised design names spend.
  ...l3c2.members,
  lens(SECURITY, 2, 13, 'approve', { id: 'rec-security-c2-provisional', asks: true }),
  lens(OPS, 2, 13, 'approve'),
  lens(COST, 2, 13, 'approve'),
  l3c2.consolidator,
  answers(2, 16),
  lens(SECURITY, 2, 18, 'revise', { supersedes: 'rec-security-c2-provisional' }),
  design('rec-design-3', 3, 20),
  // Cycle 3: everyone approves.
  ...l3c3.members,
  lens(SECURITY, 3, 23, 'approve'),
  lens(OPS, 3, 23, 'approve'),
  lens(COST, 3, 23, 'approve'),
  l3c3.consolidator,
];

/** The CR at level 3, with the design gate as the default step table names it. */
export function lensGateSnapshot(
  records: readonly ActivityRecordRow[] = LENS_GATE_RECORDS,
): CrSnapshot {
  return snapshot({
    activities: [
      { activityType: PRODUCER, displayName: 'Solution Architect' },
      { activityType: L3, displayName: 'Design Review L3' },
      { activityType: SECURITY, displayName: 'Design Review — Security' },
      { activityType: OPS, displayName: 'Design Review — Ops' },
      { activityType: COST, displayName: 'Design Review — Cost' },
    ],
    workflowDefinition: definition([
      {
        id: 'step-design',
        stepIndex: 0,
        nextStepIndex: 1,
        kind: 'activity',
        activityType: PRODUCER,
        config: {},
      },
      gateStep({
        id: 'step-design-gate',
        stepIndex: 1,
        config: {
          producerActivityType: PRODUCER,
          // The union of the levels, as the api's config schema derives it.
          validatorActivityTypes: ['design_review_l1', 'design_review_l2', SECURITY, OPS, COST, L3],
          validatorsByLevel: {
            '1': ['design_review_l1'],
            '2': ['design_review_l2', SECURITY, OPS, COST],
            '3': [L3, SECURITY, OPS, COST],
          },
          maxCycles: 3,
          approvalPolicy: 'all',
          onBlock: 'notify_human',
        },
      }),
    ]),
    crActivityRecords: [...records],
  });
}
