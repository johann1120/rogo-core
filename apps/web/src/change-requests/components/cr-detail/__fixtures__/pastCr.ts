import { fixtureProjection } from '@/shared/lib/__fixtures__/cr-state';
// A past CR, pinned (obligation-list-review-and-scoped-revision 5.7, 5.9): the records the old
// review flow wrote, as it wrote them, so the CR page keeps reading a CR from before the flow was
// removed. Nothing here may be "updated" to a newer shape — it is history.
//
//   - The design gate is `lensCycles.ts`'s: L3 as a panel (two members and the consolidator),
//     three concern lenses with a round that left one out (`skippedLenses`), and two questions
//     rounds — `answer_review_questions` records, provisional verdicts and the re-runs naming
//     them (`supersedesRecordId`).
//   - On it, the review threads as the records carried them: the security lens's must-fix on
//     the obligation opening `T1` in cycle 1, the doer's `replies` on its revision, the lens's
//     `closes` in cycle 2. The `review_threads` rows the server folded from them are not part of
//     the snapshot; the page no longer reads them.
//   - Phase 1's code-review gate went round twice, the refuter (`refutation@1`) in its first
//     round between the L3 review and the developer's revision.
//   - Its review follow-ups, as the work item proposals API returns them: the security lens's
//     (pending) and the ops lens's (declined) at the design gate, code L3's at the phase gate
//     (accepted and filed as TD-12), and a bot's proposal on the same CR that is no follow-up.

import type { WorkItemProposalWire } from '@rogo/api-schemas';

import { definition, gateStep, phase, record } from '../../../../shared/lib/__fixtures__/snapshot';
import type { ActivityRecordRow, CrSnapshot } from '../../../lib/snapshotTypes';
import { LENS_GATE_RECORDS, lensGateSnapshot } from './lensCycles';

export const OBLIGATION = 'check.harness-change#10';
export const PHASE_ID = 'phase-past-1';
export const DEVELOPER = 'developer';
export const CODE_L3 = 'code_review_l3';
export const REFUTATION = 'refutation';
export const REFUTATION_ID = 'rec-refutation-c1';
export const THREAD_COMMENT = 'The rollback re-adds the compose service.';
export const REFUTED_REASON = 'The retry loop is bounded by MAX_ATTEMPTS at line 12.';

// What each record of the design gate carried of the thread protocol, by record id.
const THREAD_FIELDS = new Map<string, Record<string, unknown>>([
  // Cycle 1: the security lens's re-run opens T1 on the obligation.
  [
    'rec-security-c1',
    {
      comments: [
        {
          id: 'c1',
          doc: 'design/design.md',
          sectionId: 'rollback',
          comment: [THREAD_COMMENT],
          kind: 'must_fix',
          obligationId: OBLIGATION,
          toHold: 'The rollback leaves docker-compose.yml untouched.',
        },
      ],
    },
  ],
  // The doer's revision replies to it.
  [
    'rec-design-2',
    {
      replies: [{ threadId: 'T1', kind: 'fixed', anchor: '#rollback' }],
      weakestPoints: [{ text: 'The rollback order.', obligationIds: [OBLIGATION] }],
    },
  ],
  // Cycle 2: the lens closes it, and continues it on its re-run.
  [
    'rec-security-c2-provisional',
    { closes: [{ threadId: 'T1', outcome: 'still_open', why: 'The section still names it.' }] },
  ],
  [
    'rec-security-c2',
    {
      comments: [
        {
          id: 'c1',
          doc: 'design/design.md',
          sectionId: 'rollback',
          comment: [THREAD_COMMENT],
          kind: 'must_fix',
          obligationId: OBLIGATION,
          threadId: 'T1',
          toHold: 'The rollback leaves docker-compose.yml untouched.',
        },
      ],
    },
  ],
  // The doer disagrees on its last revision; cycle 3 resolves it.
  [
    'rec-design-3',
    {
      replies: [
        { threadId: 'T1', kind: 'disagree', reason: 'The rollback only stops the service.' },
      ],
    },
  ],
  [
    'rec-security-c3',
    { closes: [{ threadId: 'T1', outcome: 'resolved', why: 'Stopping is not adding.' }] },
  ],
]);

