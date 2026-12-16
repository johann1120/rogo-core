// Compatibility fixture materializer. Production never infers progress from records.
// Tests may supply `projection` explicitly to exercise conflicting evidence.
import type { CrState, CrStateGate, CrStateStep } from '@rogo/api-schemas';
import { deriveStepStatus } from '@/change-requests/components/WorkflowDiagram/deriveStepStatus';
import { cycleOf } from '@/change-requests/lib/gateValidators';
import { stepRecords } from '@/change-requests/lib/panel';
import type { CrSnapshot, WorkflowStepRow } from '@/change-requests/lib/snapshotTypes';

type FixtureSnapshot = Omit<CrSnapshot, 'projection'>;
export function fixtureProjection(snapshot: FixtureSnapshot): CrSnapshot['projection'] {
  const cr = snapshot.changeRequest;
  const state: CrState = {
    crId: cr.id,
    schemaVersion: 1,
    generation: 0,
    executionEpoch: 0,
    seq: 1,
    correlationId: 'fixture',
    definitionHash: null,
    lifecycle: { kind: 'active' },
    position: {
      crStepKey: null,
      crStepIndex: -1,
      phaseId: null,
      phaseIndex: -1,
      phaseStepKey: null,
      phaseStepIndex: -1,
      activityType: null,
      cycle: 0,
      gateAt: null,
    },
    steps: {},
    gates: {},
    phases: snapshot.phases.map(({ phase }) => ({
      id: phase.id,
      number: phase.phaseNumber,
      name: phase.phaseName,
      description: phase.description,
      status: phase.status,
    })),
    panels: {},
    counters: {},
    park: null,
    inputs: [],
    rejected: [],
    control: {
      paused: cr.status === 'paused',
      pausedSince: cr.status === 'paused' ? cr.updatedAt : null,
      stop: { at: null, passed: false, epoch: 0, releaseRef: null },
    },
    delivery: { pr: null, closeRecordRef: null, mergeRecordRef: null },
  };
  setLifecycle(state, snapshot);
  for (const step of snapshot.workflowDefinition.steps)
    addStep(state, snapshot, step, null, snapshot.crActivityRecords);
  for (const phase of snapshot.phases)
    for (const step of snapshot.phaseWorkflowDefinition.steps)
      addStep(state, snapshot, step, phase.phase.id, phase.activityRecords);
  setPosition(state, snapshot);
  setWaitAndDelivery(state, snapshot);
  return { state, generation: state.generation, seq: state.seq, updatedAt: cr.updatedAt };
}

function setLifecycle(state: CrState, snapshot: FixtureSnapshot) {
  const cr = snapshot.changeRequest;
  if (
    cr.status === 'draft' &&
    snapshot.crActivityRecords.length === 0 &&
    snapshot.phases.every((p) => p.activityRecords.length === 0) &&
    snapshot.openTickets.length === 0
  )
    state.lifecycle = { kind: 'draft' };
  if (cr.status === 'completed' || cr.status === 'failed' || cr.status === 'cancelled')
    state.lifecycle = {
      kind: 'terminal',
      outcome: cr.status,
      at: cr.updatedAt,
      evidenceRefs: [],
      retiredParkRef: null,
    };
}
function addStep(
  state: CrState,
  snapshot: FixtureSnapshot,
  step: WorkflowStepRow,
  phaseId: string | null,
  records: CrSnapshot['crActivityRecords'],
) {
  if (step.kind === 'branch') return;
  const key = phaseId === null ? `cr/${step.id}` : `phase:${phaseId}/${step.id}`;
  const types = stepTypes(step);
  const relevant = stepRecords(records).filter((r) => types.includes(r.activityType));
  const waiting = new Set(
    snapshot.openTickets.filter((t) => t.phaseId === phaseId).map((t) => t.activityType),
  );
  const visual = deriveStepStatus(
    step,
    records,
    snapshot.phases.map((p) => p.phase),
    waiting,
  );
  let status = fixtureStatus(visual);
  if (
    step.kind === 'child_workflow' &&
    step.config.workflowKind === 'request_intake' &&
    relevant.length > 0
  )
    status = relevant.at(-1)?.status === 'success' ? 'success' : 'running';
  const cycle = Math.max(0, ...relevant.map((r) => cycleOf(r) ?? 0));
  Object.assign(state.steps, {
    [key]: {
      stepIndex: step.stepIndex,
      kind: step.kind,
      statusOnEntry: phaseId === null ? snapshot.changeRequest.status : 'implementation',
      activityType: stepTypes(step)[0] ?? null,
      status,
      cycle,
      recordIds: relevant.map((r) => r.id),
    },
  });
  if (step.kind === 'gate_cycle' && cycle > 0)
    addGate(state, snapshot, step, phaseId, relevant, cycle, key, visual, status);
}

