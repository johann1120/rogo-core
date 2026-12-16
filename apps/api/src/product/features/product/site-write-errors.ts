import type { SiteReason } from '@rogo/site-api';
import { IntakeActionError } from '../../../change-requests/core/ports/IntakeActions.port.js';
import { SiteError } from '../../../platform/features/middleware/site-errors.js';
import { AttachmentRefusedError } from '../../../work-tracking/core/ports/Attachments.port.js';
import {
  type RequestWriteRefusal,
  RequestWriteRefused,
} from '../../../work-tracking/core/ports/RequestWrites.port.js';
import {
  WorkItemOperationMismatch,
  WorkItemProblemsError,
} from '../../../work-tracking/core/ports/WorkItemCreator.port.js';
import { SiteWriteRefused } from '../../core/site/site-writes.js';
import { ProductError } from '../../core/subjects/errors.js';

const REQUEST_REASONS = new Map<RequestWriteRefusal, SiteReason>([
  ['OPERATION_REUSED', 'operation_reused'],
  ['FILE_TOO_LARGE', 'file_too_large'],
  ['FILE_TYPE', 'file_type'],
  ['TOO_MANY_FILES', 'too_many_files'],
  ['NOT_ORDERABLE', 'not_orderable'],
  ['ORDER_LOOP', 'order_loop'],
]);

const FILE_REASONS = new Map<string, SiteReason>([
  ['TOO_LARGE', 'file_too_large'],
  ['UNSUPPORTED_TYPE', 'file_type'],
  ['CONTENT_MISMATCH', 'file_type'],
  ['TOO_MANY', 'too_many_files'],
]);

const PRODUCT_REASONS = new Map<string, SiteReason>([
  ['OP_MISMATCH', 'operation_reused'],
  ['STALE', 'stale_version'],
  ['NAME_TAKEN', 'name_taken'],
  ['HAS_WORK_ITEMS', 'area_in_use'],
  ['HAS_FEATURES', 'area_in_use'],
  ['HAS_CHILDREN', 'area_in_use'],
]);

function invalid(reason: SiteReason | undefined, cause: unknown): SiteError {
  return new SiteError('INVALID', undefined, reason === undefined ? {} : { reason }, { cause });
}

function closedLevel(details: unknown): boolean {
  return (
    typeof details === 'object' && details !== null && ('enforced' in details || 'gaps' in details)
  );
}

function productRefusal(error: ProductError): SiteError {
  if (error.code === 'NOT_FOUND')
    return new SiteError('NOT_FOUND', undefined, {}, { cause: error });
  if (error.code === 'SYNC_CONFLICT' && closedLevel(error.details))
    return invalid('area_level_closed', error);
  return invalid(PRODUCT_REASONS.get(error.code), error);
}

export function siteWriteErrorOf(error: unknown): unknown {
  if (error instanceof SiteWriteRefused)
    return error.code === 'NOT_FOUND'
      ? new SiteError('NOT_FOUND', undefined, {}, { cause: error })
      : invalid(error.reason, error);
  if (error instanceof RequestWriteRefused)
    return invalid(REQUEST_REASONS.get(error.refusal), error);
  if (error instanceof AttachmentRefusedError)
    return invalid(FILE_REASONS.get(error.refusal), error);
  if (error instanceof ProductError) return productRefusal(error);
  if (error instanceof WorkItemOperationMismatch) return invalid('operation_reused', error);
  if (error instanceof WorkItemProblemsError) return invalid(undefined, error);
  if (error instanceof IntakeActionError && error.status < 500)
    return error.status === 404
      ? new SiteError('NOT_FOUND', undefined, {}, { cause: error })
      : invalid(undefined, error);
  return error;
}

export async function siteWrite<T>(act: () => Promise<T>): Promise<T> {
  try {
    return await act();
  } catch (error) {
    throw siteWriteErrorOf(error);
  }
}
