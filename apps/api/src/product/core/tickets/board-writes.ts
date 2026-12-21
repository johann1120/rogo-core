import type { BoardAccess, SubitemDraft, TicketBoards } from '../ports/TicketBoards.port.js';

const REPLAY_WINDOW_MS = 30 * 60 * 1000;

export type SubitemOperation = (
  | { parentItemId: string }
  | { parentItemId: null; groupId: string }
) & {
  readonly id: string;

  readonly draft: SubitemDraft;
};

export async function createOnce(
  boards: Pick<TicketBoards, 'createSubitem' | 'subitemsOf' | 'itemsCreatedSince' | 'createItem'>,
  connection: BoardAccess,
  operation: SubitemOperation,
  attemptedAt: Date,
  now: Date,
) {
  const { parentItemId, draft, id } = operation;
  if (now.getTime() - attemptedAt.getTime() >= REPLAY_WINDOW_MS) {
    const candidates =
      parentItemId === null
        ? await boards.itemsCreatedSince(connection, operation.groupId, attemptedAt)
        : await boards.subitemsOf(connection, parentItemId, attemptedAt);
    return { kind: 'needs_operator' as const, candidates };
  }
  const created =
    parentItemId === null
      ? await boards.createItem(connection, draft, operation.groupId, id)
      : await boards.createSubitem(connection, parentItemId, draft, id);
  return { kind: 'created' as const, id: created.id };
}

export async function postOnce(
  boards: Pick<TicketBoards, 'comment' | 'updatesSince' | 'me'>,
  connection: BoardAccess,
  itemId: string,
  operation: {
    readonly id: string;
    readonly body: string;
    readonly mentionUserIds: readonly string[];
  },
  resumeFrom: Date | null,
) {
  if (resumeFrom) {
    const updates = await boards.updatesSince(
      connection,
      itemId,
      new Date(resumeFrom.getTime() - 5000),
    );
    const matches = updates.filter((update) => update.marker === operation.id);
    if (matches.length > 0) {
      const me = await boards.me(connection);
      const posted = matches.find((update) => update.authorId === me.id);
      if (posted) return posted;
    }
  }
  return boards.comment(connection, itemId, operation.body, operation.mentionUserIds, operation.id);
}
