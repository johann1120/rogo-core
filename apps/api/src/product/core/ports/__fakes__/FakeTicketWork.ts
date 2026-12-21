import { randomUUID } from 'node:crypto';

import {
  type TicketProposal,
  type TicketProposalDraft,
  type TicketProposer,
  type TicketWork,
  type TicketWorkDetail,
  TicketWorkError,
  type TicketWorkOrder,
  type TicketWorkStatus,
  ticketWorkPage,
} from '../TicketWork.port.js';

interface Stored extends TicketProposal {
  readonly draft: TicketProposalDraft;
}

export class FakeTicketWork implements TicketWork {
  readonly proposers = new Map<string, TicketProposer>();
  readonly drafts: TicketProposalDraft[] = [];
  readonly statuses = new Map<string, TicketWorkStatus>();
  readonly items = new Map<string, TicketWorkDetail>();
  readonly owners = new Map<string, string>();
  readonly orders: TicketWorkOrder[] = [];
  private readonly proposals = new Map<string, Stored>();
  private failure: Error | null = null;

  failNext(error: Error): void {
    this.failure = error;
  }

  decide(id: string, decision: 'accepted' | 'declined', workItemId: string | null = null): void {
    const stored = this.proposals.get(id);
    if (stored === undefined) throw new Error(`No proposal ${id}`);
    this.proposals.set(id, { ...stored, decision, workItemId });
    const customerId = this.proposers.get(stored.draft.systemId)?.proposalsCustomerId ?? null;
    if (workItemId !== null && customerId !== null) this.owners.set(workItemId, customerId);
  }

  proposalOfKey(systemId: string, key: string): TicketProposal | null {
    const stored = [...this.proposals.values()].find(
      (candidate) => candidate.draft.systemId === systemId && candidate.draft.key === key,
    );
    return stored === undefined ? null : this.answer(stored);
  }

  proposer(systemId: string): Promise<TicketProposer | null> {
    return Promise.resolve(this.proposers.get(systemId) ?? null);
  }

  propose(draft: TicketProposalDraft): Promise<TicketProposal> {
    const failure = this.failure;
    this.failure = null;
    if (failure !== null) return Promise.reject(failure);
    const proposer = this.proposers.get(draft.systemId);
    if (proposer === undefined)
      return Promise.reject(new TicketWorkError('unknown_system', 'No such System'));
    if (proposer.proposalsCustomerId === null)
      return Promise.reject(new TicketWorkError('refused', 'The System has no proposals customer'));
    this.drafts.push(draft);
    const existing = [...this.proposals.values()].find(
      (candidate) =>
        candidate.draft.systemId === draft.systemId && candidate.draft.key === draft.key,
    );
    if (existing !== undefined) return Promise.resolve(this.answer(existing));
    const stored: Stored = { id: randomUUID(), decision: 'pending', workItemId: null, draft };
    this.proposals.set(stored.id, stored);
    return Promise.resolve(this.answer(stored));
  }

  order(order: TicketWorkOrder): Promise<void> {
    if (this.proposers.get(order.systemId) === undefined)
      return Promise.reject(new TicketWorkError('unknown_system', 'No such System'));
    const kept = this.orders.filter(
      (row) =>
        row.laterWorkItemId !== order.laterWorkItemId ||
        row.earlierWorkItemId !== order.earlierWorkItemId,
    );
    this.orders.splice(0, this.orders.length, ...kept, order);
    return Promise.resolve();
  }

  proposal(id: string): Promise<TicketProposal | null> {
    const stored = this.proposals.get(id);
    return Promise.resolve(stored === undefined ? null : this.answer(stored));
  }

  workItem(customerId: string, id: string) {
    return Promise.resolve(
      this.owners.get(id) === customerId ? (this.items.get(id) ?? null) : null,
    );
  }
  workItemsSince(
    customerId: string,
    projectIds: readonly string[],
    since: Date,
    cursor: string | null,
  ) {
    const rows = [...this.items.values()]
      .filter(
        (item) =>
          this.owners.get(item.id) === customerId &&
          item.createdAt >= since &&
          item.projectIds.some((id) => projectIds.includes(id)),
      )
      .toReversed();
    const start = cursor === null ? 0 : rows.findIndex((item) => item.id === cursor) + 1;
    return Promise.resolve(ticketWorkPage(cursor !== null && !start ? [] : rows.slice(start)));
  }
  workStatus(customerId: string, workItemId: string): Promise<TicketWorkStatus | null> {
    const owner = this.owners.get(workItemId);
    if (owner !== undefined && owner !== customerId) return Promise.resolve(null);
    return Promise.resolve(this.statuses.get(workItemId) ?? null);
  }

  private answer(stored: Stored): TicketProposal {
    return { id: stored.id, decision: stored.decision, workItemId: stored.workItemId };
  }
}
