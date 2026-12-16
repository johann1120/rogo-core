// The workflow's progress activities (one-cr-store 8.3, 8.4): `applyCrChangesFn` writes one
// decision's changes through the CR store and returns the slice the workflow decides on;
// `loadStepOutputsFn` reads a step's accepted attempt by where the store placed it, never by an id
// list or by recency.

import type { CrProgressState } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';
import type { AttemptPlacement } from '../../../src/change-requests/core/domain/cr-store/attempt.js';
import { CrChangeRefusedError } from '../../../src/change-requests/core/domain/cr-store/document.js';
import {
  createDraftState,
  mutateCrState,
  statusOf,
} from '../../../src/change-requests/core/state/index.js';
import { makeCrEvidenceFns } from '../../../src/change-requests/infrastructure/temporal/activities/cr-evidence.js';
import { makeCrProgressFns } from '../../../src/change-requests/infrastructure/temporal/activities/cr-progress.js';
import { FakeActivityRecordRepository } from '../../../src/shared/core/ports/__fakes__/FakeActivityRecordRepository.js';
import { FakeChangeRequestService } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeCrStateProjection } from '../../../src/shared/core/ports/__fakes__/FakeCrStateProjection.js';
import {
  applyFakeCrChange,
  createFakeCrDocument,
  FakeCrStore,
} from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { checkpointInput } from '../../_helpers/memory-progress.js';
import { TestCrEvidence } from '../../_helpers/store-facts.js';

const CR = '00000000-0000-4000-8000-000000000001';

function fixture() {
  const store = createInMemoryStore();
  const now = new Date();
  const draft = createDraftState({ crId: CR });
  store.changeRequests.set(CR, {
    id: CR,
    repositoryId: CR,
    crNumber: 1,
    slug: 'projection',
    title: 'projection',
    description: null,
    status: 'draft',
    targetBranch: 'main',
    autoMerge: true,
    featureBranchName: null,
    worktreePath: null,
    kind: null,
    prUrl: null,
    createdBy: null,
    createdAt: now,
    updatedAt: now,
    revision: 0,
  });
  store.crProjections.set(CR, {
    state: draft,
    generation: 0,
    seq: 0,
    updatedAt: now.toISOString(),
  });
  createFakeCrDocument(store, CR, { generation: 0, status: 'draft' });
  const crStore = new FakeCrStore(store);
  const crProjection = new FakeCrStateProjection(store, crStore);
  const publish = vi.fn().mockResolvedValue(null);
  const bump = vi.fn().mockResolvedValue(1);
  const fns = makeCrProgressFns({
    crStore,
    crProjection,
    events: { publish },
    crChanges: { bump },
    changeRequests: new FakeChangeRequestService(store),
  });
  return { store, draft, crStore, crProjection, publish, bump, fns };
}

function active(prior: CrProgressState, edit?: (state: CrProgressState) => void): CrProgressState {
  return mutateCrState(prior, (state) => {
    state.lifecycle = { kind: 'active' };
    edit?.(state);
  });
}

