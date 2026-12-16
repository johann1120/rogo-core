import type { Prisma, PrismaClient } from '@prisma/client';
import { canonicalJson, sha256 } from '../../../../shared/core/domain/content-digest.js';
import type { ProductWrite } from '../../../core/domain/types.js';
import { ProductError } from '../../../core/subjects/errors.js';

export type ProductDatabase = Pick<PrismaClient, '$transaction'>;
export type ProductTransaction = Prisma.TransactionClient;
// Every product command takes the same customer lock before receipts and version checks.
// The lock also orders feature deletion against link and conversion commands.
export async function productWrite<T>(
  db: ProductDatabase,
  command: string,
  input: ProductWrite,
  change: (tx: ProductTransaction) => Promise<T>,
): Promise<T> {
  const payloadDigest = sha256(canonicalJson({ command, input }));
  const lockKey = `product:${input.customerId}`;
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
    const receipt = await tx.productReceipt.findUnique({
      where: { customerId_opId: { customerId: input.customerId, opId: input.opId } },
    });
    if (receipt !== null) {
      if (receipt.payloadDigest !== payloadDigest)
        throw new ProductError('OP_MISMATCH', 'Operation id was used with another payload');
      return receipt.answer as T;
    }
    const answer = await change(tx);
    const json = JSON.parse(canonicalJson(answer)) as Prisma.InputJsonValue;
    await tx.productReceipt.create({
      data: {
        customerId: input.customerId,
        opId: input.opId,
        command,
        payloadDigest,
        answer: json,
      },
    });
    return JSON.parse(canonicalJson(answer)) as T;
  });
}
