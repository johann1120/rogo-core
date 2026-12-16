import type { IProductReceipts } from '../../../core/ports/ProductReceipts.port.js';
import { type ProductDatabase, productWrite } from './product-write.js';
export class PrismaProductReceipts implements IProductReceipts {
  constructor(private readonly db: ProductDatabase) {}
  remember(input: Parameters<IProductReceipts['remember']>[0], value: unknown) {
    return productWrite(this.db, 'product.remember', input, () => Promise.resolve(value));
  }
  async get(customerId: string, opId: string) {
    return this.db.$transaction(async (tx) => {
      const row = await tx.productReceipt.findUnique({
        where: { customerId_opId: { customerId, opId } },
      });
      return row === null ? null : { ...row, createdAt: row.createdAt.toISOString() };
    });
  }
}
