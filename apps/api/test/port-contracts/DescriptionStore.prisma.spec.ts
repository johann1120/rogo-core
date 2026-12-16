import { describe, expect, it } from 'vitest';
import { PrismaDescriptionStore } from '../../src/product/infrastructure/data/prisma/PrismaDescriptionStore.js';
import { describeDescriptionStoreContract, descriptionWrite } from './DescriptionStore.contract.js';
import { productContentClientStub } from './ProductContent.client-stub.js';

describeDescriptionStoreContract(
  'PrismaDescriptionStore (client stub)',
  () => new PrismaDescriptionStore(productContentClientStub()),
);
describe('PrismaDescriptionStore transaction', () => {
  it('rolls back the current body and receipt when inserting its revision fails', async () => {
    const db = productContentClientStub();
    const port = new PrismaDescriptionStore(db);
    const input = descriptionWrite();
    db.failRevision();
    await expect(port.write(input)).rejects.toThrow('revision insert failed');
    expect(await port.get(input.customerId, input.subject)).toBeNull();
    expect(await port.revisions(input.customerId, input.subject)).toEqual([]);
    expect((await port.write(input)).revision).toBe(1);
  });
});

describe('PrismaDescriptionStore attachment retention', () => {
  it('atomically queues the revision pin and subject link, and receipts do not duplicate them', async () => {
    const db = productContentClientStub();
    const port = new PrismaDescriptionStore(db);
    const file = '00000000-0000-4000-8000-000000000001';
    const input = descriptionWrite({ body: `![proof](attachment:${file})` });
    db.failRevision();
    await expect(port.write(input)).rejects.toThrow('revision insert failed');
    expect(db.attachmentOps()).toEqual([]);
    await port.write(input);
    const history = await port.revisions(input.customerId, input.subject);
    expect(db.attachmentOps()).toMatchObject([
      { fileIds: [file], op: 'link', toKind: 'description_revision', toId: history[0]?.id },
      { fileIds: [file], op: 'link', toKind: input.subject.kind, toId: input.subject.id },
    ]);
    await port.write(input);
    await port.write({ ...input, opId: 'no-op', baseRevision: 1 });
    expect(db.attachmentOps()).toHaveLength(2);
  });
});
