import type { CrProgressState, CrProgressStep } from '@rogo/api-schemas';

import type { WorkflowStepRow } from '../domain/workflow.js';

export function pendingStep(row: WorkflowStepRow): CrProgressStep {
  return {
    stepIndex: row.stepIndex,
    kind: row.kind,
    statusOnEntry: row.config.statusOnEntry ?? 'design',
    activityType: row.kind === 'activity' ? row.activityType : null,
    status: 'pending',
    cycle: 0,
  };
}

export interface CreateCrStateInput {
  crId: string;
  correlationId?: string;
  definitionHash?: string | null;
  generation?: number;
  executionEpoch?: number;
  steps?: CrProgressState['steps'];
  phases?: CrProgressState['phases'];
  lifecycle?: 'draft' | 'active';
}

export function createCrState(input: CreateCrStateInput): CrProgressState {
  return {
    crId: input.crId,
    schemaVersion: 1,
    generation: input.generation ?? 0,
    executionEpoch: input.executionEpoch ?? 0,
    seq: 0,
    correlationId: input.correlationId ?? input.crId,
    definitionHash: input.definitionHash ?? null,
    lifecycle: { kind: input.lifecycle ?? 'active' },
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
    steps: input.steps ?? {},
    gates: {},
    phases: input.phases ?? [],
    panels: {},
    counters: {},
    park: null,
    inputs: [],
    rejected: [],
    control: {
      paused: false,
      pausedSince: null,
      stop: { at: null, passed: false, epoch: 0, releaseRef: null },
    },
    delivery: { pr: null, closeRecordRef: null, mergeRecordRef: null },
  };
}

export function createDraftState(input: CreateCrStateInput): CrProgressState {
  return createCrState({ ...input, lifecycle: 'draft' });
}
