// Proposed work items in Postgres, `work_tracking.work_item_proposals`
// (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.1). The unique index on System and key
// is what keeps one proposal per key, whatever raced; every decision is an `updateMany` on the id
// and the status it started from, so the second of two accepts writes nothing and reads null.
// An accept, a decline and a link write their `work.signal.proposal_decided` row in the decision's
// transaction (`PrismaSignalOutbox.writeIn`; _plans/work-tracking-agent-interface.md, 4.4): a
// decision that wrote nothing writes no row, and a row that fails rolls the decision back.

import type { Prisma, PrismaClient, WorkItemProposal as Row } from '@prisma/client';
import {
  type ProposalProposerIdentity,
  type WorkItemProposalListStatus,
  workItemProposalDraftSchema,
  workItemProposalKindSchema,
  workItemProposalStatusSchema,
} from '@rogo/api-schemas';

import type { NewSignal } from '../../../../../platform/core/agent-signals/SignalOutbox.port.js';
import { PrismaSignalOutbox } from '../../../../../platform/infrastructure/data/prisma/PrismaSignalOutbox.js';
import type { WorkItemProposal } from '../../../../core/ports/WorkItemProposals.port.js';
import type {
  NewProposal,
  WorkItemProposalStore,
} from '../../../../core/work-items/ports/WorkItemProposalStore.port.js';

function proposalOf(row: Row): WorkItemProposal {
  if ((row.proposedBySystemId === null) === (row.proposedBySub === null)) {
    throw new Error(`proposal ${row.id} must name exactly one proposer`);
  }
  const proposer: ProposalProposerIdentity =
    row.proposedBySystemId === null
      ? { kind: 'person', sub: row.proposedBySub ?? '' }
      : { kind: 'system', id: row.proposedBySystemId };
  return {
    id: row.id,
    customerId: row.customerId,
    proposer,
    proposedBy: row.proposedBy,
    key: row.key,
    kind: workItemProposalKindSchema.parse(row.kind),
    draft: workItemProposalDraftSchema.parse(row.draft),
    rationale: row.rationale,
    changeRequestId: row.changeRequestId,
    status: workItemProposalStatusSchema.parse(row.status),
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt,
    note: row.note,
    projectId: row.projectId,
    fileInProjectId: row.fileInProjectId,
    workItemId: row.workItemId,
    workItemRef: row.workItemRef,
    filingError: row.filingError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
  );
}

const NEWEST_FIRST = [{ createdAt: 'desc' }, { id: 'desc' }] as const;

function listed(status: WorkItemProposalListStatus): Prisma.WorkItemProposalWhereInput {
  if (status === 'open') {
    return { OR: [{ status: 'pending' }, { status: 'accepted', workItemId: null }] };
  }
  return { status };
}

export class PrismaWorkItemProposalStore implements WorkItemProposalStore {
  // `outbox`: where a decision's signal is written, in the decision's transaction.
  constructor(
    private readonly prisma: PrismaClient,
    private readonly outbox: PrismaSignalOutbox = new PrismaSignalOutbox(prisma),
  ) {}