describe('applyCrChangesFn — one decision through the CR store', () => {
  it('returns the stored progress, its version and generation: the slice the workflow decides on', async () => {
    const f = fixture();
    const next = active(f.draft);
    const slice = await f.fns.applyCrChangesFn(checkpointInput(f.draft, next));
    expect(slice).toMatchObject({ generation: 0, version: 1, progress: { state: next } });
    expect(f.store.crProjections.get(CR)?.state).toEqual(next);
    expect(f.store.changeRequests.get(CR)?.status).toBe(statusOf(next));
    const events = f.store.eventLog.filter((row) => row.eventType === 'cr.state.changed');
    expect(events.map((row) => row.eventId)).toEqual([`cr:${CR}:generation:0:seq:1`]);
    expect(f.store.eventLog.some((row) => row.eventType === 'cr.fact.changed')).toBe(false);
  });

  it('a retried activity is its receipt: written once, its event fanned out again', async () => {
    const f = fixture();
    f.publish.mockRejectedValueOnce(new Error('fan-out unavailable'));
    const input = checkpointInput(f.draft, active(f.draft));
    await expect(f.fns.applyCrChangesFn(input)).rejects.toThrow('fan-out unavailable');
    const again = await f.fns.applyCrChangesFn(input);
    expect(again).toMatchObject({ generation: 0, version: 1 });
    expect(f.store.eventLog.filter((row) => row.eventType === 'cr.state.changed')).toHaveLength(1);
    expect(f.store.crOutbox).toHaveLength(1);
    expect(f.publish).toHaveBeenCalledTimes(2);
    expect(f.publish.mock.calls[1]).toEqual(f.publish.mock.calls[0]);
    expect(f.bump).toHaveBeenCalledTimes(1);
  });

  it('another fact written since moves the version only: re-validated on the progress and applied', async () => {
    const f = fixture();
    applyFakeCrChange(
      f.store,
      CR,
      { generation: 0, version: 0, opId: 'stop' },
      { kind: 'stopSet', after: null },
    );
    const next = active(f.draft);
    const slice = await f.fns.applyCrChangesFn(checkpointInput(f.draft, next, { version: 0 }));
    expect(slice).toMatchObject({ version: 2, progress: { state: next } });
  });

  it('ops taken from a progress the store has left are stale: refused for good, nothing published', async () => {
    const f = fixture();
    const ahead = active(f.draft);
    await f.crProjection.project(ahead, 'ahead');
    const late = active(f.draft, (state) => {
      state.control.paused = true;
      state.control.pausedSince = '2026-10-23T12:00:00.000Z';
    });
    await expect(f.fns.applyCrChangesFn(checkpointInput(f.draft, late))).rejects.toMatchObject({
      type: 'CrProjectionStale',
      nonRetryable: true,
    });
    expect(f.publish).not.toHaveBeenCalled();
    expect(f.bump).not.toHaveBeenCalled();
    expect(f.store.crProjections.get(CR)?.state).toEqual(ahead);
  });

  it('a refused rule is final, a database outage is retried', async () => {
    const f = fixture();
    const spy = vi
      .spyOn(f.crProjection, 'applyChanges')
      .mockRejectedValueOnce(new CrChangeRefusedError('progressAdvanced', 'identity conflict'));
    const input = checkpointInput(f.draft, active(f.draft));
    await expect(f.fns.applyCrChangesFn(input)).rejects.toMatchObject({
      type: 'CrProjectionConflict',
      nonRetryable: true,
    });
    spy.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(f.fns.applyCrChangesFn(input)).rejects.toThrow('database unavailable');
  });

  it('a write at a generation the document left is refused for good', async () => {
    const f = fixture();
    const next = active(f.draft);
    const input = checkpointInput(f.draft, next);
    await expect(
      f.fns.applyCrChangesFn({ ...input, fence: { ...input.fence, generation: 3 } }),
    ).rejects.toMatchObject({ type: 'CrProjectionConflict', nonRetryable: true });
  });

  it('readCrProgressFn: a new run reads its progress and the document fence', async () => {
    const f = fixture();
    await expect(
      f.fns.readCrProgressFn({ changeRequestId: CR, correlationId: 'corr' }),
    ).resolves.toMatchObject({ generation: 0, version: 0, progress: { state: f.draft } });
  });
});

// A change request with four attempts of one step: its accepted one, a panel member's, a failed
// one of a later round and one of a superseded phase.
const RUN_STEP = 'cr/solution_architect';
async function seeded() {
  const f = fixture();
  const records = new FakeActivityRecordRepository(f.store);
  const base = {
    changeRequestId: CR,
    phaseId: null,
    activityType: 'solution_architect',
    agentId: null,
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 1,
    inputData: null,
    errorMessage: null,
    correlationId: 'corr',
    startedAt: null,
    completedAt: null,
  };
  const rows = await records.insertMany([
    { ...base, outputData: { assuranceLevel: 2 } },
    { ...base, outputData: { assuranceLevel: 3 } },
    { ...base, status: 'failed', outputData: { assuranceLevel: 1 } },
    { ...base, phaseId: 'phase-old', outputData: { assuranceLevel: 1 } },
  ]);
  const [accepted, sibling, failed, superseded] = rows;
  if (
    accepted === undefined ||
    sibling === undefined ||
    failed === undefined ||
    superseded === undefined
  )
    throw new Error('fixture records missing');
  const place = (id: string, at: Partial<AttemptPlacement>): void => {
    f.store.attemptPlacements.set(id, {
      runId: 'run-2',
      roundId: 'round-1',
      seatKind: 'single',
      seatKey: 'solution_architect',
      stepKey: 'solution_architect',
      run: 2,
      round: 1,
      ...at,
    });
  };
  place(accepted.id, {});
  place(sibling.id, { seatKind: 'panel_member', seatKey: 'solution_architect~m1' });
  place(failed.id, { round: 2 });
  const loaders = makeCrEvidenceFns({
    crEvidence: new TestCrEvidence(f.store),
    activityRecords: records,
    crStore: f.crStore,
  });
  return { f, loaders, accepted, sibling, failed, superseded };
}