function withThreadFields(rec: ActivityRecordRow): ActivityRecordRow {
  const fields = THREAD_FIELDS.get(rec.id);
  if (fields === undefined) return rec;
  const output = rec.outputData ?? {};
  const payload = output['payload'];
  const base =
    typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {};
  return { ...rec, outputData: { ...output, payload: { ...base, ...fields } } };
}

/** The design gate's records, the thread protocol's fields on them. */
export const PAST_DESIGN_RECORDS: readonly ActivityRecordRow[] = LENS_GATE_RECORDS.map((rec) =>
  withThreadFields(rec),
);

function at(minute: number): string {
  return `2026-10-16T11:${String(minute).padStart(2, '0')}:00.000Z`;
}

function inPhase(over: Partial<ActivityRecordRow>, cycle: number | null): ActivityRecordRow {
  return record({
    phaseId: PHASE_ID,
    inputData: cycle === null ? {} : { parameters: { assuranceLevel: 3, cycle } },
    ...over,
  });
}

function codeReview(cycle: number, verdict: 'approve' | 'revise', minute: number) {
  return inPhase(
    {
      id: `rec-code-l3-c${String(cycle)}`,
      activityType: CODE_L3,
      outputData: {
        shape: 'structured',
        contractId: 'code_review@1',
        summary: `code L3 cycle ${String(cycle)}: ${verdict}.`,
        decision: verdict === 'approve' ? 'approved' : 'rejected',
        // As stored then: a string finding and summary, read as one fact each.
        payload: {
          verdict,
          summary: `code L3 cycle ${String(cycle)}: ${verdict}.`,
          findings:
            verdict === 'approve'
              ? []
              : [
                  {
                    id: 'f1',
                    severity: 'blocking',
                    category: 'correctness',
                    file: 'src/retry.ts',
                    line: 12,
                    quote: 'while (true) { retry(); }',
                    finding: 'The retry loop is unbounded.',
                  },
                ],
          ...(cycle === 2 && {
            closes: [{ threadId: 'T1', outcome: 'resolved', why: 'Bounded now.' }],
          }),
        },
      },
      startedAt: at(minute),
      completedAt: at(minute + 1),
    },
    cycle,
  );
}

/** Phase 1's code-review gate: two rounds, the refuter in the first. */
export const PAST_PHASE_RECORDS: readonly ActivityRecordRow[] = [
  inPhase(
    {
      id: 'rec-developer-1',
      activityType: DEVELOPER,
      outputData: { shape: 'structured', summary: 'First implementation.' },
      startedAt: at(0),
      completedAt: at(1),
    },
    null,
  ),
  codeReview(1, 'revise', 2),
  inPhase(
    {
      id: REFUTATION_ID,
      activityType: REFUTATION,
      outputData: {
        shape: 'structured',
        contractId: 'refutation@1',
        summary: 'One finding refuted.',
        payload: {
          verdicts: [
            {
              findingId: 'f1',
              outcome: 'refuted',
              // A record from before `reason` became a list holds a string.
              reason: REFUTED_REASON,
              file: 'src/retry.ts',
              line: 12,
            },
          ],
        },
      },
      startedAt: at(4),
      completedAt: at(5),
    },
    1,
  ),
  inPhase(
    {
      id: 'rec-developer-2',
      activityType: DEVELOPER,
      outputData: {
        shape: 'structured',
        summary: 'Revision.',
        payload: { replies: [{ threadId: 'T1', kind: 'clarified', text: 'Already bounded.' }] },
      },
      startedAt: at(6),
      completedAt: at(7),
    },
    2,
  ),
  codeReview(2, 'approve', 8),
];

