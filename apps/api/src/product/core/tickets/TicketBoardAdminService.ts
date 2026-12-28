import type {
  TicketBoardConnectInput,
  TicketBoardDiscoverInput,
  TicketBoardMapInput,
  TicketBoardShowInput,
} from '@rogo/api-schemas';

import type { SecretBox } from '../../../shared/core/domain/secrets.js';
import {
  type FailedTicketView,
  type TicketBoardAdmin,
  type TicketBoardConnectionView,
  TicketBoardRefusedError,
  type TicketBoardShownConnection,
} from '../ports/TicketBoardAdmin.port.js';
import type {
  TicketBoardConnection,
  TicketBoardConnections,
  TicketBoardModule,
} from '../ports/TicketBoardConnections.port.js';
import {
  type DiscoveredBoard,
  TicketBoardError,
  type TicketBoards,
} from '../ports/TicketBoards.port.js';
import type {
  TicketTriageFailure,
  TicketTriageFailures,
} from '../ports/TicketTriageFailures.port.js';
import {
  connectionScopeProblems,
  type ScopeSources,
  scopeProblemText,
} from './connection-scope.js';

export interface TicketBoardAdminDeps {
  readonly connections: TicketBoardConnections;
  readonly boards: TicketBoards;
  readonly secrets: SecretBox | null;
  readonly scope: ScopeSources;
  readonly failures: Pick<TicketTriageFailures, 'list'>;
  readonly now?: () => Date;
}

export function connectionView(connection: TicketBoardConnection): TicketBoardConnectionView {
  return {
    id: connection.id,
    customerId: connection.customerId,
    provider: connection.provider,
    ticketsBoardId: connection.ticketsBoardId,
    developmentBoardId: connection.developmentBoardId,
    columns: connection.columns,
    severityLabels: connection.severityLabels,
    newWorkGroupId: connection.newWorkGroupId,
    reconnectNeeded: connection.reconnectNeeded,
    triageLabels: connection.triageLabels,
    statusLabels: connection.statusLabels,
    closedLabels: connection.closedLabels,
    ticketTypeLabels: connection.ticketTypeLabels,
    devTypeLabels: connection.devTypeLabels,
    modules: connection.modules,
    catchAllItemId: connection.catchAllItemId,
    catchAllOwnerId: connection.catchAllOwnerId,
    mirrorWorkFrom: connection.mirrorWorkFrom?.toISOString() ?? null,
    systemId: connection.systemId,
    triageFrom: connection.triageFrom.toISOString(),
    enabled: connection.enabled,
    active: !connection.reconnectNeeded && connection.enabled && connection.catchAllItemId !== null,
    hasToken: connection.tokenSealed !== null,
  };
}

function failedTicketView(failure: TicketTriageFailure): FailedTicketView {
  return {
    ticketId: failure.ticketId,
    attempts: failure.attempts,
    lastFailure: failure.lastFailure,
    firstFailedAt: failure.firstFailedAt.toISOString(),
    lastFailedAt: failure.lastFailedAt.toISOString(),
    givenUpAt: failure.givenUpAt?.toISOString() ?? null,
    labelWritten: failure.labelWritten,
  };
}

function columnOf(board: DiscoveredBoard, id: string, type: string, labels: string[] = []) {
  const column = board.columns.find((candidate) => candidate.id === id && candidate.type === type);
  if (!column)
    throw new TicketBoardRefusedError(
      'COLUMN_NOT_FOUND',
      `Board ${board.id} has no ${type} column ${id}.`,
    );
  if (labels.some((label) => !column.labels.includes(label)))
    throw new TicketBoardRefusedError('LABEL_NOT_FOUND', `A label is missing from column ${id}.`);
  return column;
}

type BoardConfiguration = Pick<
  TicketBoardConnectInput,
  'columns' | 'newWorkGroupId' | 'triageLabels' | 'closedLabels' | 'statusLabels'
>;

