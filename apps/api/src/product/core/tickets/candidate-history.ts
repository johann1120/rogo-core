import { historyEvent } from '../../../shared/core/domain/question-history.js';
import type { TicketBoardConnection } from '../ports/TicketBoardConnections.port.js';
import type { TicketBoards, TicketCandidates } from '../ports/TicketBoards.port.js';
import type { TicketTriageFailure } from '../ports/TicketTriageFailures.port.js';

const recent = new WeakMap<TicketBoards, Map<string, Map<string, string>>>();

export function settledTickets(
  boards: TicketBoards,
  connection: TicketBoardConnection,
  found: TicketCandidates,
  failures: ReadonlyMap<string, TicketTriageFailure>,
  minutes: number,
  now: number,
) {
  const { customerId, id: connectionId, ticketsBoardId: boardId, triageFrom } = connection;
  const scope = { customerId, connectionId, boardId, cutoff: triageFrom.toISOString() };
  const byConnection = recent.get(boards) ?? new Map<string, Map<string, string>>();
  const last = byConnection.get(connectionId);
  const current = new Map<string, string>();
  function record(
    ticketId: string,
    cause: string,
    action: string,
    updatedAt?: Date,
    eligibleAt?: number,
  ) {
    current.set(ticketId, cause);
    if (last?.get(ticketId) === cause) return;
    historyEvent({
      ...scope,
      stage: 'eligibility',
      operation: 'candidate',
      ticketId,
      updatedAt: updatedAt?.toISOString(),
      cause,
      ...(eligibleAt !== undefined && { eligibleAt: new Date(eligibleAt).toISOString() }),
      result: cause === 'eligible' ? 'ok' : 'skipped',
      action,
    });
  }
  for (const item of found.skipped) {
    if (failures.get(item.id)?.givenUpAt)
      record(item.id, 'attempts_exhausted', 'operator', item.updatedAt);
    else record(item.id, item.reason, 'none', item.updatedAt);
  }
  const settled = found.candidates.filter((candidate) => {
    const { id, updatedAt } = candidate;
    const failure = failures.get(id);
    if (failure?.givenUpAt && !failure.labelWritten) {
      record(id, 'attempts_exhausted', 'operator', updatedAt);
      return false;
    }
    const eligibleAt = updatedAt.getTime() + minutes * 60_000;
    const ready = eligibleAt <= now;
    record(
      id,
      ready ? 'eligible' : 'waiting_after_edit',
      ready ? 'evaluate' : 'next_sweep',
      updatedAt,
      eligibleAt,
    );
    return ready;
  });
  for (const failure of failures.values())
    if (failure.givenUpAt && !current.has(failure.ticketId))
      record(failure.ticketId, 'attempts_exhausted', 'operator');
  byConnection.set(connectionId, current);
  recent.set(boards, byConnection);
  historyEvent({
    ...scope,
    stage: 'poll',
    operation: 'candidates',
    result: 'ok',
    pages: found.pages,
    truncated: found.truncated,
    count: settled.length,
    total: current.size,
    skipped: current.size - settled.length,
  });
  return settled;
}