describe('loadStepOutputsFn — a step reads its accepted attempt where the store placed it (8.4)', () => {
  it('the accepted attempt of this run is read', async () => {
    const { loaders, accepted } = await seeded();
    await expect(
      loaders.loadStepOutputsFn({
        changeRequestId: CR,
        steps: [{ key: RUN_STEP, run: 2, acceptedRecordId: accepted.id }],
        correlationId: 'corr',
      }),
    ).resolves.toEqual([
      { key: RUN_STEP, activityRecordId: accepted.id, outputData: { assuranceLevel: 2 } },
    ]);
  });

  it('a restart: the accepted attempt of another run is never read', async () => {
    const { loaders, accepted } = await seeded();
    await expect(
      loaders.loadStepOutputsFn({
        changeRequestId: CR,
        steps: [{ key: RUN_STEP, run: 3, acceptedRecordId: accepted.id }],
        correlationId: 'corr',
      }),
    ).resolves.toEqual([]);
  });

  it('panel siblings: a member seat is not the step’s accepted delivery', async () => {
    const { loaders, sibling } = await seeded();
    await expect(
      loaders.loadStepOutputsFn({
        changeRequestId: CR,
        steps: [{ key: RUN_STEP, run: 2, acceptedRecordId: sibling.id }],
        correlationId: 'corr',
      }),
    ).resolves.toEqual([]);
  });

  it('a redo round: a later failed attempt is never read', async () => {
    const { loaders, failed } = await seeded();
    await expect(
      loaders.loadStepOutputsFn({
        changeRequestId: CR,
        steps: [{ key: RUN_STEP, run: 2, acceptedRecordId: failed.id }],
        correlationId: 'corr',
      }),
    ).resolves.toEqual([]);
  });

  it('a re-plan: an attempt of a superseded phase is not the new phase instance’s', async () => {
    const { loaders, superseded, accepted } = await seeded();
    await expect(
      loaders.loadStepOutputsFn({
        changeRequestId: CR,
        steps: [
          { key: 'phase:phase-new/developer', run: 2, acceptedRecordId: superseded.id },
          { key: 'phase:phase-new/developer', run: 2, acceptedRecordId: accepted.id },
        ],
        correlationId: 'corr',
      }),
    ).resolves.toEqual([]);
  });

  it('a redo round: an accepted attempt of the step’s earlier round is not its latest round’s', async () => {
    const { loaders, accepted } = await seeded();
    const at = (round: number) =>
      loaders.loadStepOutputsFn({
        changeRequestId: CR,
        steps: [
          {
            key: RUN_STEP,
            run: 2,
            acceptedRecordId: accepted.id,
            places: [{ stepKey: 'solution_architect', round }],
          },
        ],
        correlationId: 'corr',
      });
    // Placed in round 1: read while round 1 is the step's latest, never once a redo opened round 2.
    await expect(at(1)).resolves.toHaveLength(1);
    await expect(at(2)).resolves.toEqual([]);
  });

  it('an in-gate revise: its parent round is the gate’s, not the producer’s', async () => {
    const { f, loaders, accepted } = await seeded();
    const placed = f.store.attemptPlacements.get(accepted.id);
    if (placed === undefined) throw new Error('fixture placement missing');
    f.store.attemptPlacements.set(accepted.id, { ...placed, stepKey: 'design', round: 3 });
    const read = (places: { stepKey: string; round: number }[]) =>
      loaders.loadStepOutputsFn({
        changeRequestId: CR,
        steps: [{ key: RUN_STEP, run: 2, acceptedRecordId: accepted.id, places }],
        correlationId: 'corr',
      });
    // The producer's own round and the gate's latest: the revise sits in the gate's.
    await expect(
      read([
        { stepKey: 'solution_architect', round: 1 },
        { stepKey: 'design', round: 3 },
      ]),
    ).resolves.toHaveLength(1);
    // An earlier gate round's revise, after the gate moved on, is not the accepted one.
    await expect(
      read([
        { stepKey: 'solution_architect', round: 1 },
        { stepKey: 'design', round: 4 },
      ]),
    ).resolves.toEqual([]);
  });

  it('a missing or another change request’s attempt is logged and skipped, never thrown (B-20)', async () => {
    const { loaders, accepted } = await seeded();
    await expect(
      loaders.loadStepOutputsFn({
        changeRequestId: 'other-cr',
        steps: [
          { key: RUN_STEP, run: 2, acceptedRecordId: accepted.id },
          { key: RUN_STEP, run: 2, acceptedRecordId: 'no-such-record' },
        ],
        correlationId: 'corr',
      }),
    ).resolves.toEqual([]);
  });
});
