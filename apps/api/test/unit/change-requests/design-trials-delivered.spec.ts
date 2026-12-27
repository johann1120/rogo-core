import { readDeliveryExtensionParts, SOLUTION_DESIGN_DELIVERY } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createNullHost } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakeCoChangeIndex } from '../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';

import {
  BASE,
  type ReviseWorld,
  RUN,
  reviseDesignContract,
  reviseEngine,
  reviseWorld,
  runContext,
} from './_revise-fixture.js';

const TRIED = [
  {
    path: 'server/dashboard/overdue-count.test.ts',
    content: 'test one',
    at: '2026-12-27T03:28:00.000Z',
    results: [
      { check: 'unit', state: 'passed', output: '3 passed', at: '2026-12-27T03:29:00.000Z' },
    ],
  },
];

function seedTrials(world: ReviseWorld, recordId: string): void {
  const record = world.store.activityRecords.get(recordId);
  if (record === undefined) throw new Error(`no record ${recordId}`);
  world.store.activityRecords.set(recordId, {
    ...record,
    outputData: { ...record.outputData, experiments: TRIED },
  });
}

async function deliver(world: ReviseWorld): Promise<Record<string, unknown>> {
  const contract = await reviseDesignContract();
  const outcome = await reviseEngine(world).runActivity(
    { contract, activityRole: 'designer' },
    createNullHost('dispute'),
    runContext(world),
  );
  if (!outcome.delivered) throw new Error(outcome.message);
  return outcome.output;
}

describe('what a design tried is on the record it delivers', () => {
  let world: ReviseWorld;

  beforeEach(async () => {
    registerDecisionMemory(new FakeDecisionMemory());
    registerCoChangeIndex(new FakeCoChangeIndex());
    world = await reviseWorld();
  });

  afterEach(() => {
    world.cleanup();
    resetDecisionMemory();
    resetCoChangeIndex();
  });

  it('what this run tried is a part of its delivery, and of the stored record', async () => {
    seedTrials(world, RUN);
    const output = await deliver(world);
    expect(
      readDeliveryExtensionParts(output, 'doer', { extension: SOLUTION_DESIGN_DELIVERY })
        .experiments,
    ).toEqual(TRIED);
    expect(world.store.activityRecords.get(RUN)?.outputData?.['experiments']).toEqual(TRIED);
  });

  it('a revise that tries nothing more keeps what the delivery it revises tried', async () => {
    seedTrials(world, BASE);
    const output = await deliver(world);
    expect(output['experiments']).toEqual(TRIED);
  });

  it('a design that tried nothing has no such part', async () => {
    const output = await deliver(world);
    expect(output).not.toHaveProperty('experiments');
  });
});
