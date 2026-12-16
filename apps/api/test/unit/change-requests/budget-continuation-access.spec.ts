import type { CrProgressState } from '@rogo/api-schemas';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BudgetContinuationOwner,
  BudgetContinuationSnapshot,
} from '../../../src/agent-execution/core/ports/BudgetContinuations.port.js';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import type { DefinitionSnapshot } from '../../../src/change-requests/core/domain/definition-snapshot.js';
import type { ActivityStepConfig } from '../../../src/change-requests/core/domain/workflow.js';
import { createCrState } from '../../../src/change-requests/core/state/create.js';
import { initialBudgetContinuation } from '../../../src/change-requests/core/structured-contract/budget-continuation-state.js';
import { budgetContinuationAccess } from '../../../src/change-requests/infrastructure/agents/execution/continuation-access.js';
import {
  HEADLESS_CONTINUATION_EVIDENCE_MAX_BYTES,
  HEADLESS_CONTINUATION_UPDATE_TIMEOUT_MS,
} from '../../../src/platform/core/domain/settings/harnesses.js';
import { FakeFrozenSettings } from '../../../src/shared/core/ports/__fakes__/FakeFrozenSettings.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import type { IWorkflowEngine } from '../../../src/shared/core/ports/WorkflowEngine.port.js';
import { snapshotOf } from '../../_helpers/snapshot-of.js';
import { TestPersonAsks } from '../../_helpers/store-asks.js';
import { TestCrEvidence } from '../../_helpers/store-facts.js';
import { TestStepIns } from '../../_helpers/store-records.js';

