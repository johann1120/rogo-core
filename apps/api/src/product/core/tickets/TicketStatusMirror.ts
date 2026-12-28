import { nameBasedUuid } from '../../../shared/core/domain/name-based-uuid.js';
import { historyEvent, withHistory } from '../../../shared/core/domain/question-history.js';
import type { ISweepCursors } from '../../../shared/core/ports/SweepCursors.port.js';
import type {
  TicketBoardConnection,
  TicketBoardConnections,
} from '../ports/TicketBoardConnections.port.js';
import { stopsBoard, TicketBoardError, type TicketBoards } from '../ports/TicketBoards.port.js';
import type { TicketWork, TicketWorkDetail } from '../ports/TicketWork.port.js';
import type { TicketWorkLink } from '../ports/TicketWorkLinks.port.js';
import { postOnce } from './board-writes.js';
import { connectionScopeProblems, type ScopeSources } from './connection-scope.js';
import { developmentStatusOf } from './development-status.js';
import { directPlacementFor, moduleForProject } from './module-map.js';
import { reserveSubitem, type SubitemDeps } from './reserve-subitem.js';

export interface TicketStatusMirrorDeps extends SubitemDeps {
  readonly cursors: ISweepCursors;
  readonly report: (
    connectionId: string,
    workItemId: string,
    reason: 'work_capped' | 'needs_operator',
  ) => void;
  readonly connections: Pick<TicketBoardConnections, 'get' | 'ofCustomer'>;
  readonly boards: Pick<
    TicketBoards,
    | 'developmentItemState'
    | 'createSubitem'
    | 'subitemsOf'
    | 'itemsCreatedSince'
    | 'createItem'
    | 'setColumns'
    | 'comment'
    | 'updatesSince'
    | 'me'
  >;

  readonly work: Pick<TicketWork, 'proposal' | 'workStatus' | 'workItem' | 'workItemsSince'>;
  readonly scope: ScopeSources;
  readonly now?: () => Date;
}

export class TicketStatusMirror {
  constructor(private readonly deps: TicketStatusMirrorDeps) {}

  async proposalDecided(proposalId: string): Promise<number> {
    const link = await this.deps.links.byProposal(proposalId);
    return link === null ? 0 : this.syncAll([link]);
  }

  async workItemChanged(workItemId: string, customerId?: string): Promise<number> {
    if (!customerId) return this.syncAll(await this.deps.links.byWorkItem(workItemId));
    let written = 0;
    for (const connection of await this.deps.connections.ofCustomer(customerId))
      written += await this.attempt(connection, workItemId, () => this.one(connection, workItemId));
    return written;
  }

  async runOne(connectionId: string, workItemId: string) {
    const connection = await this.deps.connections.get(connectionId);
    return connection
      ? withHistory({ trigger: 'manual', connectionId, workItemId }, () =>
          this.one(connection, workItemId),
        )
      : 0;
  }

  private async one(connection: TicketBoardConnection, workItemId: string) {
    if (!connection.enabled || !connection.catchAllItemId) return 0;
    const problems = await connectionScopeProblems(connection, this.deps.scope);
    if (problems.length > 0) return 0;
    const links = await this.deps.links.byWorkItem(workItemId);
    const linked = links.find((row) => row.connectionId === connection.id);
    if (linked?.devItemId) return Number(await this.sync(connection, linked));
    const item = await this.deps.work.workItem(connection.customerId, workItemId);
    if (!item) return 0;
    if (item.proposalId) {
      const proposalLink = await this.deps.links.byProposal(item.proposalId);
      if (proposalLink)
        return proposalLink.connectionId === connection.id
          ? Number(await this.sync(connection, proposalLink))
          : 0;
    }
    return this.direct(connection, item);
  }
  private async direct(connection: TicketBoardConnection, item: TicketWorkDetail) {
    if (
      !connection.mirrorWorkFrom ||
      item.createdAt < connection.mirrorWorkFrom ||
      item.proposalKey?.startsWith('monday:') ||
      item.opId?.startsWith('proposal:')
    )
      return 0;
    const modules = item.projectIds
      .map((id) => moduleForProject(connection.modules, id))
      .filter((m) => m !== null);
    const [module] = modules;
    if (modules.length !== 1 || !module) return 0;
    const place = directPlacementFor(connection, module);
    if (!place || !connection.statusLabels.Queued) return 0;
    const key = nameBasedUuid('rogo.product.direct-work', `${connection.id}:${item.id}`);
    const result = await reserveSubitem(
      this.deps,
      connection,
      {
        id: key,
        ...place.destination,
        draft: {
          name: item.title,
          ownerId: place.ownerId,
          productItemId: place.productItemId,
          status: connection.statusLabels.Queued,
          description: item.description,
          moduleItemId: module.itemId,
          type: null,
        },
      },
      { ticketId: null, workItemId: item.id, open: true },
    );
    if (result.kind !== 'created') {
      this.deps.report(connection.id, item.id, result.kind);
      return 0;
    }
    const target = await this.deps.links.get(connection.id, key);
    return target ? Number(await this.sync(connection, target)) : 0;
  }

