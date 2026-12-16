import { fixtureProjection } from './cr-state';
// Snapshot builders for the pure-logic specs. Kept as overridable factories
// rather than frozen literals so each case states only the field it is about
// — a spec that rebuilds a whole CrSnapshot to flip one status buries its own
// point.

import type {
  ActivityRecordRow,
  ChangeRequestRow,
  CrSnapshot,
  GateExhaustion,
  InteractiveTicketRow,
  PhaseRow,
  ResolvedAgentForActivity,
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../../change-requests/lib/snapshotTypes';

export function activityStep(over?: Partial<Extract<WorkflowStepRow, { kind: 'activity' }>>) {
  return {
    id: 'step-1',
    stepIndex: 0,
    nextStepIndex: null,
    kind: 'activity',
    activityType: 'design',
    config: {},
    ...over,
  } satisfies WorkflowStepRow;
}

export function gateStep(over?: Partial<Extract<WorkflowStepRow, { kind: 'gate_cycle' }>>) {
  return {
    id: 'step-gate',
    stepIndex: 1,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      producerActivityType: 'design',
      validatorActivityTypes: ['design_review'],
      maxCycles: 3,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
    },
    ...over,
  } satisfies WorkflowStepRow;
}

export function childStep(over?: Partial<Extract<WorkflowStepRow, { kind: 'child_workflow' }>>) {
  return {
    id: 'step-child',
    stepIndex: 2,
    nextStepIndex: null,
    kind: 'child_workflow',
    activityType: null,
    config: { workflowKind: 'phase' },
    ...over,
  } satisfies WorkflowStepRow;
}

export function branchStep(over?: Partial<Extract<WorkflowStepRow, { kind: 'branch' }>>) {
  return {
    id: 'step-branch',
    stepIndex: 3,
    nextStepIndex: null,
    kind: 'branch',
    activityType: null,
    config: { cases: [{ whenField: 'route', equals: 'skip', goto: 9 }], default: 5 },
    ...over,
  } satisfies WorkflowStepRow;
}

export function record(over?: Partial<ActivityRecordRow>): ActivityRecordRow {
  return {
    id: 'rec-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'design',
    agentId: null,
    status: 'success',
    attemptNumber: 1,
    inputData: null,
    outputData: null,
    errorMessage: null,
    startedAt: '2026-01-01T00:00:00Z',
    completedAt: '2026-01-01T00:01:00Z',
    ...over,
  };
}

// A panel member's run (review-panels 5.1): `inputData.panel = {role:
// 'member', key}`, its own `~m<k>` step folder, the cycle it ran in and the
// family it ran on. `over` wins, `inputData` included.
export function panelMember(
  key: string,
  cycle: number | null,
  over?: Partial<ActivityRecordRow>,
): ActivityRecordRow {
  const activityType = over?.activityType ?? 'design_review';
  return record({
    id: `rec-${activityType}-${key}-c${String(cycle ?? 0)}`,
    activityType,
    agentId: `agent-${key}`,
    inputData: {
      panel: { role: 'member', key },
      stepKey: `step-gate--${activityType}~${key}/cycle-${String(cycle ?? 1)}`,
      ...(cycle !== null && { parameters: { cycle } }),
      execution: { agentId: `agent-${key}`, family: key === 'm1' ? 'anthropic' : 'openai' },
    },
    ...over,
  });
}

// The consolidator's run: the step's own folder, the members it merged, and
// (on `outputData`) its disposition when `over` gives one.
export function panelConsolidator(
  members: readonly ActivityRecordRow[],
  cycle: number | null,
  over?: Partial<ActivityRecordRow>,
): ActivityRecordRow {
  const activityType = over?.activityType ?? 'design_review';
  return record({
    id: `rec-${activityType}-consolidator-c${String(cycle ?? 0)}`,
    activityType,
    agentId: 'agent-consolidator',
    inputData: {
      panel: {
        role: 'consolidator',
        keys: members.map((m) => (m.inputData?.['panel'] as { key: string }).key),
        memberRecordIds: members.map((m) => m.id),
        assignmentId: 'assignment-1',
        level: 2,
      },
      stepKey: `step-gate--${activityType}/cycle-${String(cycle ?? 1)}`,
      ...(cycle !== null && { parameters: { cycle } }),
      execution: { agentId: 'agent-consolidator', family: 'anthropic' },
    },
    ...over,
  });
}

