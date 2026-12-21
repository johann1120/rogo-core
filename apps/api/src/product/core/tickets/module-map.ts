import { TicketBoardRefusedError } from '../ports/TicketBoardAdmin.port.js';
import type {
  TicketBoardConnection,
  TicketBoardModule,
} from '../ports/TicketBoardConnections.port.js';

interface OpenItem {
  readonly id: string;
  readonly moduleItemIds: readonly string[];
  readonly parentId?: string | null;
}

type Board = Pick<TicketBoardConnection, 'newWorkGroupId'>;
function placement(board: Board, module: TicketBoardModule, parentItemId: string | null) {
  if (!module.used || !module.ownerId || !module.productItemId) return null;
  const destination =
    parentItemId === null
      ? { parentItemId: null, groupId: board.newWorkGroupId }
      : { parentItemId };
  return { module, ownerId: module.ownerId, productItemId: module.productItemId, destination };
}

export function directPlacementFor(board: Board, module: TicketBoardModule) {
  return placement(board, module, module.parentItemId);
}

export function placementFor(
  board: Board &
    Pick<TicketBoardConnection, 'modules'> & { readonly openDevItems: readonly OpenItem[] },
  name: string,
  parentId?: string,
) {
  const module = board.modules.find((m) => m.name === name);
  if (!module) throw new TicketBoardRefusedError('INVALID_MAP', 'Choose a known module.');
  if (!parentId) return placement(board, module, null);
  const parent = board.openDevItems.find((item) => item.id === parentId);
  if (!parent?.moduleItemIds.includes(module.itemId))
    throw new TicketBoardRefusedError('ITEM_NOT_FOUND', 'Choose an open item of that module.');
  return placement(board, module, parent.parentId ? null : parent.id);
}

export function moduleForProject(modules: readonly TicketBoardModule[], projectId: string) {
  const matches = modules.filter((m) => m.used && m.builtByRogo && m.projectId === projectId);
  return matches.length === 1 ? (matches[0] ?? null) : null;
}
