// Redo wire shapes for the specs (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a): a
// preview of what a redo of the release plan replaces, and a redo request as the history reads
// it. Overridable factories: each case states only the field it is about.

import type { RedoPreview, RedoRequestView, RedoStepsView } from '@rogo/api-schemas';

import {
  activityStep,
  changeRequest,
  childStep,
  definition,
  gateStep,
  phase,
  record,
  snapshot,
} from '../../../shared/lib/__fixtures__/snapshot';
import type { CrSnapshot } from '../../lib/snapshotTypes';

export function redoPreview(over?: Partial<RedoPreview>): RedoPreview {
  return {
    target: { scope: 'cr', stepIndex: 5, phaseId: null, label: 'Release Planner' },
    runsAgain: [
      { label: 'Release Planner', phases: [] },
      { label: 'Plan review', phases: [] },
      {
        label: 'The implementation',
        phases: ['Phase 1: Refund amounts and validation', 'Phase 2: The partial refund endpoint'],
      },
    ],
    documents: [
      { path: 'release-plan.md', step: 'Release Planner', writtenAt: '2026-09-28T16:05:00Z' },
      { path: 'phases/1/plan.md', step: 'Phase Planner', writtenAt: '2026-09-28T09:15:00Z' },
    ],
    verdicts: [{ step: 'Plan review', activityType: 'plan_review_l1', verdict: 'approved' }],
    tickets: [
      { id: 'ticket-9', step: 'Code review', activityType: 'code_review_l3', kind: 'user_session' },
    ],
    phases: [
      {
        phaseNumber: 1,
        name: 'Refund amounts and validation',
        status: 'completed',
        commitSha: '1f3a9c4aa',
        files: ['src/a.ts', 'src/b.ts'],
      },
      {
        phaseNumber: 2,
        name: 'The partial refund endpoint',
        status: 'in_progress',
        commitSha: null,
        files: ['src/c.ts'],
      },
    ],
    branch: {
      head: '9c41e07aa',
      startsOver: false,
      resetTo: '4b2d8e1aa',
      notReset: null,
      dropped: {
        count: 2,
        commits: [
          { sha: '9c41e07aa', subject: 'Code review, phase 2: instructions.md' },
          { sha: 'f4d0b81aa', subject: 'Release plan: release-plan.md' },
        ],
      },
      base: { branch: 'main', sha: 'e2f81c4aa', ahead: 4, clean: true, conflicts: [] },
    },
    spentUsd: 1.25,
    // The tokens and split behind it (tokens-and-cost-everywhere 5.2): charged on a key route.
    usage: {
      chargedUsd: 1.25,
      estimatedUsd: 0,
      records: 3,
      unpricedRecords: 0,
      lowerBound: null,
      running: false,
      tokens: { in: 41_000, cached: 30_000, out: 3200 },
      unknownCachedSessions: 0,
    },
    previewToken: 'token-1',
    ...over,
  };
}

export function redoRequest(over?: Partial<RedoRequestView>): RedoRequestView {
  return {
    id: 'redo-1',
    number: 1,
    label: 'Release Planner',
    phaseId: null,
    instructions: 'Take refund amounts in minor units.',
    updateBase: true,
    requestedBy: { kind: 'person', name: 'jana@ledgerly' },
    requestedAt: '2026-09-29T10:46:00Z',
    headBefore: '9c41e07aa',
    resetTo: '4b2d8e1aa',
    baseAfter: 'e2f81c4aa',
    conflict: null,
    phasesSupersededAt: '2026-09-29T10:46:30Z',
    appliedAt: '2026-09-29T10:47:00Z',
    outcome: 'applied',
    reason: null,
    replaces: redoPreview(),
    ...over,
  };
}

/**
 * A change request in its second phase: design and plan reviewed, phase 1 closed, phase 2's
 * developer and code review run.
 */
