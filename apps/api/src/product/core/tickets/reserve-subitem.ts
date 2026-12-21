import type { TicketBoardConnection } from '../ports/TicketBoardConnections.port.js';
import type { TicketBoards } from '../ports/TicketBoards.port.js';
import type { TicketWorkLinks } from '../ports/TicketWorkLinks.port.js';
import { createOnce, type SubitemOperation } from './board-writes.js';

export interface SubitemDeps {
  readonly links: TicketWorkLinks;
  readonly boards: Pick<
    TicketBoards,
    'createSubitem' | 'subitemsOf' | 'itemsCreatedSince' | 'createItem'
  >;
  readonly maxNewItemsPerDay: (customerId: string) => Promise<number>;
  readonly now?: () => Date;
}

export async function reserveSubitem(
  deps: SubitemDeps,
  connection: TicketBoardConnection,
  operation: SubitemOperation,
  origin: { ticketId: string | null; workItemId: string | null; open: boolean },
) {
  const max = await deps.maxNewItemsPerDay(connection.customerId);
  const now = deps.now?.() ?? new Date();
  const key = operation.id;
  const connectionId = connection.id;
  const link = await deps.links.change(
    connectionId,
    key,
    (current) =>
      current ?? {
        ...origin,
        key,
        connectionId,
        createdAt: now,
        attemptedAt: now,
        parentItemId: operation.parentItemId,
        groupId: operation.parentItemId === null ? operation.groupId : null,
        moduleItemId: operation.draft.moduleItemId,
        devItemId: null,
        proposalId: null,
        decision: null,
        mirroredStatus: null,
        linkPosted: false,
        needsOperator: false,
      },
    { max, since: new Date(now.getTime() - 86_400_000) },
  );
  if (!link) return { kind: 'work_capped' as const };
  if (link.needsOperator) return { kind: 'needs_operator' as const };
  if (link.devItemId) return { kind: 'created' as const, id: link.devItemId };
  const destination = reservedDestination(link);
  const result = await createOnce(
    deps.boards,
    connection,
    { id: key, draft: operation.draft, ...destination },
    link.attemptedAt ?? link.createdAt,
    now,
  );
  await deps.links.change(connectionId, key, (current) => {
    if (!current || current.devItemId) return null;
    return result.kind === 'created'
      ? { ...current, devItemId: result.id }
      : { ...current, needsOperator: true, open: false };
  });
  return result;
}

function reservedDestination(link: { parentItemId: string | null; groupId: string | null }) {
  if (link.parentItemId !== null) return { parentItemId: link.parentItemId };
  if (!link.groupId) throw new Error('Missing reservation destination');
  return { parentItemId: null, groupId: link.groupId };
}
