import { describe, expect, it } from 'vitest';
import { person } from '../../src/shared/core/domain/actor.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { describeWorkItemCreatorContract } from './WorkItemCreator.contract.js';
import { contractOrgDirectory, workItemInput } from './WorkItemPorts.harness.js';
import { prismaClientStubWorkItemPortsHarness } from './WorkItemPorts.prisma-client-stub.js';

describeWorkItemCreatorContract('PrismaWorkItemStore (client stub)', () =>
  Promise.resolve(prismaClientStubWorkItemPortsHarness()),
);

describe('Prisma work item create receipt transaction', () => {
  it('rolls back the item and its number when saving the receipt fails, then retries cleanly', async () => {
    const harness = prismaClientStubWorkItemPortsHarness();
    const org = contractOrgDirectory().add();
    const input = workItemInput(org, 'request');
    const operation = { opId: 'one-create', payloadDigest: 'same-payload' };
    harness.failReceipt();
    await expect(
      harness.store.create(input, person('auth0|ada'), undefined, operation),
    ).rejects.toThrow('receipt insert failed');
    expect(await harness.store.replayCreate(org.customerId, operation)).toBeNull();
    expect(await harness.store.findByIds(org.customerId, EVERYONE)).toEqual([]);
    const retry = await harness.store.create(input, person('auth0|ada'), undefined, operation);
    expect(retry.number).toBe(1);
    expect(await harness.store.replayCreate(org.customerId, operation)).toEqual(retry);
  });
});
