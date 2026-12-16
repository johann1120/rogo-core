import { isRecord } from '@rogo/api-schemas/primitives';
import type { ProductReceipt } from '../domain/types.js';
import { ProductError } from '../subjects/errors.js';

// The resolved product id is derived from the answer on replay. Looking up the
// project first would lose a committed answer if that project moved or vanished.
export function productIdFromReceipt(receipt: ProductReceipt, command: string): string {
  if (receipt.command !== command)
    throw new ProductError('OP_MISMATCH', 'Operation id was used with another command');
  if (!isRecord(receipt.answer) || typeof receipt.answer['productId'] !== 'string') {
    throw new Error('Product receipt has no product id');
  }
  return receipt.answer['productId'];
}

export function requireVersion(current: { version: number }, baseVersion: number): void {
  if (current.version !== baseVersion) throw new ProductError('STALE', 'Subject changed', current);
}
