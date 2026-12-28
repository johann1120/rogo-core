import { ref, round, run, runStep } from '@/shared/lib/__fixtures__/runTree';
import {
  activityStep,
  childStep,
  definition,
  gateStep,
  phase,
  record,
  resolvedAgent,
  snapshot,
} from '@/shared/lib/__fixtures__/snapshot';
import type { ActivityRecordRow, CrSnapshot } from '../../../../lib/snapshotTypes';
import { phaseStepNodeId } from '../../../WorkflowGraph/stepMeta';
import { FLOW } from './reviewAndFix';

export const DEVELOPER = 'developer';
export const CODE_REVIEW = 'code_review_l1';
export const VERIFICATION = 'local_verification';
export const PHASE_ID = 'phase-1';

export const DEVELOPER_STEP = activityStep({ id: 'p1', stepIndex: 1, activityType: DEVELOPER });
export const CODE_GATE = gateStep({
  id: 'p2',
  stepIndex: 2,
  config: {
    producerActivityType: DEVELOPER,
    validatorActivityTypes: [VERIFICATION, CODE_REVIEW],
    maxCycles: 3,
    approvalPolicy: 'all',
    onBlock: 'notify_human',
  },
});
export const DEVELOPER_NODE = phaseStepNodeId(PHASE_ID, DEVELOPER_STEP.id);
export const GATE_NODE = phaseStepNodeId(PHASE_ID, CODE_GATE.id);

const FILES = [
  {
    filePath: 'src/retry.ts',
    operation: 'create',
    isTest: false,
    summary: ['Retries a failed fetch.'],
  },
  {
    filePath: 'src/retry.spec.ts',
    operation: 'create',
    isTest: true,
    summary: ['Covers the retry.'],
  },
];

export const FIX_SUMMARY = [
  'The retry gave up after one failure. It now tries three times.',
  'A spec covers the third try.',
];

function output(contractId: string, payload: Record<string, unknown>, more?: object) {
  return { shape: 'structured', contractId, documents: [], payload, ...more };
}

function at(cycle: number, more?: object) {
  return { parameters: { assuranceLevel: 1, cycle }, ...more };
}

function placed(turn: number, over: Partial<NonNullable<ActivityRecordRow['reviewTurn']>>) {
  return {
    flow: FLOW,
    turn,
    role: 'review' as const,
    producer: DEVELOPER,
    reviewer: CODE_REVIEW,
    outcome: null,
    revisionOf: null,
    evidence: null,
    ...over,
  };
}

export const developed = record({
  id: 'dev-1',
  phaseId: PHASE_ID,
  activityType: DEVELOPER,
  agentId: 'agent-developer',
  inputData: at(1),
  outputData: output(
    'developer@1',
    { summary: ['Adds a retry to the fetch client.'], fileChanges: FILES, steps: [] },
    { summary: '2 file(s) changed, 1 test file(s)' },
  ),
  startedAt: '2026-01-01T00:00:00Z',
  completedAt: '2026-01-01T00:01:00Z',
});

export function verified(cycle: number, ok = true, id = `verify-${String(cycle)}`) {
  return record({
    id,
    phaseId: PHASE_ID,
    activityType: VERIFICATION,
    inputData: at(cycle),
    outputData: {
      decision: ok ? 'approved' : 'rejected',
      checks: [{ name: 'check:quick', ok }],
    },
    startedAt: `2026-01-01T00:0${String(cycle * 3 - 1)}:00Z`,
    completedAt: `2026-01-01T00:0${String(cycle * 3 - 1)}:30Z`,
  });
}