function checkBoards(
  tickets: DiscoveredBoard,
  development: DiscoveredBoard,
  input: Omit<BoardConfiguration, 'closedLabels'> & { closedLabels: readonly string[] },
) {
  const { columns: c, triageLabels: t } = input;
  if (!development.groups.some((group) => group.id === input.newWorkGroupId))
    throw new TicketBoardRefusedError('GROUP_NOT_FOUND', 'Choose an existing Development group.');
  if (
    !input.statusLabels.Queued ||
    !input.statusLabels.Done ||
    input.statusLabels.Queued === input.statusLabels.Done
  )
    throw new TicketBoardRefusedError('LABEL_NOT_FOUND', 'Map distinct Queued and Done labels.');
  if (c.ticketParent) columnOf(tickets, c.ticketParent, 'checkbox');
  columnOf(tickets, c.ticketDetail, 'long_text');
  columnOf(development, c.devParent, 'checkbox');
  columnOf(development, c.devDescription, 'long_text');
  const severityLabels = columnOf(tickets, c.ticketSeverity, 'dropdown').labels;
  columnOf(tickets, c.ticketStatus, 'status', [
    ...t.untriaged,
    t.triaged,
    t.duplicate,
    t.done,
    ...(t.failed ? [t.failed] : []),
  ]);
  columnOf(development, c.devStatus, 'status', [
    ...input.closedLabels,
    ...Object.values(input.statusLabels),
  ]);
  columnOf(development, c.devOwner, 'people');
  const ticketTypeLabels = c.ticketType ? columnOf(tickets, c.ticketType, 'dropdown').labels : [];
  const devTypeLabels = columnOf(development, c.devType, 'dropdown').labels;
  const forward = columnOf(tickets, c.ticketDevelopment, 'board_relation');
  const reverse = columnOf(development, c.devTickets, 'board_relation');
  if (
    !forward.targetBoardIds.includes(development.id) ||
    !reverse.targetBoardIds.includes(tickets.id) ||
    (forward.partnerColumnId === null && reverse.partnerColumnId === null) ||
    (forward.partnerColumnId !== null && forward.partnerColumnId !== reverse.id) ||
    (reverse.partnerColumnId !== null && reverse.partnerColumnId !== forward.id)
  )
    throw new TicketBoardRefusedError(
      'INVALID_LINK',
      'Choose the two ends of the same Development link.',
    );
  const modulesId = sharedBoard(tickets, development, c.ticketModules, c.devModules, 'Modules');
  const productId = sharedBoard(tickets, development, c.ticketProduct, c.devProduct, 'Product');
  if (modulesId === productId)
    throw new TicketBoardRefusedError(
      'INVALID_LINK',
      'Choose separate Modules and Product boards.',
    );
  return { modulesId, productId, severityLabels, ticketTypeLabels, devTypeLabels };
}
function sharedBoard(
  tickets: DiscoveredBoard,
  development: DiscoveredBoard,
  ticketColumn: string,
  devColumn: string,
  name: string,
) {
  const target = columnOf(tickets, ticketColumn, 'board_relation').targetBoardIds;
  const other = columnOf(development, devColumn, 'board_relation').targetBoardIds;
  const [boardId] = target;
  if (
    !boardId ||
    target.length !== 1 ||
    other.length !== 1 ||
    other[0] !== boardId ||
    [tickets.id, development.id].includes(boardId)
  )
    throw new TicketBoardRefusedError(
      'INVALID_LINK',
      `Both ${name} columns must point to the same ${name} board.`,
    );
  return boardId;
}

