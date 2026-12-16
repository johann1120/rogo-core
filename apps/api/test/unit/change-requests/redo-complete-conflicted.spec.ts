// A redo whose update from main conflicted, completed once its merge conflict is merged
// (_plans/merge-conflict-with-main.md 4.3, Open decision A), through prepare-redo's own stamps:
// the base, the phases when the redo supersedes them and the workflow has not run the phases
// again, the request applied — so it no longer blocks, and the redone step's first cycle gets its
// instructions. Twice does it once.

import { describe, expect, it } from 'vitest';
import {
  blockingRedo,
  redoInstructionsFor,
} from '../../../src/change-requests/core/pipeline/redo/applied.js';
import { completeConflictedRedo } from '../../../src/change-requests/core/pipeline/redo/prepare-redo.js';
import type { RedoRequest } from '../../../src/change-requests/core/ports/RedoRequests.port.js';
import { KEYS, recordedDefinition } from '../../_helpers/redo.js';
import { TestRedoRequests } from '../../_helpers/store-records.js';

interface Rig {
  requests: TestRedoRequests;
  request: RedoRequest;
  superseded: string[];
  bumps: string[];
  deps: Parameters<typeof completeConflictedRedo>[2];
}

async function rig(over: { stepIndex: number; stepKey: string; label: string }): Promise<Rig> {
  const requests = new TestRedoRequests();
  const created = await requests.create({
    changeRequestId: 'cr-1',
    stepIndex: over.stepIndex,
    phaseId: null,
    stepKey: over.stepKey,
    label: over.label,
    instructions: 'Name the failure modes.',
    updateBase: true,
    replaces: {},
    requestedBy: 'auth0|ada',
  });
  const request = await requests.stamp(created.id, {
    resetTo: 'r'.repeat(40),
    outcome: 'update_conflicted',
    conflict: ['src/a.ts'],
    reason: 'Update from main conflicted in src/a.ts',
  });
  const superseded: string[] = [];
  const bumps: string[] = [];
  return {
    requests,
    request,
    superseded,
    bumps,
    deps: {
      requests,
      phases: {
        findById: () => Promise.resolve(null),
        supersedeAll: (crId) => {
          superseded.push(crId);
          return Promise.resolve();
        },
      },
      changeRequests: {
        findById: () => Promise.resolve(null),
        readDefinition: () => Promise.resolve(recordedDefinition()),
        recordBaseSha: () => Promise.resolve(),
      },
      crChanges: {
        bump: (_crId, reason) => {
          bumps.push(reason);
          return Promise.resolve(1);
        },
      },
    },
  };
}

const DESIGN = { stepIndex: 2, stepKey: 'default-cr-2--', label: 'Solution design' };
const TIP = 't'.repeat(40);

describe('completeConflictedRedo (merge-conflict-with-main 4.3)', () => {
  it('stamps the base, supersedes the phases and applies it: it blocks no more', async () => {
    const r = await rig(DESIGN);
    expect(blockingRedo(await r.requests.list('cr-1'))?.id).toBe(r.request.id);

    await completeConflictedRedo(r.request, { baseAfter: TIP, phasesRerun: false }, r.deps);

    const done = await r.requests.findById(r.request.id);
    expect(done).toMatchObject({ outcome: 'applied', baseAfter: TIP, conflict: ['src/a.ts'] });
    expect(done?.appliedAt).toBeInstanceOf(Date);
    expect(done?.phasesSupersededAt).toBeInstanceOf(Date);
    expect(r.superseded).toEqual(['cr-1']);
    expect(r.bumps).toEqual(['redo.prepared']);
    expect(blockingRedo(await r.requests.list('cr-1'))).toBeNull();
    // The redone step's first cycle, started after it was applied, gets its instructions.
    const later = new Date(Date.now() + 1000);
    expect(redoInstructionsFor(await r.requests.list('cr-1'), KEYS.design, later)).toMatchObject({
      number: 1,
      text: 'Name the failure modes.',
    });
  });

  it('leaves the phases to the workflow when it already ran the phases step again', async () => {
    const r = await rig({ stepIndex: 9, stepKey: 'default-cr-9--', label: 'The implementation' });

    await completeConflictedRedo(r.request, { baseAfter: TIP, phasesRerun: true }, r.deps);

    expect(r.superseded).toEqual([]);
    expect((await r.requests.findById(r.request.id))?.phasesSupersededAt).toBeNull();
    expect((await r.requests.findById(r.request.id))?.outcome).toBe('applied');
  });

  it('a redo after the phases step supersedes no phase', async () => {
    const r = await rig({ stepIndex: 10, stepKey: 'default-cr-10--', label: 'Final review' });

    await completeConflictedRedo(r.request, { baseAfter: TIP, phasesRerun: false }, r.deps);

    expect(r.superseded).toEqual([]);
    expect((await r.requests.findById(r.request.id))?.outcome).toBe('applied');
  });

  it('a repeat — after a crash anywhere in it — does the rest and nothing twice', async () => {
    const r = await rig(DESIGN);
    await r.requests.stamp(r.request.id, { baseAfter: TIP });
    const halfway = await r.requests.findById(r.request.id);
    if (halfway === null) throw new Error('gone');

    await completeConflictedRedo(halfway, { baseAfter: 'other', phasesRerun: false }, r.deps);
    const applied = await r.requests.findById(r.request.id);
    if (applied === null) throw new Error('gone');
    await completeConflictedRedo(applied, { baseAfter: 'other', phasesRerun: false }, r.deps);

    expect(applied.baseAfter).toBe(TIP);
    expect(r.superseded).toEqual(['cr-1']);
    expect(r.bumps).toEqual(['redo.prepared']);
  });
});
