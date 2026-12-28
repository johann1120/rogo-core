import { z } from 'zod';
import {
  boardFailures,
  TicketBoardError,
  type TicketBoardFailure,
  type TicketBoardFailureDetails,
} from '../../core/ports/TicketBoards.port.js';

const extension = z.object({
  code: z.string().optional(),
  retry_in_seconds: z.number().nonnegative().optional(),
  request_id: z.string().optional(),
  column_id: z.string().optional(),
  error_data: z.unknown().optional(),
});
const envelope = z.object({
  data: z.unknown().optional(),
  extensions: z.object({ request_id: z.string().optional() }).nullish(),
  errors: z.array(z.object({ extensions: extension.nullish() })).nullish(),
});

const known = new Map<string, TicketBoardFailure>();
function register(category: TicketBoardFailure, codes: string[]) {
  for (const code of codes) known.set(code.toLowerCase(), category);
}
register('rejected_value', [
  'ColumnValueException',
  'InvalidColumnIdException',
  'ColumnValueError',
  'InvalidColumnValueException',
  'InvalidLabelException',
  'InvalidStatusLabelException',
  'CorrectedValueException',
  'ColumnValueInvalidException',
  'InvalidDropdownLabelException',
  'ColumnNotFoundException',
  'InvalidArgumentException',
  'InvalidColumnException',
]);
register('not_found', [
  'ResourceNotFoundException',
  'ItemNotFoundException',
  'InvalidItemIdException',
]);
register('refused', [
  'UserUnauthorizedException',
  'UserUnauthorizedError',
  'PERMISSION_DENIED',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'UnauthorizedException',
  'InvalidTokenException',
  'InvalidBoardIdException',
  'BoardNotFoundException',
  'USER_ACCESS_DENIED',
]);
register('rate_limited', [
  'COMPLEXITY_BUDGET_EXHAUSTED',
  'ComplexityException',
  'RATE_LIMIT_EXCEEDED',
  'DAILY_LIMIT_EXCEEDED',
  'DAILY_LIMIT_EXCEEDED_EXCEPTION',
  'IP_RATE_LIMIT_EXCEEDED',
  'maxConcurrencyExceeded',
  'RESOURCE_EXHAUSTED',
  'MinuteLimitExceeded',
]);
register('unavailable', [
  'InternalServerError',
  'INTERNAL_SERVER_ERROR',
  'ServiceUnavailableException',
  'API_TEMPORARILY_BLOCKED',
  'API_TEMPORARILY_UNAVAILABLE',
  'BoardLockedException',
]);

function requestId(value: string | null | undefined) {
  return value && /^[a-zA-Z0-9_-]{1,100}$/.test(value) ? { providerRequestId: value } : {};
}
function classification(
  error: z.infer<typeof extension> | null | undefined,
  target: TicketBoardFailureDetails,
) {
  const code = error?.code;
  const listed = code ? known.get(code.toLowerCase()) : undefined;
  let category = listed ?? 'invalid_reply';
  if (category === 'not_found' && !target.itemId && !target.itemIds) category = 'refused';
  if (!listed && error?.retry_in_seconds !== undefined) category = 'rate_limited';
  const data = z.object({ column_id: z.string() }).safeParse(error?.error_data);
  const columnId = error?.column_id ?? data.data?.column_id;
  const details = {
    errorCode: listed && code ? code : 'unlisted',
    ...(columnId && target.columnIds?.includes(columnId) && { columnId }),
    ...requestId(error?.request_id),
  };
  return { category, details, retry: error?.retry_in_seconds };
}

function httpFailure(status: number): TicketBoardFailure | undefined {
  if (status === 429 || status === 409) return 'rate_limited';
  if (status === 401 || status === 403) return 'refused';
  if (status === 408 || status === 504) return 'timeout';
  if (status >= 500) return 'unavailable';
  return undefined;
}

export async function readMondayReply(response: Response, target: TicketBoardFailureDetails) {
  const header = requestId(
    response.headers.get('x-request-id') ?? response.headers.get('request-id'),
  );
  const fatal = httpFailure(response.status);
  const raw: unknown = await response.json().catch(() => {
    if (fatal) return null;
    throw new TicketBoardError('invalid_reply', 'Monday answered without JSON.', {
      ...target,
      ...header,
    });
  });
  const result = envelope.safeParse(raw);
  const errors = (result.data?.errors ?? []).map((error) =>
    classification(error.extensions, target),
  );
  const issue = errors.find((error) => boardFailures.has(error.category)) ?? errors[0];
  const details = {
    ...target,
    ...header,
    ...requestId(result.data?.extensions?.request_id),
    ...issue?.details,
  };
  const category = fatal ?? issue?.category;
  if (category === 'rate_limited' && target.retry === 0) {
    const seconds = issue?.retry ?? Number(response.headers.get('retry-after'));
    if (fatal === 'rate_limited' || (Number.isFinite(seconds) && seconds > 0))
      return { retrySeconds: Number.isFinite(seconds) && seconds > 0 ? seconds : 1, details };
  }
  if (category) {
    const message =
      category === 'refused' && details.errorCode
        ? 'Monday refused the request (' + details.errorCode + ').'
        : 'Monday request failed (' + category + ').';
    throw new TicketBoardError(category, message, details);
  }
  if (!response.ok || !result.success)
    throw new TicketBoardError('invalid_reply', 'Monday returned an invalid response.', details);
  return { data: result.data.data, details };
}