export function fixingReview(over?: Partial<ActivityRecordRow>): ActivityRecordRow {
  return record({
    id: 'code-review-1',
    phaseId: PHASE_ID,
    activityType: CODE_REVIEW,
    agentId: 'agent-reviewer',
    inputData: at(1, { reviewed: { recordId: 'dev-1' } }),
    outputData: output(
      'code_review@1',
      { summary: FIX_SUMMARY, fileChanges: FILES, steps: [] },
      {
        summary: 'Revised for independent review',
        reviewAndDo: true,
        validationRecord: {
          version: 1,
          activityRecordId: 'code-review-1',
          judge: { rounds: [], results: [], replies: [] },
          readyCheck: [],
          droppedFollowUps: [],
          repoChecks: [
            {
              judgeRound: 1,
              at: '2026-01-01T00:03:00Z',
              seconds: 40,
              skipped: false,
              outcome: 'failed',
            },
            {
              judgeRound: 2,
              at: '2026-01-01T00:03:30Z',
              seconds: 41,
              skipped: false,
              outcome: 'passed',
            },
          ],
        },
      },
    ),
    reviewTurn: placed(1, { outcome: 'revised' }),
    startedAt: '2026-01-01T00:02:40Z',
    completedAt: '2026-01-01T00:04:00Z',
    ...over,
  });
}

export function publishedFix(over?: Partial<ActivityRecordRow>): ActivityRecordRow {
  return record({
    id: 'dev-2',
    phaseId: PHASE_ID,
    activityType: DEVELOPER,
    agentId: 'agent-reviewer',
    inputData: at(2),
    outputData: output(
      'developer@1',
      { summary: FIX_SUMMARY, fileChanges: FILES, steps: [] },
      {
        summary: '2 file(s) changed, 1 test file(s)',
        run: {
          degraded: false,
          validationRecord: {
            version: 1,
            activityRecordId: 'dev-2',
            judge: { rounds: [], results: [], replies: [] },
            readyCheck: [],
            droppedFollowUps: [],
            repoChecks: [
              {
                judgeRound: 1,
                at: '2026-01-01T00:04:20Z',
                seconds: 0,
                skipped: false,
                outcome: 'unavailable',
              },
            ],
            completionUnavailable: [
              {
                checkId: 'developer.repo-checks-pass',
                reason: 'the sandbox did not start',
                disposition: 'execution_unavailable',
                trigger: 'end_turn',
                at: '2026-01-01T00:04:20Z',
              },
            ],
          },
        },
      },
    ),
    reviewTurn: placed(1, { role: 'publish', revisionOf: 'code-review-1' }),
    session: null,
    startedAt: '2026-01-01T00:04:10Z',
    completedAt: '2026-01-01T00:04:20Z',
    ...over,
  });
}

export function independentApproval(over?: Partial<ActivityRecordRow>): ActivityRecordRow {
  return record({
    id: 'code-review-2',
    phaseId: PHASE_ID,
    activityType: CODE_REVIEW,
    agentId: 'agent-developer',
    inputData: at(2, { reviewed: { recordId: 'dev-2' } }),
    outputData: output(
      'code_review@1',
      {
        verdict: 'approve',
        summary: ['The retry holds.'],
        findings: [],
      },
      { summary: 'approve', decision: 'approved' },
    ),
    reviewTurn: placed(2, { outcome: 'approved' }),
    startedAt: '2026-01-01T00:06:00Z',
    completedAt: '2026-01-01T00:07:00Z',
    ...over,
  });
}

export function handoffReview(over?: Partial<ActivityRecordRow>): ActivityRecordRow {
  return record({
    id: 'handoff-review',
    phaseId: PHASE_ID,
    activityType: CODE_REVIEW,
    agentId: 'agent-reviewer',
    inputData: at(1),
    outputData: output(
      'code_review@1',
      {
        verdict: 'revise',
        summary: ['The retry gives up too early.'],
        findings: [
          {
            id: 'f1',
            file: 'src/retry.ts',
            line: 4,
            quote: 'return once(fetch);',
            finding: ['It tries once.'],
            category: 'correctness',
            severity: 'blocking',
            verification: 'static_confirmed',
          },
        ],
      },
      { summary: 'revise', decision: 'rejected' },
    ),
    startedAt: '2026-01-01T00:02:40Z',
    completedAt: '2026-01-01T00:04:00Z',
    ...over,
  });
}