  reconcile(connectionId: string): Promise<number> {
    return withHistory({ trigger: 'sweep', connectionId }, () => this.reconcilePage(connectionId));
  }

  private async reconcilePage(connectionId: string): Promise<number> {
    const open = await this.deps.links.open(connectionId);
    let written = await this.syncAll(open);
    const connection = await this.deps.connections.get(connectionId);
    if (!connection?.enabled || !connection.catchAllItemId || !connection.mirrorWorkFrom)
      return written;
    const problems = await connectionScopeProblems(connection, this.deps.scope);
    if (problems.length > 0) return written;
    const projectIds = connection.modules
      .filter((m) => m.used && m.builtByRogo)
      .map((m) => m.projectId)
      .filter((id) => id !== null);
    if (projectIds.length === 0) return written;
    const key = `product.ticket-work:${connectionId}`;
    const cursor = await this.deps.cursors.get(key);
    const page = await this.deps.work.workItemsSince(
      connection.customerId,
      projectIds,
      connection.mirrorWorkFrom,
      cursor === '' ? null : cursor,
    );
    const known = new Set(open.map((row) => row.workItemId));
    for (const id of page.ids)
      if (!known.has(id))
        written += await this.attempt(connection, id, () => this.one(connection, id));
    await this.deps.cursors.set(key, page.next ?? '');
    return written;
  }

  private async syncAll(targets: readonly TicketWorkLink[]): Promise<number> {
    let written = 0;
    for (const target of targets) {
      const connection = await this.deps.connections.get(target.connectionId);
      if (!connection?.enabled || !connection.catchAllItemId) continue;
      const problems = await connectionScopeProblems(connection, this.deps.scope);
      if (problems.length > 0) continue;
      written += await withHistory(
        {
          linkId: target.key,
          ticketId: target.ticketId,
          proposalId: target.proposalId,
          developmentItemId: target.devItemId,
        },
        () =>
          this.attempt(connection, target.workItemId, async () => {
            if (!target.devItemId && target.workItemId && !target.ticketId)
              return this.one(connection, target.workItemId);
            return Number(await this.sync(connection, target));
          }),
      );
    }
    return written;
  }

  private attempt(
    connection: TicketBoardConnection,
    workItemId: string | null,
    run: () => Promise<number>,
  ) {
    return withHistory(
      {
        connectionId: connection.id,
        customerId: connection.customerId,
        boardId: connection.developmentBoardId,
        workItemId,
      },
      async () => {
        try {
          return await run();
        } catch (error) {
          if (stopsBoard(error)) throw error;
          const boardError = error instanceof TicketBoardError ? error : undefined;
          historyEvent({
            stage: 'mirror',
            operation: 'retry',
            result: 'pending',
            cause: boardError?.category ?? 'unexpected',
            action: 'next_sweep',
            ...boardError?.details,
          });
          return 0;
        }
      },
    );
  }

  private async writable(
    connection: TicketBoardConnection,
    itemId: string,
    operation: 'post_link' | 'set_status',
  ) {
    const state = await this.deps.boards.developmentItemState(connection, itemId);
    if (state === 'active') return true;
    historyEvent({
      stage: 'mirror',
      operation,
      itemId,
      result: 'pending',
      cause: `development_item_${state}`,
      action: 'check_development_item',
      pending: [operation],
    });
    return false;
  }

