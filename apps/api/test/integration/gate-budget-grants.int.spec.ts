import type { CrStateInput, GrantGateBudgetBody } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCrStateProjection } from '../../src/change-requests/core/ports/CrStateProjection.port.js';
import { acceptInput } from '../../src/change-requests/core/state/index.js';
import { grantGateBudget } from '../../src/change-requests/features/control.js';
import { getWorkflowEngine } from '../../src/shared/core/ports/WorkflowEngine.port.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import {
  controlPark,
  installProjectedInputUpdates,
  projectControlState,
  TEST_STATE_STEP,
} from '../_helpers/cr-state-controls.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

let h: TestHarness;
let crId: string;
let grant: GrantGateBudgetBody;

beforeEach(async () => {
  h = buildTestApp();
  installProjectedInputUpdates(h.store);
  const cr = await createCrWithBranch(
    { repositoryId: TEST_IDS.repositoryId, title: 'Grant exact gate budget', requirements: 'r' },
    'operator',
  );
  crId = cr.id;
  const park = {
    ...controlPark('error', 'budget'),
    kind: 'exhausted' as const,
    cycle: 5,
    allowedInputs: ['grant_rounds', 'override', 'redo'] as const,
    exhaustedBudget: 'checks' as const,
  };
  const state = await projectControlState(h.store, crId);
  state.park = { ...park, allowedInputs: [...park.allowedInputs] };
  const step = new Map(Object.entries(state.steps)).get(TEST_STATE_STEP);
  if (step === undefined) throw new Error('missing fixture step');
  step.kind = 'gate_cycle';
  step.cycle = 5;
  state.position.cycle = 5;
  state.position.gateAt = 'exhausted';
  Reflect.set(state.gates, TEST_STATE_STEP, {
    cycle: 5,
    at: 'exhausted',
    reviewRounds: 0,
    checkFailures: 5,
    roundAllowance: 5,
    baseRoundAllowance: 5,
    checkAllowance: 5,
    exhaustedBudget: 'checks',
    exhaustedResumeAt: 'revise',
    decisions: {},
    recordIds: [],
    accumulatedRecordIds: [],
    reviseRecordIds: [],
    failedListRef: null,
    escalationPublished: false,
    mustFixOutstanding: false,
    noVerdictRef: null,
    producerPanelSeats: [],
    outcome: 'exhausted',
    overrideRef: null,
  });
  state.seq += 1;
  await getCrStateProjection().project(state, 'grant-fixture');
  grant = {
    budget: 'checks',
    rounds: 1,
    expected: {
      generation: state.generation,
      parkId: park.id,
      stepKey: TEST_STATE_STEP,
      cycle: 5,
    },
  };
  h.store.sentUpdates.length = 0;
});
afterEach(resetAllPorts);

describe('exact exhausted budget grant', () => {
  it('delivers the observed lane and retains canonical counts and failed-list state', async () => {
    await expect(grantGateBudget(crId, grant, 'operator')).resolves.toEqual({
      workflowId: `cr-${crId}`,
    });
    expect(h.store.sentUpdates).toHaveLength(1);
    expect(h.store.sentUpdates[0]?.args[0]).toMatchObject({
      kind: 'grant_rounds',
      budget: 'checks',
      rounds: 1,
      parkId: grant.expected.parkId,
      generation: 0,
      position: { stepKey: TEST_STATE_STEP, cycle: 5 },
    });
    expect(
      new Map(Object.entries(h.store.crProjections.get(crId)?.state.gates ?? {})).get(
        TEST_STATE_STEP,
      ),
    ).toMatchObject({
      reviewRounds: 0,
      checkFailures: 5,
      checkAllowance: 5,
    });
  });

  it.each([
    { generation: 1 },
    { parkId: 'later-park' },
    { stepKey: 'cr/later-gate' },
    { cycle: 2 },
  ])('refuses a stale observed identity %j without delivery', async (expected) => {
    await expect(
      grantGateBudget(crId, { ...grant, expected: { ...grant.expected, ...expected } }, 'operator'),
    ).rejects.toThrow('park-changed');
    expect(h.store.sentUpdates).toEqual([]);
  });

  it('refuses the other lane', async () => {
    await expect(grantGateBudget(crId, { ...grant, budget: 'review' }, 'operator')).rejects.toThrow(
      'wrong-exhausted-budget',
    );
    expect(h.store.sentUpdates).toEqual([]);
  });

  it('refuses an overflowing allowance', async () => {
    await expect(
      grantGateBudget(crId, { ...grant, rounds: Number.MAX_SAFE_INTEGER }, 'operator'),
    ).rejects.toThrow('invalid-round-grant');
    expect(h.store.sentUpdates).toEqual([]);
  });

  it('does not retarget a grant if the park changes during delivery', async () => {
    const update = vi.spyOn(getWorkflowEngine(), 'update');
    update.mockImplementationOnce(async <T>(input: { args: unknown[] }): Promise<T> => {
      const state = structuredClone(h.store.crProjections.get(crId)?.state);
      if (state?.park == null) throw new Error('missing fixture park');
      state.park.id = 'later-park';
      const accepted = acceptInput(state, input.args[0] as CrStateInput);
      await getCrStateProjection().project(accepted.state, 'moved-park');
      return accepted.receipt as T;
    });
    await expect(grantGateBudget(crId, grant, 'operator')).rejects.toThrow('park_mismatch');
    expect(update).toHaveBeenCalledOnce();
    expect(h.store.crProjections.get(crId)?.state.inputs).toEqual([]);
  });

  it('reuses one immutable source on repeated clicks before park retirement', async () => {
    await grantGateBudget(crId, grant, 'operator');
    await grantGateBudget(crId, grant, 'operator');
    expect(h.store.crProjections.get(crId)?.state.inputs).toHaveLength(1);
    expect(h.store.sentUpdates[0]?.updateId).toBe(h.store.sentUpdates[1]?.updateId);
  });

  it('validates the HTTP request and defaults to one additional failure', async () => {
    const response = await request(h.app)
      .post(`/api/change-requests/${crId}/grant-rounds`)
      .set('x-test-user', 'operator@example.com')
      .send({ budget: grant.budget, expected: grant.expected });
    expect(response.status).toBe(202);
    expect(h.store.sentUpdates[0]?.args[0]).toMatchObject({ kind: 'grant_rounds', rounds: 1 });
  });

  it.each([
    0,
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
  ])('rejects invalid HTTP rounds %s', async (rounds) => {
    const response = await request(h.app)
      .post(`/api/change-requests/${crId}/grant-rounds`)
      .set('x-test-user', 'operator@example.com')
      .send({ ...grant, rounds });
    expect(response.status).toBe(400);
    expect(h.store.sentUpdates).toEqual([]);
  });
});