function addGate(
  state: CrState,
  snapshot: FixtureSnapshot,
  step: Extract<WorkflowStepRow, { kind: 'gate_cycle' }>,
  phaseId: string | null,
  relevant: CrSnapshot['crActivityRecords'],
  cycle: number,
  key: string,
  visual: ReturnType<typeof deriveStepStatus>,
  status: CrStateStep['status'],
) {
  const budget = snapshot.gateBudgets.find((entry) => entry.stepKey === key);
  const exhausted =
    budget?.exhaustedBudget != null ||
    snapshot.gateExhaustions.some(
      (entry) => entry.producer === step.config.producerActivityType && entry.phaseId === phaseId,
    );
  const overridden = snapshot.gateOverrides.some(
    (entry) => entry.producer === step.config.producerActivityType && entry.phaseId === phaseId,
  );
  const rejected = relevant.some(
    (entry) =>
      cycleOf(entry) === cycle &&
      (entry.outputData?.['decision'] === 'rejected' ||
        entry.outputData?.['decision'] === 'revise'),
  );
  Object.assign(state.gates, {
    [key]: {
      cycle,
      at: fixtureGateAt(exhausted, visual === 'success', rejected || status === 'blocked'),
      reviewRounds: budget?.reviewRounds ?? cycle,
      checkFailures: budget?.checkFailures ?? 0,
      roundAllowance: budget?.roundAllowance ?? step.config.maxCycles,
      baseRoundAllowance: budget?.baseRoundAllowance ?? step.config.maxCycles,
      checkAllowance: budget?.checkAllowance ?? 5,
      exhaustedBudget: exhausted ? (budget?.exhaustedBudget ?? 'review') : null,
      exhaustedResumeAt: exhausted ? (budget?.exhaustedResumeAt ?? 'revise') : null,
      decisions: {},
      recordIds: relevant.map((r) => r.id),
      accumulatedRecordIds: [],
      reviseRecordIds: [],
      failedListRef: null,
      escalationPublished: false,
      mustFixOutstanding: false,
      noVerdictRef: null,
      producerPanelSeats: [],
      outcome: fixtureGateOutcome(overridden, exhausted, visual === 'success'),
      overrideRef: null,
    },
  });
}

function fixtureGateAt(exhausted: boolean, passed: boolean, rejected: boolean): CrStateGate['at'] {
  if (exhausted) return 'exhausted';
  if (passed) return 'done';
  return rejected ? 'revise' : 'validators';
}
function fixtureGateOutcome(
  overridden: boolean,
  exhausted: boolean,
  passed: boolean,
): CrStateGate['outcome'] {
  if (overridden) return 'overridden';
  if (exhausted) return 'exhausted';
  return passed ? 'passed' : 'open';
}

function setPosition(state: CrState, snapshot: FixtureSnapshot) {
  const all = stepRecords([
    ...snapshot.crActivityRecords,
    ...snapshot.phases.flatMap((p) => p.activityRecords),
  ]).toSorted((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''));
  const ticket = snapshot.openTickets[0];
  const latest =
    all.findLast((r) => r.status === 'in_progress' || r.status === 'running') ?? all.at(-1);
  const activity = ticket?.activityType ?? latest?.activityType ?? null;
  const phaseId = ticket?.phaseId ?? latest?.phaseId ?? null;
  const steps =
    phaseId === null ? snapshot.workflowDefinition.steps : snapshot.phaseWorkflowDefinition.steps;
  const owner = findOwner(steps, activity) ?? fixtureTicketStep(ticket);
  const child = snapshot.workflowDefinition.steps.find(
    (s) => s.kind === 'child_workflow' && s.config.workflowKind === 'phase',
  );
  ensureTicketStep(state, owner, ticket, phaseId);
  if (owner !== undefined) {
    const enclosing = child === undefined ? null : `cr/${child.id}`;
    state.position = {
      crStepKey: phaseId === null ? `cr/${owner.id}` : enclosing,
      crStepIndex: phaseId === null ? owner.stepIndex : (child?.stepIndex ?? -1),
      phaseId,
      phaseIndex: state.phases.findIndex((p) => p.id === phaseId),
      phaseStepKey: phaseId === null ? null : `phase:${phaseId}/${owner.id}`,
      phaseStepIndex: phaseId === null ? -1 : owner.stepIndex,
      activityType: activity,
      cycle: fixtureCycle(latest),
      gateAt: owner.kind === 'gate_cycle' ? 'validators' : null,
    };
    setPark(state, snapshot, ticket, latest);
  }
}

