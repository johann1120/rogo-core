// Suite: unit (vitest project `default`, no Docker).
// CHARACTERIZATION for _plans/activity-data-model.md, step 0.2 — pins TODAY's behaviour, which the
// run · step · round model must keep. Change an expectation only on purpose, naming the phase
// that changes it.
//
// The records the PRODUCTION ActivityExecutor writes (`new ActivityExecutor(publisher)`, its
// attempts through the CR store over a stub Prisma on the harness store, as activity-executor.int.spec.ts runs it),
// for what the workflow tells it — step id, cycle, record id, attempt, panel seat:
//
//   - a send-back: the same step id at cycle 2 opens a NEW record, keyed
//     `<stepId>--<activityType>/cycle-2` beside cycle 1's (activity-executor.ts ~567);
//   - a redo: the workflow tells the step cycle 1 again (clear.ts resets it, see
//     redo-state.characterization.spec.ts), so the re-entry's record has the SAME step key as the
//     step's first record — two records no key tells apart (plan D3);
//   - a panel: each member's key carries `~m<n>`, the consolidator's none, all at one cycle;
//   - a resume (a re-dispatch: a new activity id, so a new record id, `activityRecordIdFor`) opens
//     a new record, at the same step key;
//   - a Temporal retry (the same activity id, so the same record id) updates the same record: one
//     row, `attemptNumber` bumped, its step key and creation kept.
//
// Held elsewhere and part of this characterization: activity-executor.int.spec.ts ("idempotent
// across Temporal retries", "records the gate's cycle among the parameters", "keys a phase step
// folder by the phase"), review-panels-executor.spec.ts (a member's folder `…~m1/cycle-1`, the
// consolidator's in the step's own), activity-record-id.spec.ts (the id across retries).

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runStepId } from '../../../../src/agent-execution/core/assignments/panel-run.js';
import { stepKey } from '../../../../src/change-requests/core/deliverables/layout.js';
import type { ExecuteActivityInput } from '../../../../src/change-requests/core/domain/inputs.js';
import type { ActivityExecutor } from '../../../../src/change-requests/infrastructure/agents/execution/activity-executor.js';
import { activityRecordIdFor } from '../../../../src/change-requests/infrastructure/temporal/activity-record-id.js';
import { FakeEventPublisher } from '../../../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import {
  type ActivityRecordRow,
  fakeUuid,
} from '../../../../src/shared/core/ports/__fakes__/store.js';
import { createCrWithBranch } from '../../../_helpers/change-requests.js';
import { executorOver } from '../../../_helpers/executor-over.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../../integration/_setup.js';
import { storePrisma } from './store-prisma.js';

const STEP = 'default-cr-3';
const TYPE = 'solution_architect';

function keyOf(r: ActivityRecordRow | undefined): unknown {
  return r?.inputData?.['stepKey'];
}

