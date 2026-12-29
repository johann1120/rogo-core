import { DomainError } from '../../../shared/core/domain/errors.js';

export type ProductRefusal =
  | 'NOT_FOUND'
  | 'OP_MISMATCH'
  | 'STALE'
  | 'HAS_WORK_ITEMS'
  | 'HAS_FEATURES'
  | 'HAS_CHILDREN'
  | 'INVALID_PARENT'
  | 'SYNC_CONFLICT'
  | 'SYNC_PENDING'
  | 'ALREADY_CONVERTED'
  | 'TOO_MANY'
  | 'NAME_TAKEN'
  | 'FILE_IN_TEXT'
  // A plan's filing (_plans/plans-in-rogo-work-units.md, 5.1 and 5.6): its check has errors, or
  // an earlier version of the plan file has open work items.
  | 'PLAN_NOT_CLEAN'
  | 'PLAN_CHANGED';
export class ProductError extends DomainError {
  constructor(
    readonly code: ProductRefusal,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ProductError';
  }
}
