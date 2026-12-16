// `phaseStepsOf` as it reads before skips existed (agent-cr-wait-note-and-step-handoff Phase 0):
// the running plan phase's steps from the plan file, each with what the phase's earlier attempts
// reported. With no skip recorded it must keep returning exactly this.

import type { PlanFile } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PhaseStepsRefused,
  phaseStepsOf,
} from '../../../src/change-requests/core/activities/developer/phase-steps.js';
import { getPlanFileStore } from '../../../src/change-requests/core/ports/PlanFileStore.port.js';
import { buildTestApp, resetAllPorts, type TestHarness } from '../../integration/_setup.js';

const CR_ID = '00000000-0000-4000-8000-000000000531';
const WORKTREE = '/fake/worktree';
const CR_DOCS = `${WORKTREE}/_rogo/change-requests/CR-531-cr-531`;
const PHASE_ROW = 'phase-row-1';

function step(id: string): PlanFile['phases'][number]['steps'][number] {
  return {
    id,
    title: `Step ${id}`,
    does: [`Do ${id}`],
    files: [`src/${id}.ts`],
    doneMeans: [`${id} is true`],
    after: [],
    status: 'pending',
  };
}

function plan(): PlanFile {
  return {
    version: 1,
    cr: 'CR-531',
    summary: 'Two steps',
    status: 'in_progress',
    phases: [
      {
        id: 'P1',
        title: 'Phase one',
        status: 'in_progress',
        satisfies: ['R1'],
        files: ['src/S1.ts', 'src/S2.ts'],
        beyondCode: [],
        steps: [step('S1'), { ...step('S2'), note: 'carried' }],
      },
    ],
  };
}

function seedRecord(harness: TestHarness, id: string, outputData: unknown): void {
  const now = new Date('2020-01-01');
  harness.store.activityRecords.set(id, {
    id,
    changeRequestId: CR_ID,
    phaseId: PHASE_ROW,
    activityType: 'developer',
    agentId: null,
    status: 'completed',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: outputData as never,
    errorMessage: null,
    correlationId: `corr-${id}`,
    deliveredSha: null,
    startedAt: now,
    completedAt: now,
    createdAt: now,
    updatedAt: now,
  });
}

const INPUT = {
  changeRequestId: CR_ID,
  activityRecordId: 'rec-now',
  activityType: 'developer',
  worktreePath: WORKTREE,
  crDocsDir: CR_DOCS,
  phaseId: PHASE_ROW,
  planPhaseId: 'P1',
};

describe('phaseStepsOf — baseline', () => {
  let harness: TestHarness;
  beforeEach(async () => {
    harness = buildTestApp();
    await getPlanFileStore().write(WORKTREE, CR_DOCS, plan(), CR_ID);
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('lists every step of the phase, with the earlier attempts reports', async () => {
    seedRecord(harness, 'rec-earlier', {
      payload: {
        steps: [
          { step: 'S1', status: 'done' },
          { step: 'S2', status: 'blocked', note: 'needs the key' },
        ],
      },
    });
    seedRecord(harness, 'rec-now', { payload: { steps: [{ step: 'S1', status: 'done' }] } });

    const result = (await phaseStepsOf(INPUT)) as {
      phase: unknown;
      steps: { id: string; note?: string; earlier: unknown[] }[];
    };

    expect(result.phase).toEqual({ id: 'P1', title: 'Phase one', status: 'in_progress' });
    expect(result.steps.map((s) => s.id)).toEqual(['S1', 'S2']);
    expect(result.steps[0]?.earlier).toEqual([{ attempt: 'rec-earlier', status: 'done' }]);
    expect(result.steps[1]).toMatchObject({
      note: 'carried',
      earlier: [{ attempt: 'rec-earlier', status: 'blocked', note: 'needs the key' }],
    });
  });

  it('refuses a run that works no plan phase, and a phase the file does not hold', async () => {
    await expect(phaseStepsOf({ ...INPUT, planPhaseId: null })).rejects.toBeInstanceOf(
      PhaseStepsRefused,
    );
    await expect(phaseStepsOf({ ...INPUT, planPhaseId: 'P9' })).rejects.toThrow(
      'The plan file holds no phase P9.',
    );
  });
});