export function redoSnapshot(over?: Partial<CrSnapshot>): CrSnapshot {
  return snapshot({
    changeRequest: changeRequest({ status: 'implementation', crNumber: 5 }),
    activities: [
      { activityType: 'solution_architect', displayName: 'Solution Architect' },
      { activityType: 'release_planner', displayName: 'Release Planner' },
      { activityType: 'developer', displayName: 'Developer' },
    ],
    workflowDefinition: definition([
      activityStep({ id: 's2', stepIndex: 2, activityType: 'solution_architect' }),
      gateStep({
        id: 's3',
        stepIndex: 3,
        config: {
          statusOnEntry: 'design_review',
          producerActivityType: 'solution_architect',
          validatorActivityTypes: [],
          validatorsByLevel: { '1': ['design_review_l1'] },
          maxCycles: 3,
          approvalPolicy: 'all',
          onBlock: 'notify_human',
          label: 'Design review',
        },
      }),
      activityStep({ id: 's5', stepIndex: 5, activityType: 'release_planner' }),
      gateStep({
        id: 's6',
        stepIndex: 6,
        config: {
          statusOnEntry: 'plan_review',
          producerActivityType: 'release_planner',
          validatorActivityTypes: ['plan_review_l1'],
          maxCycles: 3,
          approvalPolicy: 'all',
          onBlock: 'notify_human',
          label: 'Plan review',
        },
      }),
      childStep({ id: 's7', stepIndex: 7 }),
    ]),
    phaseWorkflowDefinition: definition([
      activityStep({ id: 'p1', stepIndex: 1, activityType: 'developer' }),
      gateStep({
        id: 'p2',
        stepIndex: 2,
        config: {
          producerActivityType: 'developer',
          validatorActivityTypes: ['code_review_l1', 'local_verification'],
          maxCycles: 3,
          approvalPolicy: 'all',
          onBlock: 'notify_human',
          label: 'Code review',
        },
      }),
    ]),
    crActivityRecords: [
      record({ id: 'r1', activityType: 'solution_architect' }),
      record({ id: 'r2', activityType: 'design_review_l1' }),
      record({ id: 'r3', activityType: 'release_planner' }),
      record({ id: 'r4', activityType: 'plan_review_l1' }),
    ],
    phases: [
      {
        phase: phase({ id: 'phase-1', phaseNumber: 1, status: 'completed' }),
        activityRecords: [record({ id: 'r5', phaseId: 'phase-1', activityType: 'developer' })],
      },
      {
        phase: phase({ id: 'phase-2', phaseNumber: 2, status: 'in_progress' }),
        activityRecords: [
          record({ id: 'r6', phaseId: 'phase-2', activityType: 'developer' }),
          record({ id: 'r7', phaseId: 'phase-2', activityType: 'code_review_l1' }),
        ],
      },
    ],
    ...over,
  });
}

// The step's activity as the api's redo resolves it back (`findRedoStepIndex`): an activity
// itself, a gate by its producer unless the producer has a step of its own (then its first
// validator), the phases step `implementation`; null for a step the api does not list.
function redoActivityOf(
  steps: CrSnapshot['workflowDefinition']['steps'],
  step: CrSnapshot['workflowDefinition']['steps'][number],
) {
  if (step.kind === 'activity') return step.activityType;
  if (step.kind === 'child_workflow') {
    return step.config.workflowKind === 'phase' ? 'implementation' : null;
  }
  if (step.kind !== 'gate_cycle') return null;
  const producer = step.config.producerActivityType;
  const own = steps.some((s) => s.kind === 'activity' && s.activityType === producer);
  if (!own) return producer;
  return (
    step.config.validatorActivityTypes[0] ??
    Object.values(step.config.validatorsByLevel ?? {}).flat()[0] ??
    null
  );
}

/**
 * `GET …/redo/steps` for a snapshot, as the api lists it: every CR step, each phase's steps after
 * the phases step; `refused` names a step's refusal by its target key (`cr:<type>`,
 * `<phaseId>:<type>`), every other step redoable. `runId` the run a redo would replace.
 */
export function redoStepsFor(
  snap: CrSnapshot,
  refused: Readonly<Record<string, string>> = {},
  runId: string | null = 'run-7',
): RedoStepsView {
  const steps: RedoStepsView['steps'] = [];
  const push = (
    rows: CrSnapshot['workflowDefinition']['steps'],
    phaseId: string | null,
    label: (title: string) => string,
  ) => {
    for (const row of rows) {
      const activityType = redoActivityOf(rows, row);
      if (activityType === null) continue;
      const says = new Map(Object.entries(refused)).get(`${phaseId ?? 'cr'}:${activityType}`);
      steps.push({
        stepKey: phaseId === null ? `cr/${row.id}` : `phase:${phaseId}/${row.id}`,
        activityType,
        phaseId,
        stepIndex: row.stepIndex,
        label: label(activityType),
        refusal: says === undefined ? null : { code: 'PREDECESSOR_NOT_FINISHED', says },
      });
      if (activityType !== 'implementation') continue;
      for (const ps of snap.phases) {
        push(
          snap.phaseWorkflowDefinition.steps,
          ps.phase.id,
          (t) => `Phase ${String(ps.phase.phaseNumber)}: ${t}`,
        );
      }
    }
  };
  push(snap.workflowDefinition.steps, null, (t) => t);
  const first = steps.find((step) => step.phaseId === null);
  return { runId, restart: { refusal: first?.refusal ?? null }, steps };
}