function mappedModules(
  input: TicketBoardMapInput,
  board: DiscoveredBoard,
  products: DiscoveredBoard,
  development: DiscoveredBoard,
): TicketBoardModule[] {
  const checkItem = (id: string) => {
    if (!development.items.some((item) => item.id === id))
      throw new TicketBoardRefusedError('ITEM_NOT_FOUND', `No top-level Development item ${id}.`);
  };
  checkItem(input.catchAllItemId);
  if (
    input.catchAllOwnerId !== undefined &&
    !development.users.some((user) => user.id === input.catchAllOwnerId)
  )
    throw new TicketBoardRefusedError('OWNER_NOT_FOUND', 'Choose a Development board user.');
  const names = new Set<string>();
  const projects = new Set<string>();
  function checkProject(entry: TicketBoardMapInput['modules'][number]) {
    if (!entry.builtByRogo) return;
    if (!entry.projectId || !entry.repositoryId || projects.has(entry.projectId))
      throw new TicketBoardRefusedError(
        'INVALID_MAP',
        'Each Rogo module needs a distinct project and a repository.',
      );
    projects.add(entry.projectId);
  }
  return input.modules.map((entry) => {
    const item = board.items.find((candidate) => candidate.id === entry.itemId);
    if (!item) throw new TicketBoardRefusedError('ITEM_NOT_FOUND', `No module ${entry.itemId}.`);
    if (names.has(item.name))
      throw new TicketBoardRefusedError('INVALID_MAP', 'Name each module once.');
    names.add(item.name);
    const details: Partial<typeof entry> = entry.used ? entry : {};
    if (entry.used) {
      if (!development.users.some((user) => user.id === entry.ownerId))
        throw new TicketBoardRefusedError('OWNER_NOT_FOUND', 'Choose a Development board user.');
      if (entry.parentItemId) checkItem(entry.parentItemId);
      if (!products.items.some((product) => product.id === entry.productItemId))
        throw new TicketBoardRefusedError('ITEM_NOT_FOUND', 'Choose an item on the Product board.');
      checkProject(entry);
      if (!entry.repositoryId && (entry.description ?? item.description).trim() === '')
        throw new TicketBoardRefusedError(
          'INVALID_MAP',
          `${item.name} needs a repository or a description, so triage can tell what belongs there.`,
        );
    }
    return {
      itemId: item.id,
      name: item.name,
      used: entry.used,
      description: entry.description ?? item.description,
      builtByRogo: entry.used && entry.builtByRogo,
      ownerId: details.ownerId ?? null,
      productItemId: details.productItemId ?? null,
      parentItemId: details.parentItemId ?? null,
      projectId: details.projectId ?? null,
      repositoryId: details.repositoryId ?? null,
    };
  });
}

export class TicketBoardAdminService implements TicketBoardAdmin {
  private readonly now: () => Date;