  async add(proposal: NewProposal, signal?: NewSignal | null): Promise<WorkItemProposal | null> {
    const { proposer, ...fields } = proposal;
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const created = await tx.workItemProposal.create({
          data: {
            ...fields,
            proposedBySystemId: proposer.kind === 'system' ? proposer.id : null,
            proposedBySub: proposer.kind === 'person' ? proposer.sub : null,
            draft: proposal.draft,
          },
        });
        if (signal != null) await this.outbox.writeIn(tx, signal);
        return created;
      });
      return proposalOf(row);
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  async get(id: string): Promise<WorkItemProposal | null> {
    const row = await this.prisma.workItemProposal.findUnique({ where: { id } });
    return row === null ? null : proposalOf(row);
  }

  async byKey(
    proposer: ProposalProposerIdentity,
    customerId: string,
    key: string,
  ): Promise<WorkItemProposal | null> {
    const row = await this.prisma.workItemProposal.findUnique({
      where:
        proposer.kind === 'system'
          ? { proposedBySystemId_key: { proposedBySystemId: proposer.id, key } }
          : { proposedBySub_customerId_key: { proposedBySub: proposer.sub, customerId, key } },
    });
    return row === null ? null : proposalOf(row);
  }

  async byWorkItem(workItemId: string): Promise<WorkItemProposal | null> {
    const row = await this.prisma.workItemProposal.findFirst({
      where: { workItemId },
      orderBy: [...NEWEST_FIRST],
    });
    return row === null ? null : proposalOf(row);
  }

  async ofProposer(
    proposer: ProposalProposerIdentity,
    customerId: string,
    query: { status?: WorkItemProposal['status']; limit: number },
  ): Promise<WorkItemProposal[]> {
    const rows = await this.prisma.workItemProposal.findMany({
      where: {
        ...(proposer.kind === 'system'
          ? { proposedBySystemId: proposer.id }
          : { proposedBySub: proposer.sub, customerId }),
        ...(query.status !== undefined && { status: query.status }),
      },
      orderBy: [...NEWEST_FIRST],
      take: query.limit,
    });
    return rows.map((row) => proposalOf(row));
  }

  async ofChangeRequest(customerId: string, changeRequestId: string): Promise<WorkItemProposal[]> {
    const rows = await this.prisma.workItemProposal.findMany({
      where: { customerId, changeRequestId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => proposalOf(row));
  }

  async ofCustomer(
    customerId: string,
    status: WorkItemProposalListStatus,
  ): Promise<WorkItemProposal[]> {
    const rows = await this.prisma.workItemProposal.findMany({
      where: { customerId, ...listed(status) },
      orderBy: [...NEWEST_FIRST],
    });
    return rows.map((row) => proposalOf(row));
  }

  async accept(
    id: string,
    decision: { decidedBy: string; decidedAt: Date; projectId: string | null },
    signal: NewSignal | null,
  ): Promise<WorkItemProposal | null> {
    return this.changeSignalled(
      { id, status: 'pending' },
      { status: 'accepted', ...decision },
      signal,
    );
  }

  async decline(
    id: string,
    decision: { decidedBy: string; decidedAt: Date; note: string | null },
    signal: NewSignal | null,
  ): Promise<WorkItemProposal | null> {
    return this.changeSignalled(
      { id, status: 'pending' },
      { status: 'declined', ...decision },
      signal,
    );
  }

  async reconsider(id: string): Promise<WorkItemProposal | null> {
    return this.change(
      { id, status: 'declined' },
      { status: 'pending', decidedBy: null, decidedAt: null, note: null },
    );
  }

  async setFilingError(id: string, error: string): Promise<void> {
    await this.change({ id, status: 'accepted', workItemId: null }, { filingError: error });
  }

  async linkWorkItem(
    id: string,
    workItem: { id: string; ref: string },
    signal: NewSignal | null,
  ): Promise<WorkItemProposal | null> {
    return this.changeSignalled(
      { id, status: 'accepted', workItemId: null },
      { workItemId: workItem.id, workItemRef: workItem.ref, filingError: null },
      signal,
    );
  }

  // Writes only when the row is still as `where` says; null when it was not.
  private async change(
    where: Prisma.WorkItemProposalWhereInput & { id: string },
    data: Prisma.WorkItemProposalUpdateManyMutationInput,
  ): Promise<WorkItemProposal | null> {
    const { count } = await this.prisma.workItemProposal.updateMany({ where, data });
    if (count === 0) return null;
    return this.get(where.id);
  }

  // `change` and the signal in one transaction: the row is written only when the decision was.
  private async changeSignalled(
    where: Prisma.WorkItemProposalWhereInput & { id: string },
    data: Prisma.WorkItemProposalUpdateManyMutationInput,
    signal: NewSignal | null,
  ): Promise<WorkItemProposal | null> {
    const row = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.workItemProposal.updateMany({ where, data });
      if (count === 0) return null;
      if (signal !== null) await this.outbox.writeIn(tx, signal);
      return tx.workItemProposal.findUnique({ where: { id: where.id } });
    });
    return row === null ? null : proposalOf(row);
  }
}