export function unplaced(of: ActivityRecordRow): ActivityRecordRow {
  const { reviewTurn, ...rest } = of;
  return reviewTurn === undefined ? of : rest;
}

export const CODE_AGENTS = [
  { id: 'agent-developer', name: 'Developer' },
  { id: 'agent-reviewer', name: 'Code reviewer' },
];

export function phaseSnapshot(
  rounds: readonly (readonly ActivityRecordRow[])[],
  over?: Partial<CrSnapshot>,
): CrSnapshot {
  const all = [developed, ...rounds.flat()];
  const step = runStep(
    CODE_GATE.id,
    rounds.map((records, i) =>
      round(`code-r${String(i + 1)}`, i + 1, records, {
        gateCycle: i + 1,
        phaseId: PHASE_ID,
        records: records.map((r) => ref(r)),
      }),
    ),
    { kind: 'gate_cycle', stepIndex: 2 },
  );
  const phaseStep = runStep(
    'phase-1',
    [
      round('phase-r1', 1, [], {
        phaseId: PHASE_ID,
        childSteps: [
          runStep(DEVELOPER_STEP.id, [round('dev-r1', 1, [developed], { phaseId: PHASE_ID })], {
            stepIndex: 1,
          }),
          step,
        ],
      }),
    ],
    { kind: 'phase', phaseNumber: 1 },
  );
  return snapshot({
    workflowDefinition: definition([childStep({ id: 's1' })]),
    phaseWorkflowDefinition: definition([DEVELOPER_STEP, CODE_GATE]),
    phases: [{ phase: phase({ id: PHASE_ID, status: 'in_progress' }), activityRecords: all }],
    resolvedAgents: [
      resolvedAgent({
        activityType: DEVELOPER,
        agentId: 'agent-developer',
        agentName: 'Developer',
      }),
      resolvedAgent({
        activityType: CODE_REVIEW,
        agentId: 'agent-reviewer',
        agentName: 'Code reviewer',
      }),
    ],
    currentRunId: 'run-1',
    runs: [
      run(
        'run-1',
        1,
        [
          runStep('s1', [round('impl-r1', 1, [], { childSteps: [phaseStep] })], {
            kind: 'child_workflow',
          }),
        ],
        { current: true },
      ),
    ],
    ...over,
  });
}

export function codeFixSnapshot(
  records: { readonly second?: ActivityRecordRow | null; readonly published?: boolean } = {},
): CrSnapshot {
  const first = [verified(1), fixingReview()];
  if (records.published === false) return phaseSnapshot([first]);
  const second = records.second === undefined ? independentApproval() : records.second;
  return phaseSnapshot([
    first,
    [publishedFix(), verified(2), ...(second === null ? [] : [second])],
  ]);
}

export function unreviewedSnapshot(
  status: 'in_progress' | 'success',
  flow: string | null = FLOW,
): CrSnapshot {
  const running = record({
    ...developed,
    status,
    ...(status === 'in_progress' && { outputData: null, completedAt: null }),
  });
  const gate = gateStep({
    ...CODE_GATE,
    config: {
      ...CODE_GATE.config,
      validatorRoles: { [CODE_REVIEW]: 'reviewer', [VERIFICATION]: 'local_check' },
      ...(flow !== null && { doerFlow: { name: flow } }),
    },
  });
  return phaseSnapshot([], {
    phaseWorkflowDefinition: definition([DEVELOPER_STEP, gate]),
    phases: [{ phase: phase({ id: PHASE_ID, status: 'in_progress' }), activityRecords: [running] }],
  });
}

export function handoffSnapshot(): CrSnapshot {
  const again = record({
    ...developed,
    id: 'dev-handoff-2',
    inputData: at(2),
    startedAt: '2026-01-01T00:04:10Z',
    completedAt: '2026-01-01T00:04:20Z',
  });
  return phaseSnapshot([
    [verified(1), handoffReview()],
    [again, verified(2), unplaced(independentApproval())],
  ]);
}
