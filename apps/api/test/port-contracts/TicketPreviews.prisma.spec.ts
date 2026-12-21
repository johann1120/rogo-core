import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { PrismaTicketPreviews } from '../../src/product/infrastructure/data/prisma/PrismaTicketPreviews.js';
import { productPrismaStub } from './product-stores.prisma-stub.js';
import { describeTicketPreviews } from './TicketPreviews.contract.js';

describeTicketPreviews(
  'Prisma client stub',
  () => new PrismaTicketPreviews(productPrismaStub().db),
);
it('expires unversioned previews before decoding them', async () => {
  const { db } = productPrismaStub();
  const connectionId = randomUUID();
  const id = randomUUID();
  await db.$transaction(async (tx) =>
    tx.productTicketPreview.create({
      data: {
        connectionId,
        id,
        ticketId: '501',
        createdAt: new Date(),
        resumed: false,
        digest: 'old',
        payload: { document: {}, verdict: null },
      },
    }),
  );
  expect(await new PrismaTicketPreviews(db).get(connectionId, id)).toBeNull();
});
