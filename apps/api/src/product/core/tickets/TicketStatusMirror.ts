import { randomUUID } from 'node:crypto';
import { nameBasedUuid } from '../../../shared/core/domain/name-based-uuid.js';
import type { ISweepCursors } from '../../../shared/core/ports/SweepCursors.port.js';
import type {
  TicketBoardConnection,
  TicketBoardConnections,
} from '../ports/TicketBoardConnections.port.js';
import type { TicketBoards } from '../ports/TicketBoards.port.js';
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
      written += await this.one(connection, workItemId);
    return written;
  }

  async runOne(connectionId: string, workItemId: string) {
    const connection = await this.deps.connections.get(connectionId);
    return connection ? this.one(connection, workItemId) : 0;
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

  async reconcile(connectionId: string): Promise<number> {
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
    const known = new Set(open.filter((row) => row.devItemId).map((row) => row.workItemId));
    for (const id of page.ids) if (!known.has(id)) written += await this.one(connection, id);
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
      if (await this.sync(connection, target)) written += 1;
    }
    return written;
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
        current.needsOperator
      )
        return current;
      const status = await work.workStatus(connection.customerId, current.workItemId);
      if (status === null) return current;
      const state = developmentStatusOf(status);
      const label = new Map(Object.entries(connection.statusLabels)).get(state);
      if (!current.linkPosted) {
        await postOnce(
          this.deps.boards,
          connection,
          current.devItemId,
          {
            id: nameBasedUuid(
              'rogo:ticket-work-link\0',
              JSON.stringify([connection.id, current.key, current.createdAt.toISOString()]),
            ),
            body: `${status.workItem.displayNumber} in Rogo: ${status.workItem.link}`,
            mentionUserIds: [],
          },
          current.createdAt,
        );
        written = true;
      }
      if (label !== undefined && label !== current.mirroredStatus) {
        await this.deps.boards.setColumns(
          connection,
          current.devItemId,
          { on: 'devItem', status: label },
          randomUUID(),
        );
        written = true;
      }
      return {
        ...current,
        open: state !== 'Done' && state !== 'Canceled',
        linkPosted: true,
        mirroredStatus: label ?? current.mirroredStatus,
      };
    });
    return written;
  }
}