function setWaitAndDelivery(state: CrState, snapshot: FixtureSnapshot) {
  if (state.position.phaseIndex < 0 && state.phases.length > 0)
    state.position.phaseIndex = Math.max(
      0,
      state.phases.findIndex((p) => p.status !== 'completed'),
    );
  if (snapshot.previewWait != null) {
    const preview = snapshot.workflowDefinition.steps.find(
      (s) => s.kind === 'activity' && s.activityType === 'preview_deploy',
    );
    if (preview !== undefined) {
      const key = `cr/${preview.id}`;
      state.park = {
        id: 'fixture-preview',
        kind: 'preview_wait',
        cause: { kind: 'infrastructure', code: 'preview' },
        reasonRef: null,
        stepKey: key,
        cycle: 1,
        recordIds: [],
        since: snapshot.previewWait.since,
        allowedInputs: ['preview_available'],
        sourceRef: null,
      };
    }
  }
  const closer = snapshot.crActivityRecords.findLast((r) => r.activityType === 'cr_closer');
  if (closer !== undefined) {
    state.delivery.closeRecordRef = { kind: 'activity_record', id: closer.id };
    const url = closer.outputData?.['prUrl'];
    if (typeof url === 'string') state.delivery.pr = { url, number: null };
  }
}

function stepTypes(step: WorkflowStepRow): string[] {
  if (step.kind === 'activity') return [step.activityType];
  if (step.kind === 'gate_cycle')
    return [...step.config.validatorActivityTypes, step.config.producerActivityType];
  return ['request_intake'];
}
function fixtureStatus(visual: ReturnType<typeof deriveStepStatus>): CrStateStep['status'] {
  switch (visual) {
    case 'active': {
      return 'running';
    }
    case 'invalid':
    case 'stepped_in': {
      return 'blocked';
    }
    case 'queued': {
      return 'waiting';
    }
    default: {
      return visual;
    }
  }
}
function fixtureParkKind(
  ticket: CrSnapshot['openTickets'][number] | undefined,
): NonNullable<CrState['park']>['kind'] {
  if (ticket === undefined) return 'error';
  return ticket.kind === 'ask' ? 'ask_wait' : 'verdict_wait';
}

function findOwner(steps: WorkflowStepRow[], activity: string | null) {
  return (
    steps.find((s) => s.kind === 'activity' && s.activityType === activity) ??
    steps.find(
      (s) =>
        s.kind === 'gate_cycle' &&
        (s.config.validatorActivityTypes.includes(activity ?? '') ||
          s.config.producerActivityType === activity),
    ) ??
    steps.find(
      (s) =>
        s.kind === 'child_workflow' &&
        s.config.workflowKind === 'request_intake' &&
        activity === 'request_intake',
    )
  );
}
function setPark(
  state: CrState,
  snapshot: FixtureSnapshot,
  ticket: CrSnapshot['openTickets'][number] | undefined,
  latest: CrSnapshot['crActivityRecords'][number] | undefined,
) {
  const cr = snapshot.changeRequest;
  const key = state.position.phaseStepKey ?? state.position.crStepKey;
  if (
    key !== null &&
    (ticket !== undefined || ['failed', 'blocked', 'stepped_in'].includes(latest?.status ?? ''))
  ) {
    state.park = {
      id: 'fixture-park',
      kind: fixtureParkKind(ticket),
      cause: { kind: 'work', code: 'fixture' },
      reasonRef: null,
      stepKey: key,
      cycle: state.position.cycle,
      recordIds: latest === undefined ? [] : [latest.id],
      since: cr.updatedAt,
      allowedInputs: ['resume'],
      sourceRef: ticket === undefined ? null : { kind: 'ticket', id: ticket.id },
    };
  }
}

function fixtureCycle(record: CrSnapshot['crActivityRecords'][number] | undefined): number {
  return record === undefined ? 1 : Math.max(1, cycleOf(record) ?? 1);
}

function fixtureTicketStep(
  ticket: CrSnapshot['openTickets'][number] | undefined,
): WorkflowStepRow | undefined {
  if (ticket === undefined) return undefined;
  return {
    id: 'fixture-current',
    stepIndex: 0,
    nextStepIndex: null,
    kind: 'activity',
    activityType: ticket.activityType,
    config: {},
  };
}

function ensureTicketStep(
  state: CrState,
  owner: WorkflowStepRow | undefined,
  ticket: CrSnapshot['openTickets'][number] | undefined,
  phaseId: string | null,
) {
  if (owner !== undefined && ticket !== undefined) {
    const key = phaseId === null ? `cr/${owner.id}` : `phase:${phaseId}/${owner.id}`;
    if (!Object.keys(state.steps).includes(key))
      Object.assign(state.steps, {
        [key]: {
          stepIndex: owner.stepIndex,
          kind: owner.kind,
          statusOnEntry: 'design',
          activityType: ticket.activityType,
          status: 'waiting',
          cycle: 1,
          recordIds: [],
        },
      });
  }
}
