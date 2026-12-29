import {
  type AttachmentRefusal,
  AttachmentRefusedError,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import { HttpError } from './httpErrors.js';

const STATUS: Record<AttachmentRefusal, number> = {
  NOT_FOUND: 404,
  EMPTY: 400,
  TOO_LARGE: 413,
  UNSUPPORTED_TYPE: 415,
  CONTENT_MISMATCH: 415,
  UNSAFE_ARCHIVE: 422,
  LINKED: 409,
  TOO_MANY: 422,
};

export function attachmentHttpError(error: unknown): HttpError | null {
  if (!(error instanceof AttachmentRefusedError)) return null;
  return new HttpError(STATUS[error.refusal], error.refusal, error.message, undefined, {
    retriable: false,
    cause: error,
  });
}
