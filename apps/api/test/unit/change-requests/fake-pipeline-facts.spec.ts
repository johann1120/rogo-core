import { randomUUID } from 'node:crypto';
import type { CrStatus } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { hashDefinitions } from '../../../src/change-requests/core/domain/definition-snapshot.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { FakePipelineFacts } from '../../../src/change-requests/core/pipeline/in-flight/__fakes__/FakePipelineFacts.js';
import { createCrState } from '../../../src/change-requests/core/state/create.js';
import type { ChangeRequest } from '../../../src/shared/core/domain/types.js';
import {
  type ActivityRecordRow,
  createInMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';

const REPO = randomUUID();
const OLD = new Date('2026-10-01T00:00:00Z');
const WINDOW = new Date('2026-10-02T00:00:00Z');
const RECENT = new Date('2026-10-03T00:00:00Z');
const definition = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };

function harness() {
  const store = createInMemoryStore();
  const facts = new FakePipelineFacts(store);
  function seed(status: CrStatus, at = OLD, raw: CrStatus = status) {
    const id = randomUUID();
    const cr: ChangeRequest = {
      id,
      repositoryId: REPO,
      crNumber: store.changeRequests.size + 1,
      slug: id,
      title: 'Explicit checkpoint',
      description: null,
      status: raw,
      kind: null,
      targetBranch: 'main',
      autoMerge: true,
      featureBranchName: null,
      worktreePath: null,
      prUrl: null,
      createdBy: null,
      createdAt: OLD,
      updatedAt: RECENT,
      revision: 0,
      startedAt: OLD,
      completedAt: RECENT,
      pausedAt: null,
    };
    store.changeRequests.set(id, cr);
    const state = createCrState({ crId: id, definitionHash: hashDefinitions(definition) });
    if (status === 'completed' || status === 'cancelled' || status === 'failed')
      state.lifecycle = {
        kind: 'terminal',
        outcome: status,
        at: at.toISOString(),
        evidenceRefs: [],
        retiredParkRef: null,
      };
    store.crDefinitions.set(id, { ...definition, hash: hashDefinitions(definition) });
    store.crProjections.set(id, {
      state,
      generation: state.generation,
      seq: state.seq,
      updatedAt: RECENT.toISOString(),
    });
    return state;
  }
  function closer(crId: string, outputData: Record<string, unknown>, createdAt = OLD) {
    const record: ActivityRecordRow = {
      id: randomUUID(),
      changeRequestId: crId,
      activityType: 'cr_closer',
      status: 'success',
      phaseId: null,
      agentId: null,
      attemptNumber: 1,
      maxAttempts: 1,
      inputData: null,
      outputData,
      errorMessage: null,
      correlationId: null,
      startedAt: createdAt,
      completedAt: createdAt,
      createdAt,
      updatedAt: createdAt,
    };
    store.activityRecords.set(record.id, record);
    return { kind: 'activity_record' as const, id: record.id };
  }
  return {
    store,
    facts,
    seed,
    closer,
    read: (seen: string[] = []) =>
      facts.open({ repositoryIds: [REPO], doneSince: WINDOW, unmerged: { seen } }),
  };
}

describe('FakePipelineFacts canonical selection parity', () => {
  it('filters excluded terminal candidates before loading their design authority', async () => {
    const h = harness();
    for (const status of ['completed', 'cancelled', 'failed'] as const) {
      const state = h.seed(status, OLD, 'draft');
      h.store.crDefinitions.delete(state.crId);
    }
    expect(await h.read()).toEqual([]);
    const selected = h.seed('completed', RECENT, 'draft');
    h.store.crDefinitions.delete(selected.crId);
    await expect(h.read()).rejects.toThrow('no valid frozen definition');
  });

  it('uses lifecycle and terminal time rather than compatibility status and completion time', async () => {
    const h = harness();
    const active = h.seed('implementation', OLD, 'failed');
    const recent = h.seed('completed', RECENT, 'draft');
    h.seed('completed', OLD, 'implementation');
    expect((await h.read()).map((row) => row.id)).toEqual([active.crId, recent.crId]);
  });

  it('keeps only the exact unmerged closer despite a newer historical merged closer', async () => {
    const h = harness();
    const state = h.seed('completed');
    state.delivery.closeRecordRef = h.closer(state.crId, { integrated: true, merged: false });
    h.closer(state.crId, { integrated: true, merged: true }, RECENT);
    expect((await h.read()).map((row) => row.id)).toEqual([state.crId]);
    expect(await h.read([state.crId])).toEqual([]);
    state.delivery.mergeRecordRef = state.delivery.closeRecordRef;
    expect(await h.read()).toEqual([]);
  });

  it('does not borrow integration from a different closer or from an unreferenced historical record', async () => {
    const h = harness();
    const state = h.seed('completed');
    state.delivery.closeRecordRef = h.closer(state.crId, { integrated: false, merged: false });
    h.closer(state.crId, { integrated: true, merged: false }, RECENT);
    expect(await h.read()).toEqual([]);
    state.delivery.closeRecordRef = null;
    expect(await h.read()).toEqual([]);
  });

  it.each([
    'missing',
    'foreign',
  ] as const)('refuses a %s exact closer even inside the completion window', async (kind) => {
    const h = harness();
    const state = h.seed('completed', RECENT);
    state.delivery.closeRecordRef =
      kind === 'missing'
        ? { kind: 'activity_record', id: randomUUID() }
        : h.closer(h.seed('failed').crId, { integrated: true });
    await expect(h.read()).rejects.toThrow('cannot load exact closer');
  });

  it('leaves a CR without a checkpoint out of the list, never failing the rest', async () => {
    const h = harness();
    const kept = h.seed('design');
    const stranded = h.seed('design');
    h.store.crProjections.delete(stranded.crId);
    const ids = (await h.read()).map((cr) => cr.id);
    expect(ids).toContain(kept.crId);
    expect(ids).not.toContain(stranded.crId);
  });
});
