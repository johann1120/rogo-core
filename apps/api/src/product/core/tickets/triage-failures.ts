import { nameBasedUuid } from '../../../shared/core/domain/name-based-uuid.js';
import type { TicketTriageFailure } from '../ports/TicketTriageFailures.port.js';

const NOT_THE_TICKET: ReadonlySet<string> = new Set([
  'stopped',
  'board_no_token',
  'board_refused',
  'board_rate_limited',
  'board_unavailable',
  'board_timeout',
  'judge_no_model',
  'work_capped',
  'work_unknown_system',
  'work_refused',
]);

const NEEDS_A_PERSON: ReadonlySet<string> = new Set(['needs_operator']);

const CODE_UNREADABLE = 'code_unreadable';

const FAILURE_LENGTH = 80;

export function codeUnreadableFailure(repositoryIds: readonly string[]): string {
  return `${CODE_UNREADABLE}:${repositoryIds.join(',')}`.slice(0, FAILURE_LENGTH);
}

export function isSetupFault(failure: string): boolean {
  return failure === CODE_UNREADABLE || failure.startsWith(`${CODE_UNREADABLE}:`);
}

export function countsAgainstTicket(failure: string): boolean {
  return !NOT_THE_TICKET.has(failure);
}

export function nextFailure(
  previous: TicketTriageFailure | null,
  ticket: { readonly connectionId: string; readonly ticketId: string },
  failure: string,
  at: Date,
  maxAttempts: number,
): TicketTriageFailure | null {
  if (!countsAgainstTicket(failure)) return null;
  const attempts = (previous?.attempts ?? 0) + 1;
  const givesUp =
    !isSetupFault(failure) && (NEEDS_A_PERSON.has(failure) || attempts >= maxAttempts);
  return {
    connectionId: ticket.connectionId,
    ticketId: ticket.ticketId,
    attempts,
    lastFailure: failure.slice(0, FAILURE_LENGTH),
    firstFailedAt: previous?.firstFailedAt ?? at,
    lastFailedAt: at,
    givenUpAt: previous?.givenUpAt ?? (givesUp ? at : null),
    labelWritten: previous?.labelWritten ?? false,
  };
}

export function failedLabelOperationId(failure: TicketTriageFailure): string {
  return nameBasedUuid(
    'rogo.product.ticket-failed',
    `${failure.connectionId}:${failure.ticketId}:${failure.firstFailedAt.toISOString()}`,
  );
}