/** The past CR: the design gate at the CR's level, phase 1's code-review gate below it. */
export function pastCrSnapshot(): CrSnapshot {
  const base = lensGateSnapshot(PAST_DESIGN_RECORDS);
  const value = {
    ...base,
    activities: [
      ...base.activities,
      { activityType: DEVELOPER, displayName: 'Developer' },
      { activityType: CODE_L3, displayName: 'Code Review L3' },
      { activityType: REFUTATION, displayName: 'Refutation' },
    ],
    phaseWorkflowDefinition: definition([
      gateStep({
        id: 'step-code-gate',
        stepIndex: 0,
        config: {
          producerActivityType: DEVELOPER,
          validatorActivityTypes: [CODE_L3],
          maxCycles: 3,
          approvalPolicy: 'all',
          onBlock: 'notify_human',
        },
      }),
    ]),
    phases: [
      {
        phase: phase({ id: PHASE_ID, phaseNumber: 1, phaseName: 'Retry' }),
        activityRecords: [...PAST_PHASE_RECORDS],
      },
    ],
  };
  return { ...value, projection: fixtureProjection(value) };
}

const CR_ID = 'cr-1';
export const SECURITY_FOLLOW_UP = 'Rotate the deploy key on a schedule.';
export const OPS_FOLLOW_UP = 'Alert on a stuck rollback.';
export const CODE_FOLLOW_UP = 'Share the retry helper with the poller.';

function proposal(
  n: number,
  over: Partial<WorkItemProposalWire> & Pick<WorkItemProposalWire, 'key' | 'status'>,
  title: string,
): WorkItemProposalWire {
  const at = `2026-10-16T12:0${String(n)}:00.000Z`;
  return {
    id: `00000000-0000-4000-8000-0000000f000${String(n)}`,
    customerId: '00000000-0000-4000-8000-0000000c0001',
    kind: 'tech_debt',
    draft: { title, description: title },
    rationale: 'Raised in review as real but outside the change request.',
    changeRequestId: CR_ID,
    changeRequestRef: 'CR-1',
    proposer: {
      kind: 'system',
      id: '00000000-0000-4000-8000-000000000305',
      name: 'Review follow-ups',
    },
    proposedBy: null,
    decidedBy: null,
    decidedAt: null,
    note: null,
    projectId: null,
    workItemId: null,
    workItemRef: null,
    filingError: null,
    link: `http://web.test/work-item-proposals/00000000-0000-4000-8000-0000000f000${String(n)}`,
    createdAt: at,
    updatedAt: at,
    ...over,
  };
}

/** The CR's work item proposals, as `GET /api/work-item-proposals?changeRequestId=` returns them. */
export const PAST_FOLLOW_UPS: readonly WorkItemProposalWire[] = [
  proposal(
    1,
    {
      key: `review/${CR_ID}/step-design-gate/T2`,
      status: 'pending',
      proposedBy: 'design_review_security',
    },
    `Review follow-up: ${SECURITY_FOLLOW_UP}`,
  ),
  proposal(
    2,
    {
      key: `review/${CR_ID}/step-design-gate/c4`,
      status: 'declined',
      proposedBy: 'design_review_ops',
      decidedBy: 'operator',
      note: 'Covered by the runbook.',
    },
    `Review follow-up: ${OPS_FOLLOW_UP}`,
  ),
  proposal(
    3,
    {
      key: `review/${CR_ID}/phase-1--step-code-gate/f2`,
      status: 'accepted',
      proposedBy: CODE_L3,
      decidedBy: 'operator',
      workItemId: '00000000-0000-4000-8000-0000000e0012',
      workItemRef: 'TD-12',
    },
    `Review follow-up: ${CODE_FOLLOW_UP}`,
  ),
  // A bot's proposal on the same change request: not a review follow-up.
  proposal(
    4,
    {
      key: 'models/fast-tier-fallback',
      status: 'pending',
      proposedBy: 'design_review_security',
      proposer: { kind: 'system', id: '00000000-0000-4000-8000-000000000999', name: 'Model scout' },
    },
    'Fall back to the fast tier.',
  ),
];
