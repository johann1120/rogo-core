// What a caught failure says, in one plain shape every layer can log or carry
// (_plans/failure-logging-and-diagnosis.md, 1.2). Portable: no `@temporalio`
// import, so agent execution, events, HTTP, git and core all use it; the Temporal
// layer adds what only it can recognize (shared/infrastructure/temporal/
// describe-temporal-failure.ts).
//
// The output is plain JSON — no Error instance, no undefined field — so it can
// ride in a workflow payload. A stack is included only when asked for
// (`{ stack: true }`): workflow payloads never carry one; the stack is logged on
// the activity side.

// One link of the cause chain: the error's name (or the JS type of a non-Error)
// and its message, bounded.
import { errorMessage, truncate } from '@rogo/api-schemas/primitives';

export interface FailureLink {
  type: string;
  message: string;
}

export interface FailureDescription {
  // The innermost non-empty message on the cause chain — the real reason, not the
  // wrapper's ("Activity task failed").
  message: string;
  // The type of the error that gave `message`.
  type: string;
  // Outermost first, at most MAX_CHAIN entries; when the chain is longer, the
  // outermost link and the innermost ones are kept and `chainOmitted` counts the
  // links dropped between them.
  chain: FailureLink[];
  chainOmitted?: number;
  // An `activityRecordId` met anywhere on the chain (RecordedActivityFailure carries
  // one), so the failure names its attempt's record.
  activityRecordId?: string;
  // Only with `{ stack: true }`: the innermost Error's stack, bounded.
  stack?: string;
}

export interface DescribeFailureOptions {
  stack?: boolean;
}

const MAX_CHAIN = 5;
const MAX_LINK_CHARS = 1024;
const MAX_TYPE_CHARS = 128;
const MAX_STACK_CHARS = 8192;
// How far the cause walk goes before it stops (a cycle stops it earlier).
const MAX_WALK = 32;

const NON_ERROR = 'NonError';

// The cause chain, outermost first: every Error met by following `cause`, and a
// trailing non-Error cause when the chain ends in one. Stops on a cycle and at
// MAX_WALK links. A non-Error input is a chain of itself alone.
export function causeChainOf(error: unknown): unknown[] {
  const chain: unknown[] = [error];
  const seen = new Set<unknown>([error]);
  let current: unknown = error;
  while (current instanceof Error && chain.length < MAX_WALK) {
    const cause: unknown = current.cause;
    if (cause === undefined || cause === null || seen.has(cause)) break;
    seen.add(cause);
    chain.push(cause);
    current = cause;
  }
  return chain;
}

function typeOf(link: unknown): string {
  if (link instanceof Error)
    return truncate(link.name === '' ? 'Error' : link.name, MAX_TYPE_CHARS);
  return NON_ERROR;
}

function linkOf(link: unknown): FailureLink {
  return {
    type: typeOf(link),
    message: truncate(errorMessage(link), MAX_LINK_CHARS),
  };
}

function recordIdOf(chain: unknown[]): string | undefined {
  for (const link of chain) {
    if (typeof link !== 'object' || link === null) continue;
    const id: unknown = (link as { activityRecordId?: unknown }).activityRecordId;
    if (typeof id === 'string' && id !== '') return id;
  }
  return undefined;
}

export function describeFailure(
  error: unknown,
  options: DescribeFailureOptions = {},
): FailureDescription {
  const chain = causeChainOf(error);

  // The innermost non-empty message among the Errors on the chain; a non-Error
  // input is its own String(), an Error whose chain has no message keeps
  // String(error). (Same semantics as `failureMessage` always had.)
  let message = String(error);
  let type = typeOf(error);
  let innermostError: Error | undefined;
  for (const link of chain) {
    if (!(link instanceof Error)) break;
    innermostError = link;
    if (link.message !== '') {
      message = link.message;
      type = typeOf(link);
    }
  }

  const links = chain.map((link) => linkOf(link));
  const kept =
    links.length <= MAX_CHAIN ? links : [...links.slice(0, 1), ...links.slice(-(MAX_CHAIN - 1))];

  const recordId = recordIdOf(chain);
  const stack = options.stack === true ? innermostError?.stack : undefined;
  return {
    message,
    type,
    chain: kept,
    ...(links.length > MAX_CHAIN && { chainOmitted: links.length - MAX_CHAIN }),
    ...(recordId !== undefined && { activityRecordId: recordId }),
    ...(stack !== undefined && stack !== '' && { stack: truncate(stack, MAX_STACK_CHARS) }),
  };
}