describe('characterization (activity-data-model 0.2): the records the executor writes', () => {
  let harness: TestHarness;
  let executor: ActivityExecutor;
  let crId: string;
  let correlationId: string;

  const run = (input: Partial<ExecuteActivityInput>) =>
    executor.execute({
      correlationId,
      activityType: TYPE,
      changeRequestId: crId,
      stepId: STEP,
      ...input,
    });

  const records = (): ActivityRecordRow[] =>
    [...harness.store.activityRecords.values()].filter((r) => r.changeRequestId === crId);

  beforeEach(async () => {
    harness = buildTestApp();
    executor = executorOver(new FakeEventPublisher(harness.store), storePrisma(harness.store));
    const cr = await createCrWithBranch(
      {
        repositoryId: TEST_IDS.repositoryId,
        title: 'Characterize records',
        requirements: '# Characterize\n',
      },
      'tester',
    );
    crId = cr.id;
    correlationId = `corr_${fakeUuid()}`;
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('a send-back opens a new record at cycle 2 under the same step id', async () => {
    await run({ cycle: 1 });
    await run({ cycle: 2 });

    const [first, second] = records();
    expect(records()).toHaveLength(2);
    expect(keyOf(first)).toBe(`${STEP}--${TYPE}/cycle-1`);
    expect(keyOf(second)).toBe(`${STEP}--${TYPE}/cycle-2`);
    expect(first?.id).not.toBe(second?.id);
  });

  it("a redo re-enters at cycle 1: its record has the step's first record's key exactly", async () => {
    await run({ cycle: 1 });
    await run({ cycle: 2 });
    // The redo: clear.ts reset the step's cycle to 0, so its next entry is told cycle 1 again.
    await run({ cycle: 1 });

    const keys = records().map((r) => keyOf(r));
    expect(keys).toEqual([
      `${STEP}--${TYPE}/cycle-1`,
      `${STEP}--${TYPE}/cycle-2`,
      `${STEP}--${TYPE}/cycle-1`,
    ]);
    // Two records, one key: nothing stored says which came before the redo (plan D3).
    expect(records()[0]?.id).not.toBe(records()[2]?.id);
    expect(keys[0]).toBe(keys[2]);
  });

  it('a panel: each member keyed `~m<n>`, the consolidator in the step’s own key, all one cycle', async () => {
    // The members through the executor, each running the agent the workflow names.
    for (const key of ['m1', 'm2']) {
      await run({ cycle: 2, panel: { role: 'member', key, agentId: TEST_IDS.nullAgentId } });
    }
    expect(records().map((r) => keyOf(r))).toEqual([
      `${STEP}--${TYPE}~m1/cycle-2`,
      `${STEP}--${TYPE}~m2/cycle-2`,
    ]);
    expect(records().map((r) => r.inputData?.['panel'])).toEqual([
      { role: 'member', key: 'm1' },
      { role: 'member', key: 'm2' },
    ]);
    // The consolidator's key, by the executor's own composition (`runStepId` + `stepKey`): no
    // suffix, so it is the single agent's key (its run is pinned in review-panels-executor.spec).
    const consolidator = {
      correlationId,
      activityType: TYPE,
      changeRequestId: crId,
      stepId: STEP,
      cycle: 2,
      panel: {
        role: 'consolidator',
        agentId: TEST_IDS.nullAgentId,
        assignmentId: 'row',
        level: 2,
        memberRecordIds: records().map((r) => r.id),
        panelKeys: ['m1', 'm2'],
      },
    } as ExecuteActivityInput;
    expect(stepKey(await runStepId(consolidator, 'unused'), 2)).toBe(`${STEP}--${TYPE}/cycle-2`);
  });

  it('a resume is a new dispatch: a new record id, so a new record, at the same step key', async () => {
    // What the activity wrapper persists: the record id of workflowId/activityId.
    const first = activityRecordIdFor({
      activityId: '7',
      workflowExecution: { workflowId: `cr-${crId}`, runId: 'r' },
    });
    const resumed = activityRecordIdFor({
      activityId: '8',
      workflowExecution: { workflowId: `cr-${crId}`, runId: 'r' },
    });
    if (first === null || resumed === null) throw new Error('expected record ids');
    expect(resumed).not.toBe(first);

    await run({ cycle: 1, recordId: first, attempt: 1 });
    await run({ cycle: 1, recordId: resumed, attempt: 1 });

    expect(records().map((r) => [r.id, keyOf(r), r.attemptNumber])).toEqual([
      [first, `${STEP}--${TYPE}/cycle-1`, 1],
      [resumed, `${STEP}--${TYPE}/cycle-1`, 1],
    ]);
  });

  it('a Temporal retry updates the same record: one row, attempt bumped, key and creation kept', async () => {
    const id = activityRecordIdFor({
      activityId: '7',
      workflowExecution: { workflowId: `cr-${crId}`, runId: 'r' },
    });
    // Temporal's attempt is not an input to the id: the retry derives the same one.
    expect(
      activityRecordIdFor({
        activityId: '7',
        workflowExecution: { workflowId: `cr-${crId}`, runId: 'r' },
      }),
    ).toBe(id);
    if (id === null) throw new Error('expected a record id');

    await run({ cycle: 2, recordId: id, attempt: 1 });
    const created = harness.store.activityRecords.get(id)?.createdAt;
    await run({ cycle: 2, recordId: id, attempt: 2 });

    expect(records()).toHaveLength(1);
    const row = harness.store.activityRecords.get(id);
    expect(row?.attemptNumber).toBe(2);
    expect(keyOf(row)).toBe(`${STEP}--${TYPE}/cycle-2`);
    expect(row?.createdAt).toBe(created);
  });
});