const owner: BudgetContinuationOwner = {
  workflowId: 'cr-cr',
  changeRequestId: 'cr',
  generation: 1,
  executionEpoch: 2,
  stepKey: 'cr/developer',
  cycle: 3,
  activityType: 'developer',
  activityRecordId: 'current',
  seat: { kind: 'single', key: 'main' },
};
const previous: BudgetContinuationOwner = { ...owner, activityRecordId: 'previous' };
const snapshot: BudgetContinuationSnapshot = {
  payload: null,
  draft: { parts: { a: 'done' }, submitted: true },
  report: { turns: [] },
  agentSessionId: 'session-old',
};
let state: CrProgressState;
let records: ActivityRecordRow[];
let evidence: TestCrEvidence;
let asks: TestPersonAsks;
let stepIns: TestStepIns;
let frozen: FakeFrozenSettings;
let access: ReturnType<typeof budgetContinuationAccess>;
let workflow: Pick<IWorkflowEngine, 'update'>;
// The CR's frozen definition as the access reads it; null: none recorded (the legacy answer).
let definition: DefinitionSnapshot | null;
// A frozen definition whose `cr/developer` row runs `activityType` with `config`.
function frozenWith(activityType: string, config: ActivityStepConfig): DefinitionSnapshot {
  const row = (kind: 'cr' | 'phase', steps: DefinitionSnapshot['cr']['steps']) => ({
    id: kind,
    name: kind,
    kind,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps,
  });
  return {
    cr: row('cr', [
      {
        id: 'developer',
        stepIndex: 1,
        nextStepIndex: null,
        kind: 'activity',
        activityType,
        config,
      },
    ]),
    phase: row('phase', []),
  };
}
function record(
  who: BudgetContinuationOwner,
  input: Record<string, unknown> = {},
): ActivityRecordRow {
  const now = new Date();
  return {
    id: who.activityRecordId,
    changeRequestId: who.changeRequestId,
    phaseId: null,
    activityType: who.activityType,
    agentId: null,
    status: 'in_progress',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: { stepKey: 'developer--developer/cycle-3', budgetContinuationOwner: who, ...input },
    outputData: null,
    errorMessage: null,
    correlationId: null,
    startedAt: now,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}
function activate(who: BudgetContinuationOwner) {
  Object.assign(state, { generation: who.generation, executionEpoch: who.executionEpoch });
  state.position = { ...state.position, crStepKey: who.stepKey, crStepIndex: 1, cycle: who.cycle };
  Reflect.set(state.steps, who.stepKey, {
    stepIndex: 1,
    kind: 'activity',
    statusOnEntry: 'implementation',
    activityType: 'developer',
    status: 'running',
    cycle: who.cycle,
    activeExecutions: { [who.activityRecordId]: { owner: who, eligible: true } },
  });
}
beforeEach(() => {
  state = createCrState({ crId: owner.changeRequestId });
  activate(owner);
  const store = createInMemoryStore();
  store.crProjections.set(owner.changeRequestId, {
    state,
    generation: state.generation,
    seq: state.seq,
    updatedAt: new Date().toISOString(),
  });
  evidence = new TestCrEvidence(store);
  asks = new TestPersonAsks();
  stepIns = new TestStepIns();
  frozen = new FakeFrozenSettings();
  records = [record(previous), record(owner)];
  workflow = {
    update: <T>() =>
      Promise.resolve({
        accepted: true,
        sourceId: 'current:submission:1',
        reservationId: 'reservation',
        ordinal: 1,
        generation: 1,
      } as T),
  };
  vi.spyOn(workflow, 'update');
  definition = null;
  access = budgetContinuationAccess({
    states: {
      read: () =>
        Promise.resolve({
          state: snapshotOf(state),
          generation: state.generation,
          seq: state.seq,
          updatedAt: new Date().toISOString(),
        }),
    },
    evidence,
    frozen,
    workflow,
    records: { listForChangeRequest: () => Promise.resolve(records) },
    asks,
    stepIns,
    definitions: { readDefinition: () => Promise.resolve(definition) },
  });
});
async function oldCheckpoint() {
  activate(previous);
  const ref = await access.resolve(previous).persistCheckpoint(previous, snapshot);
  activate(owner);
  return ref;
}
async function answerHandoff() {
  const ask = await asks.create({
    changeRequestId: owner.changeRequestId,
    phaseId: null,
    activityType: 'developer',
    stepKey: 'developer--developer/cycle-3',
    activityRecordId: previous.activityRecordId,
    state: 'asked',
    sessionKey: null,
    items: [],
    judge: { status: 'judged', tries: 1, verdicts: [] },
  });
  asks.seed({
    ...ask,
    state: 'asked',
    answers: [],
    answeredBy: 'owner',
    answeredAt: new Date(),
  });
  records = [record(previous), record(owner, { answerTo: ask.id })];
  return ask;
}
describe('production continuation access authority', () => {
  it('persists and loads a checkpoint only for the exact active execution', async () => {
    const ref = await access.resolve(owner).persistCheckpoint(owner, snapshot);
    expect(await access.resolve(owner).loadCheckpoint(ref, owner)).toEqual(snapshot);
    activate({ ...owner, activityRecordId: 'replacement' });
    await expect(access.resolve(owner).loadCheckpoint(ref, owner)).rejects.toThrow(
      'active execution',
    );
  });
  it.each([
    { generation: 0 },
    { executionEpoch: 1 },
    { stepKey: 'cr/other' },
    { cycle: 2 },
    { activityRecordId: 'historical' },
    { activityType: 'code_review_l2' },
    { seat: { kind: 'single' as const, key: 'other' } },
  ])('refuses stale or ineligible owner %j', async (change) => {
    const stale = { ...owner, ...change };
    await expect(access.resolve(stale).persistCheckpoint(stale, snapshot)).rejects.toThrow(
      'active execution',
    );
  });
  it('rechecks ownership after an awaited settings read', async () => {
    vi.spyOn(frozen, 'read').mockImplementation(() => {
      state.executionEpoch += 1;
      return Promise.resolve(null);
    });
    const save = vi.spyOn(evidence, 'save');
    await expect(access.resolve(owner).persistCheckpoint(owner, snapshot)).rejects.toThrow(
      'active execution',
    );
    expect(save).not.toHaveBeenCalled();
  });
  it('uses the CR frozen evidence bound instead of a host default', async () => {
    await frozen.record(owner.changeRequestId, {
      [HEADLESS_CONTINUATION_EVIDENCE_MAX_BYTES.key]: 64 * 1024,
    });
    await expect(
      access
        .resolve(owner)
        .persistCheckpoint(owner, { ...snapshot, draft: { text: 'x'.repeat(70_000) } }),
    ).rejects.toThrow('storage bound');
  });
  it('uses the frozen reservation transport bound and immutable source identity', async () => {
    await frozen.record(owner.changeRequestId, {
      [HEADLESS_CONTINUATION_UPDATE_TIMEOUT_MS.key]: 1234,
    });
    const header = {
      sourceId: 'current:submission:1',
      owner,
      contractId: 'developer',
      draftRevision: 1,
      segment: 1,
      originalDeadlineAt: Date.now() + 20_000,
    };
    const payload = { steps: [{ step: 'remaining', status: 'blocked' }] };
    const partial = {
      ...snapshot,
      payload,
      draft: {
        contractId: 'developer',
        submitted: payload,
        budgetContinuation: {
          ...initialBudgetContinuation(owner, header.originalDeadlineAt),
          phase: 'accepted_partial',
          acceptedRevision: 1,
          activeSubmissionRevision: 1,
          nudges: [{ segment: 1, checkId: 'submit-before-turn-cap', status: 'sent' }],
        },
      },
    };
    const partialRef = await access.resolve(owner).persistPartial(header, partial);
    await access.resolve(owner).reserve({ ...header, partialRef });
    expect(workflow.update).toHaveBeenCalledWith(
      expect.objectContaining({
        update: 'reserveContinuation',
        updateId: header.sourceId,
        deadlineMs: 1234,
      }),
    );
  });
  it('authorizes an exact answered ask and returns progress without granting the old owner a reservation', async () => {
    const ref = await oldCheckpoint();
    await answerHandoff();
    expect(await access.handoff(owner, previous.activityRecordId, ref)).toEqual(snapshot);
    expect(workflow.update).not.toHaveBeenCalled();
    await expect(access.resolve(previous).loadCheckpoint(ref, previous)).rejects.toThrow(
      'active execution',
    );
  });
  it('imports authorized progress across continue-as-new without restoring old-epoch authority', async () => {
    const beforeContinue = { ...previous, executionEpoch: 1 };
    activate(beforeContinue);
    const ref = await access.resolve(beforeContinue).persistCheckpoint(beforeContinue, snapshot);
    activate(owner);
    await answerHandoff();
    records = [record(beforeContinue), records[1] ?? record(owner)];
    expect(await access.handoff(owner, previous.activityRecordId, ref)).toEqual(snapshot);
    await expect(
      access.resolve(beforeContinue).loadCheckpoint(ref, beforeContinue),
    ).rejects.toThrow('active execution');
  });
  it('authorizes the exact claimed carried-on record', async () => {
    const ref = await oldCheckpoint();
    const stepIn = await stepIns.create({
      changeRequestId: owner.changeRequestId,
      activityRecordId: previous.activityRecordId,
      stepKey: 'developer--developer/cycle-3',
      phaseId: null,
      mode: 'steer',
      requestedBy: 'owner',
      conversationId: null,
      outcome: 'carried_on',
    });
    await stepIns.transition(stepIn.id, ['carried_on'], 'carried_on', {
      carryOnRecordId: owner.activityRecordId,
    });
    expect(await access.handoff(owner, previous.activityRecordId, ref)).toEqual(snapshot);
  });
  it('refuses an unclaimed or foreign handoff', async () => {
    const ref = await oldCheckpoint();
    await expect(access.handoff(owner, previous.activityRecordId, ref)).rejects.toThrow(
      'no answered ask or claimed carry-on',
    );
    records = [record({ ...previous, changeRequestId: 'foreign' }), record(owner)];
    await expect(access.handoff(owner, previous.activityRecordId, ref)).rejects.toThrow(
      'records are unavailable',
    );
  });
  it('refuses a checkpoint from a different source owner even when the ask is valid', async () => {
    activate({ ...previous, activityRecordId: 'other' });
    const ref = await access
      .resolve({ ...previous, activityRecordId: 'other' })
      .persistCheckpoint({ ...previous, activityRecordId: 'other' }, snapshot);
    activate(owner);
    await answerHandoff();
    await expect(access.handoff(owner, previous.activityRecordId, ref)).rejects.toThrow(
      'owner or digest',
    );
  });
  it('refuses foreign evidence kinds even when the checkpoint payload and ask are valid', async () => {
    const ref = await oldCheckpoint();
    await answerHandoff();
    const find = evidence.findByKey.bind(evidence);
    vi.spyOn(evidence, 'findByKey').mockImplementation(async (...args) => {
      const row = await find(...args);
      return row === null ? null : { ...row, kind: 'event' };
    });
    await expect(access.handoff(owner, previous.activityRecordId, ref)).rejects.toThrow(
      'row kind or identity',
    );
  });
  it('rechecks the new execution after evidence loading', async () => {
    const ref = await oldCheckpoint();
    await answerHandoff();
    const load = evidence.load.bind(evidence);
    vi.spyOn(evidence, 'load').mockImplementation(async (...args) => {
      const value = await load(...args);
      state.executionEpoch += 1;
      return value;
    });
    await expect(access.handoff(owner, previous.activityRecordId, ref)).rejects.toThrow(
      'active execution',
    );
  });
});

// Which doer continues over a budget ceiling is its frozen row's declaration
// (plan-review-on-the-shared-doer-reviewer-base 5.1, `continues_across_budget`), never its name; a
// row frozen before the field, or no recorded definition, reads the legacy answer — the developer.
describe('continuation access reads the frozen row, not the activity name', () => {
  it('refuses the developer where its frozen row declares it does not continue', async () => {
    definition = frozenWith('developer', { continuesAcrossBudget: false });
    await expect(access.resolve(owner).persistCheckpoint(owner, snapshot)).rejects.toThrow(
      'active execution',
    );
  });
  it('lets any doer whose frozen row declares it continue carry on', async () => {
    const other = { ...owner, activityType: 'another_doer' };
    activate(other);
    definition = frozenWith('another_doer', { continuesAcrossBudget: true });
    const ref = await access.resolve(other).persistCheckpoint(other, snapshot);
    expect(await access.resolve(other).loadCheckpoint(ref, other)).toEqual(snapshot);
  });
  it('reads the legacy answer — the developer alone — on a row frozen before the field', async () => {
    definition = frozenWith('developer', {});
    const ref = await access.resolve(owner).persistCheckpoint(owner, snapshot);
    expect(await access.resolve(owner).loadCheckpoint(ref, owner)).toEqual(snapshot);
    const other = { ...owner, activityType: 'another_doer' };
    activate(other);
    definition = frozenWith('another_doer', {});
    await expect(access.resolve(other).persistCheckpoint(other, snapshot)).rejects.toThrow(
      'active execution',
    );
  });
});