  private async sync(connection: TicketBoardConnection, target: TicketWorkLink): Promise<boolean> {
    const { links, work } = this.deps;
    if (target.proposalId !== null && target.workItemId === null) {
      await links.change(connection.id, target.key, async (current) => {
        if (!current?.proposalId || current.decision === 'declined' || current.workItemId !== null)
          return current;
        const proposal = await work.proposal(current.proposalId);
        if (!proposal) return current;
        return {
          ...current,
          decision: proposal.decision,
          workItemId: proposal.workItemId,
          open: proposal.decision !== 'declined',
        };
      });
    }
    let written = false;
    await links.change(connection.id, target.key, async (current) => {
      if (
        !current?.devItemId ||
        !current.workItemId ||
        current.decision === 'declined' ||
        current.needsOperator ||
        current.linkPosted
      )
        return current;
      const status = await work.workStatus(connection.customerId, current.workItemId);
      if (!status) return current;
      const id = nameBasedUuid(
        'rogo:ticket-work-link\0',
        JSON.stringify([connection.id, current.key, current.createdAt.toISOString()]),
      );
      const itemId = current.devItemId;
      if (!(await this.writable(connection, itemId, 'post_link')))
        return { ...current, open: true };
      await withHistory(
        {
          linkId: current.key,
          workItemId: current.workItemId,
          operationId: id,
          itemId,
          ticketId: current.ticketId,
        },
        async () => {
          historyEvent({ stage: 'mirror', operation: 'post_link', result: 'started' });
          await postOnce(
            this.deps.boards,
            connection,
            itemId,
            {
              id,
              body: `${status.workItem.displayNumber} in Rogo: ${status.workItem.link}`,
              mentionUserIds: [],
            },
            current.createdAt,
          );
          historyEvent({ stage: 'mirror', operation: 'post_link', result: 'ok' });
        },
      );
      written = true;
      return { ...current, linkPosted: true, open: true };
    });
    let failure: TicketBoardError | undefined;
    await links.change(connection.id, target.key, async (current) => {
      if (
        !current?.devItemId ||
        !current.workItemId ||
        !current.linkPosted ||
        current.decision === 'declined' ||
        current.needsOperator
      )
        return current;
      const status = await work.workStatus(connection.customerId, current.workItemId);
      if (!status) return current;
      const state = developmentStatusOf(status);
      const label = new Map(Object.entries(connection.statusLabels)).get(state);
      const open = state !== 'Done' && state !== 'Canceled';
      if (label === undefined || label === current.mirroredStatus) return { ...current, open };
      const itemId = current.devItemId;
      const operationId = nameBasedUuid(
        'rogo.product.ticket-work-status',
        JSON.stringify([
          connection.id,
          current.key,
          itemId,
          connection.columns.devStatus,
          current.statusOperationId ?? current.createdAt.toISOString(),
          label,
        ]),
      );
      return withHistory(
        {
          connectionId: connection.id,
          customerId: connection.customerId,
          boardId: connection.developmentBoardId,
          linkId: current.key,
          ticketId: current.ticketId,
          workItemId: current.workItemId,
          proposalId: current.proposalId,
          itemId,
          operationId,
          columnIds: [connection.columns.devStatus],
        },
        async () => {
          if (!(await this.writable(connection, itemId, 'set_status')))
            return { ...current, open: true };
          historyEvent({ stage: 'mirror', operation: 'set_status', result: 'started' });
          try {
            await this.deps.boards.setColumns(
              connection,
              itemId,
              { on: 'devItem', status: label },
              operationId,
            );
          } catch (error) {
            if (!(error instanceof TicketBoardError)) throw error;
            failure = error;
            historyEvent({
              stage: 'mirror',
              operation: 'set_status',
              result: 'failed',
              cause: error.category,
              completed: ['post_link'],
              pending: ['set_status'],
              action: stopsBoard(error) ? 'check_board' : 'next_sweep',
              errorCode: error.details.errorCode,
              providerRequestId: error.details.providerRequestId,
              columnId: error.details.columnId,
            });
            return { ...current, open: true };
          }
          written = true;
          historyEvent({
            stage: 'mirror',
            operation: 'set_status',
            result: 'ok',
            completed: ['post_link', 'set_status'],
            action: 'none',
          });
          return { ...current, open, mirroredStatus: label, statusOperationId: operationId };
        },
      );
    });
    if (failure) throw failure;
    return written;
  }
}
