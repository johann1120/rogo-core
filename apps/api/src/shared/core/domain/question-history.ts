import { randomUUID } from 'node:crypto';
import { correlationStore, getLogger } from '../../../logger.js';

import { nameBasedUuid } from './name-based-uuid.js';

export function questionTraceOwnerId(sessionId: string, repositoryId: string): string {
  return nameBasedUuid('rogo.repository-question', JSON.stringify([sessionId, repositoryId]));
}

const identifiers = [
  'sweepId',
  'eventId',
  'changeRequestId',
  'customerId',
  'productId',
  'boardId',
  'developmentBoardId',
  'connectionId',
  'ticketId',
  'attemptId',
  'questionId',
  'repositoryId',
  'sessionId',
  'callId',
  'agentId',
  'model',
  'harness',
  'revision',
  'mapRevision',
  'operationId',
  'itemId',
  'workItemId',
  'linkId',
  'proposalId',
  'requestId',
  'columnId',
  'attachmentId',
  'developmentItemId',
  'trigger',
  'assignment',
  'origin',
  'code',
  'action',
  'cause',
  'unit',
  'limitName',
  'outcome',
  'eligibleAt',
  'updatedAt',
  'nextCheck',
  'cutoff',
  'providerRequestId',
  'errorCode',
] as const;
const counters = [
  'attempt',
  'retry',
  'retryCount',
  'elapsedMs',
  'limitMs',
  'waitMs',
  'bytes',
  'count',
  'page',
  'pages',
  'skipped',
  'total',
  'remaining',
  'before',
  'after',
  'requested',
  'limit',
  'used',
  'limitBytes',
  'resultCount',
  'configuredLimit',
  'effectiveLimit',
  'durationMs',
  'timeoutMs',
  'accepted',
  'rejected',
] as const;
const lists = [
  'aliases',
  'moduleIds',
  'columnIds',
  'repositoryIds',
  'attachmentIds',
  'completed',
  'pending',
  'itemIds',
] as const;
const flags = [
  'duplicate',
  'truncated',
  'enabled',
  'locked',
  'submitted',
  'fallback',
  'reused',
  'hasMore',
] as const;
type Fields = Partial<
  Record<(typeof identifiers)[number], string | null | undefined> &
    Record<(typeof counters)[number], number | undefined> &
    Record<(typeof lists)[number], readonly string[] | undefined> &
    Record<(typeof flags)[number], boolean | undefined>
>;
type HistoryEvent = Fields & {
  stage: string;
  operation: string;
  result: 'started' | 'ok' | 'failed' | 'refused' | 'skipped' | 'cancelled' | 'pending';
};

const keys = new Set<string>([
  ...identifiers,
  ...counters,
  ...lists,
  ...flags,
  'stage',
  'operation',
  'result',
]);
const historyFrame = Symbol('history');
interface HistoryFrame {
  [historyFrame]?: { fields: Fields; clock: { sequence: number; start: number; streamId: string } };
}

function currentHistory() {
  const context: HistoryFrame & object = correlationStore.getStore() ?? {};
  const { [historyFrame]: frame } = context;
  return frame;
}

export function withHistory<T>(fields: Fields, run: () => T): T {
  const current = correlationStore.getStore();
  const parent = currentHistory();
  const context = {
    correlationId: 'repository.history',
    requestId: randomUUID(),
    ...current,
    [historyFrame]: {
      fields: { sweepId: current?.sweepRunId, ...parent?.fields, ...fields },
      clock: parent?.clock ?? { sequence: 0, start: Date.now(), streamId: randomUUID() },
    },
  };
  return correlationStore.run(context, run);
}

export function historyEvent(event: HistoryEvent): void {
  const current = currentHistory();
  const fields = { ...current?.fields, ...event };
  const now = Date.now();
  const history = {
    ...Object.fromEntries(
      Object.entries(fields).filter(([key, value]) => value !== undefined && keys.has(key)),
    ),
    streamId: current?.clock.streamId ?? randomUUID(),
    sequence: current ? ++current.clock.sequence : 1,
    at: new Date(now).toISOString(),
    elapsedMs: fields.elapsedMs ?? (current ? now - current.clock.start : 0),
  };
  getLogger().info({ history }, 'repository.history');
}