export function resolvedAgent(over?: Partial<ResolvedAgentForActivity>): ResolvedAgentForActivity {
  return {
    activityType: 'design',
    agentId: 'agent-1',
    agentName: 'Agent One',
    scopeLevel: 'global',
    panelMemberIds: [],
    ...over,
  };
}

export function phase(over?: Partial<PhaseRow>): PhaseRow {
  return {
    id: 'phase-1',
    changeRequestId: 'cr-1',
    phaseNumber: 1,
    phaseName: 'Phase 1',
    status: 'completed',
    description: null,
    commitSha: null,
    ...over,
  };
}

export function ticket(over?: Partial<InteractiveTicketRow>): InteractiveTicketRow {
  return {
    id: 'ticket-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'request_intake',
    deliverableKind: 'verdict',
    activityRole: 'analyst',
    kind: 'auto_session',
    status: 'pending',
    crNumber: 1,
    branch: 'feature/cr-1-cr-1',
    priorComments: [],
    ...over,
  };
}

export function changeRequest(over?: Partial<ChangeRequestRow>): ChangeRequestRow {
  return {
    id: 'cr-1',
    repositoryId: 'repo-1',
    crNumber: 1,
    slug: 'cr-1',
    title: 'A request',
    description: null,
    status: 'draft',
    kind: null,
    targetBranch: 'main',
    featureBranchName: null,
    worktreePath: null,
    createdBy: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    revision: 0,
    ...over,
  };
}

export function definition(steps: WorkflowStepRow[]): WorkflowDefinitionRow {
  return {
    id: 'wf-1',
    name: 'default',
    kind: 'cr',
    version: 1,
    scopeLevel: 'global',
    scopeId: null,
    steps,
  };
}

export function gateBudget(
  over?: Partial<CrSnapshot['gateBudgets'][number]>,
): CrSnapshot['gateBudgets'][number] {
  const allowance = over?.roundAllowance ?? over?.maxCycles ?? 3;
  return {
    stepId: 'step-gate',
    stepKey: 'cr/step-gate',
    maxCycles: allowance,
    physicalCycle: 1,
    reviewRounds: 1,
    roundAllowance: allowance,
    baseRoundAllowance: allowance,
    checkFailures: 0,
    checkAllowance: 5,
    exhaustedBudget: null,
    exhaustedResumeAt: null,
    ...over,
  };
}

export function snapshot(over?: Partial<CrSnapshot>): CrSnapshot {
  const value = {
    activities: [],
    changeRequest: changeRequest(),
    workflowDefinition: definition([childStep({ config: { workflowKind: 'request_intake' } })]),
    phaseWorkflowDefinition: definition([]),
    phases: [],
    crActivityRecords: [],
    resolvedAgents: [],
    openTickets: [],
    health: null,
    gateExhaustions: [],
    parkedGate: null,
    gateOverrides: [],
    inFlight: { state: null, attention: null, since: null },
    gateBudgets: [],
    plan: null,
    previewWait: null,
    ...over,
  };
  return { ...value, projection: over?.projection ?? fixtureProjection(value) };
}

export function gateExhaustion(over?: Partial<GateExhaustion>): GateExhaustion {
  return {
    phaseId: null,
    producer: 'design',
    validators: ['design_review'],
    accumulated: ['[cycle 1][design_review] needs a rollback plan'],
    passed: true,
    mustFixOutstanding: false,
    occurredAt: '2026-01-01T00:02:00Z',
    ...over,
  };
}
