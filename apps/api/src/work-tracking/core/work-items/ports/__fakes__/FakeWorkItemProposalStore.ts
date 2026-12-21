// Proposed work items in memory, kept to what Postgres keeps: one proposal per System and key,
// and every decision a write that happens only from the status it started from. An accept, a
// decline and a link write their signal to the outbox in the same call, and only when the decision
// was written — as the Prisma store's transaction does. The outbox is the one given, else the
// registered one at the time of the write.

import type { ProposalProposerIdentity, WorkItemProposalListStatus } from '@rogo/api-schemas';

import {
  getSignalOutbox,
  type NewSignal,
  type SignalOutbox,
} from '../../../../../platform/core/agent-signals/SignalOutbox.port.js';
import type { WorkItemProposal } from '../../../ports/WorkItemProposals.port.js';
import type { NewProposal, WorkItemProposalStore } from '../WorkItemProposalStore.port.js';

const newestFirst = (a: WorkItemProposal, b: WorkItemProposal): number =>
  b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id);

function inList(proposal: WorkItemProposal, status: WorkItemProposalListStatus): boolean {
  if (status === 'open') {
    return (
      proposal.status === 'pending' ||
      (proposal.status === 'accepted' && proposal.workItemId === null)
    );
  }
  return proposal.status === status;
}

function isProposer(
  proposal: WorkItemProposal,
  proposer: ProposalProposerIdentity,
  customerId: string,
): boolean {
  return proposer.kind === 'system'
    ? proposal.proposer.kind === 'system' && proposal.proposer.id === proposer.id
    : proposal.proposer.kind === 'person' &&
        proposal.proposer.sub === proposer.sub &&
        proposal.customerId === customerId;
}

export class FakeWorkItemProposalStore implements WorkItemProposalStore {
  readonly proposals = new Map<string, WorkItemProposal>();
  private tick = 0;

  constructor(private readonly outbox?: SignalOutbox) {}

  // Strictly increasing, so two proposals made in one millisecond still sort.
  private now(): Date {
    this.tick += 1;
    return new Date(Date.now() + this.tick);
  }

  async add(proposal: NewProposal, signal?: NewSignal | null): Promise<WorkItemProposal | null> {
    const taken = [...this.proposals.values()].some(
      (p) => isProposer(p, proposal.proposer, proposal.customerId) && p.key === proposal.key,
    );
    if (taken) return null;
    const at = this.now();
    const row: WorkItemProposal = {
      ...proposal,
      status: 'pending',
      decidedBy: null,
      decidedAt: null,
      note: null,
      projectId: null,
      fileInProjectId: proposal.fileInProjectId ?? null,
      workItemId: null,
      workItemRef: null,
      filingError: null,
      createdAt: at,
      updatedAt: at,
    };
    this.proposals.set(row.id, row);
    return this.signalled({ ...row }, signal ?? null);
  }

  async get(id: string): Promise<WorkItemProposal | null> {
    const row = this.proposals.get(id);
    return row === undefined ? null : { ...row };
  }

  async byKey(
    proposer: ProposalProposerIdentity,
    customerId: string,
    key: string,
  ): Promise<WorkItemProposal | null> {
    const row = [...this.proposals.values()].find(
      (p) => isProposer(p, proposer, customerId) && p.key === key,
    );
    return row === undefined ? null : { ...row };
  }

  async byWorkItem(workItemId: string): Promise<WorkItemProposal | null> {
    const row = [...this.proposals.values()]
      .filter((p) => p.workItemId === workItemId)
      .toSorted(newestFirst)[0];
    return row === undefined ? null : { ...row };
  }

  async ofProposer(
    proposer: ProposalProposerIdentity,
    customerId: string,
    query: { status?: WorkItemProposal['status']; limit: number },
  ): Promise<WorkItemProposal[]> {
    return [...this.proposals.values()]
      .filter((p) => isProposer(p, proposer, customerId))
      .filter((p) => query.status === undefined || p.status === query.status)
      .toSorted(newestFirst)
      .slice(0, query.limit)
      .map((p) => ({ ...p }));
  }

  async ofChangeRequest(customerId: string, changeRequestId: string): Promise<WorkItemProposal[]> {
    return [...this.proposals.values()]
      .filter((p) => p.customerId === customerId && p.changeRequestId === changeRequestId)
      .toSorted((a, b) => newestFirst(b, a))
      .map((p) => ({ ...p }));
  }

  async ofCustomer(
    customerId: string,
    status: WorkItemProposalListStatus,
  ): Promise<WorkItemProposal[]> {
    return [...this.proposals.values()]
      .filter((p) => p.customerId === customerId && inList(p, status))
      .toSorted(newestFirst)
      .map((p) => ({ ...p }));
  }

  async accept(
    id: string,
    decision: { decidedBy: string; decidedAt: Date; projectId: string | null },
    signal: NewSignal | null,
  ): Promise<WorkItemProposal | null> {
    return this.signalled(
      this.change(id, (p) => p.status === 'pending', { status: 'accepted', ...decision }),
      signal,
    );
  }

  async decline(
    id: string,
    decision: { decidedBy: string; decidedAt: Date; note: string | null },
    signal: NewSignal | null,
  ): Promise<WorkItemProposal | null> {
    return this.signalled(
      this.change(id, (p) => p.status === 'pending', { status: 'declined', ...decision }),
      signal,
    );
  }

  async reconsider(id: string): Promise<WorkItemProposal | null> {
    return this.change(id, (p) => p.status === 'declined', {
      status: 'pending',
      decidedBy: null,
      decidedAt: null,
      note: null,
    });
  }

  async setFilingError(id: string, error: string): Promise<void> {
    this.change(id, (p) => p.status === 'accepted' && p.workItemId === null, {
      filingError: error,
    });
  }

  async linkWorkItem(
    id: string,
    workItem: { id: string; ref: string },
    signal: NewSignal | null,
  ): Promise<WorkItemProposal | null> {
    return this.signalled(
      this.change(id, (p) => p.status === 'accepted' && p.workItemId === null, {
        workItemId: workItem.id,
        workItemRef: workItem.ref,
        filingError: null,
      }),
      signal,
    );
  }

  // The signal of a decision that was written; nothing for one that was not.
  private async signalled(
    changed: WorkItemProposal | null,
    signal: NewSignal | null,
  ): Promise<WorkItemProposal | null> {
    if (changed === null) return null;
    if (signal !== null) await (this.outbox ?? getSignalOutbox()).write(signal);
    return changed;
  }

  private change(
    id: string,
    when: (p: WorkItemProposal) => boolean,
    change: Partial<WorkItemProposal>,
  ): WorkItemProposal | null {
    const row = this.proposals.get(id);
    if (row === undefined || !when(row)) return null;
    const changed = { ...row, ...change, updatedAt: this.now() };
    this.proposals.set(id, changed);
    return { ...changed };
  }
}
