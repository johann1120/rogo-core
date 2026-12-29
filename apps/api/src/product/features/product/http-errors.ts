import { IntakeActionError } from '../../../change-requests/core/ports/IntakeActions.port.js';
import { OrgWriteError } from '../../../organization/core/ports/OrgWrites.port.js';
import { attachmentHttpError } from '../../../shared/features/_shared/attachment-errors.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  WorkItemOperationMismatch,
  WorkItemProblemsError,
} from '../../../work-tracking/core/ports/WorkItemCreator.port.js';
import { ProductError } from '../../core/subjects/errors.js';

export function productErrorOf(error: unknown): unknown {
  if (error instanceof OrgWriteError)
    return new HttpError(
      error.code === 'NOT_FOUND' ? 404 : 409,
      error.code,
      error.message,
      undefined,
      { cause: error },
    );
  if (error instanceof WorkItemProblemsError)
    return new HttpError(
      422,
      'VALIDATION_FAILED',
      error.message,
      { problems: error.problems },
      { cause: error },
    );
  if (error instanceof WorkItemOperationMismatch)
    return new HttpError(409, error.code, error.message, undefined, { cause: error });
  if (error instanceof IntakeActionError)
    return new HttpError(error.status, error.code, error.message, error.details, { cause: error });
  if (!(error instanceof ProductError)) return attachmentHttpError(error) ?? error;
  const statuses = { NOT_FOUND: 404, TOO_MANY: 422 };
  const status = new Map<string, number>(Object.entries(statuses)).get(error.code) ?? 409;
  return new HttpError(status, error.code, error.message, error.details, { cause: error });
}
export async function productReply<T>(act: () => Promise<T>): Promise<T> {
  try {
    return await act();
  } catch (error) {
    throw productErrorOf(error);
  }
}