  constructor(private readonly deps: TicketBoardAdminDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  async connect(input: TicketBoardConnectInput): Promise<TicketBoardConnectionView> {
    const ofCustomer = await this.deps.connections.ofCustomer(input.customerId);
    const existing =
      ofCustomer.find((connection) => connection.ticketsBoardId === input.ticketsBoardId) ?? null;
    const secrets = this.secretsOrRefuse();
    const token = input.token ?? this.storedToken(secrets, existing);
    const { tickets, development } = await this.discovered(token, input);
    const { severityLabels, ticketTypeLabels, devTypeLabels } = checkBoards(
      tickets,
      development,
      input,
    );
    const same =
      existing !== null &&
      !existing.reconnectNeeded &&
      existing.columns.devProduct === input.columns.devProduct &&
      existing.columns.ticketProduct === input.columns.ticketProduct &&
      existing.developmentBoardId === development.id &&
      existing.columns.devModules === input.columns.devModules &&
      existing.columns.ticketModules === input.columns.ticketModules;
    const previousMirror = same ? existing.mirrorWorkFrom : null;
    const write = {
      customerId: input.customerId,
      ticketsBoardId: tickets.id,
      developmentBoardId: development.id,
      columns: input.columns,
      reconnectNeeded: false,
      newWorkGroupId: input.newWorkGroupId,
      severityLabels,
      ticketTypeLabels,
      devTypeLabels,
      statusLabels: input.statusLabels,
      closedLabels: input.closedLabels,
      triageLabels: input.triageLabels,
      modules: same ? existing.modules : [],
      catchAllItemId: same ? existing.catchAllItemId : null,
      catchAllOwnerId: same ? existing.catchAllOwnerId : null,
      mirrorWorkFrom: input.mirrorWork ? (previousMirror ?? this.now()) : null,
      systemId: input.systemId,
      enabled: input.enabled,
    };
    const problems = await connectionScopeProblems(write, this.deps.scope);
    if (problems.length > 0)
      throw new TicketBoardRefusedError('OUTSIDE_CUSTOMER', scopeProblemText(problems));
    const saved = await this.deps.connections.connect({
      ...write,
      ...(input.token !== undefined && { tokenSealed: secrets.seal(input.token) }),
      triageFrom: this.now(),
    });
    return connectionView(saved);
  }

  async show(input: TicketBoardShowInput): Promise<{ connections: TicketBoardShownConnection[] }> {
    const connections = await this.deps.connections.ofCustomer(input.customerId);
    return {
      connections: await Promise.all(
        connections.map(async (connection) => {
          const failures = await this.deps.failures.list(connection.id);
          return {
            ...connectionView(connection),
            failedTickets: failures.map((failure) => failedTicketView(failure)),
          };
        }),
      ),
    };
  }

  async discover(input: TicketBoardDiscoverInput) {
    if (input.connectionId !== undefined) {
      const { boards, connection } = await this.forConnection(input.connectionId);
      return {
        boards: boards.map((board) =>
          board.id === connection.developmentBoardId
            ? {
                ...board,
                items: board.items.filter(
                  (item) => !item.status || !connection.closedLabels.includes(item.status),
                ),
              }
            : board,
        ),
      };
    }
    const { ticketsBoardId, developmentBoardId, token } = input;
    if (!ticketsBoardId || !developmentBoardId || !token)
      throw new TicketBoardRefusedError('NO_TOKEN', 'Provide both boards and their token.');
    const { boards } = await this.discovered(token, { ticketsBoardId, developmentBoardId });
    return { boards };
  }

  async map(input: TicketBoardMapInput) {
    const { boards, connection, tickets, development } = await this.forConnection(
      input.connectionId,
    );
    if (connection.reconnectNeeded)
      throw new TicketBoardRefusedError('INVALID_MAP', 'Reconnect the ticket boards first.');
    const { modulesId, productId } = checkBoards(tickets, development, connection);
    const board = boards.find((b) => b.id === modulesId);
    if (!board)
      throw new TicketBoardRefusedError('BOARD_NOT_FOUND', 'Cannot read the Modules board.');
    const products = boards.find((b) => b.id === productId);
    if (!products)
      throw new TicketBoardRefusedError('BOARD_NOT_FOUND', 'Cannot read the Product board.');
    const modules = mappedModules(input, board, products, development);
    const problems = await connectionScopeProblems({ ...connection, modules }, this.deps.scope);
    if (problems.length > 0)
      throw new TicketBoardRefusedError('OUTSIDE_CUSTOMER', scopeProblemText(problems));
    const saved = await this.deps.connections.setMap(connection.id, {
      modules,
      catchAllItemId: input.catchAllItemId,
      catchAllOwnerId: input.catchAllOwnerId ?? null,
    });
    if (!saved) throw new TicketBoardRefusedError('NOT_FOUND', 'The connection no longer exists.');
    return connectionView(saved);
  }

  private async forConnection(id: string) {
    const connection = await this.deps.connections.get(id);
    if (!connection) throw new TicketBoardRefusedError('NOT_FOUND', `No connection ${id}.`);
    const token = this.storedToken(this.secretsOrRefuse(), connection);
    return { connection, ...(await this.discovered(token, connection)) };
  }

  private secretsOrRefuse(): SecretBox {
    if (this.deps.secrets === null)
      throw new TicketBoardRefusedError(
        'NO_SECRET_KEY',
        'CONNECTOR_SECRET_KEY is not set: a connection cannot store a token.',
      );
    return this.deps.secrets;
  }

  private storedToken(secrets: SecretBox, existing: TicketBoardConnection | null): string {
    const sealed = existing?.tokenSealed ?? null;
    if (sealed === null)
      throw new TicketBoardRefusedError('NO_TOKEN', 'Give the board’s Monday token.');
    try {
      return secrets.open(sealed);
    } catch {
      throw new TicketBoardRefusedError(
        'NO_TOKEN',
        'The stored token cannot be read with this key: give the board’s Monday token again.',
      );
    }
  }

  private async discovered(
    token: string,
    input: Pick<TicketBoardConnectInput, 'ticketsBoardId' | 'developmentBoardId'>,
  ) {
    const boards = await this.board(() =>
      this.deps.boards.discover(token, [input.ticketsBoardId, input.developmentBoardId]),
    );
    const tickets = boards.find((board) => board.id === input.ticketsBoardId);
    const development = boards.find((board) => board.id === input.developmentBoardId);
    if (tickets === undefined || development === undefined)
      throw new TicketBoardRefusedError(
        'BOARD_NOT_FOUND',
        `The token does not reach board ${tickets === undefined ? input.ticketsBoardId : input.developmentBoardId}.`,
      );
    return { tickets, development, boards };
  }

  private async board<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof TicketBoardError)
        throw new TicketBoardRefusedError(
          error.category === 'no_token' ? 'NO_TOKEN' : 'BOARD_UNAVAILABLE',
          error.message,
        );
      throw error;
    }
  }
}
