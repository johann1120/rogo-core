// K2 — where the Operator's proposals live between "proposed" and "approved/denied".
// v1 is IN-MEMORY (single api process, dev-safe): a proposal is created, a human
// approves/denies it via a separate HTTP call, so it must survive between the two.
// Durable persistence (Prisma) is a later upgrade — see the k2-operator plan.

import type { RemediationProposal } from '../domain/remediation.js';

const OPEN_STATUS = 'awaiting_approval';

export interface IRemediationProposalStore {
  put(proposal: RemediationProposal): void;
  get(id: string): RemediationProposal | undefined;
  list(): RemediationProposal[];
  // The open (awaiting-approval) proposal for a CR, if any — for dedupe (never
  // stack two pending proposals on the same CR).
  openForCr(changeRequestId: string): RemediationProposal | undefined;
}

export class InMemoryRemediationProposalStore implements IRemediationProposalStore {
  private readonly byId = new Map<string, RemediationProposal>();

  put(proposal: RemediationProposal): void {
    this.byId.set(proposal.id, proposal);
  }

  get(id: string): RemediationProposal | undefined {
    return this.byId.get(id);
  }

  list(): RemediationProposal[] {
    return [...this.byId.values()].toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  openForCr(changeRequestId: string): RemediationProposal | undefined {
    return [...this.byId.values()].find(
      (p) => p.changeRequestId === changeRequestId && p.status === OPEN_STATUS,
    );
  }
}

let _impl: IRemediationProposalStore | undefined;

export function registerRemediationProposalStore(impl: IRemediationProposalStore): void {
  _impl = impl;
}

export function getRemediationProposalStore(): IRemediationProposalStore {
  if (!_impl) {
    throw new Error('IRemediationProposalStore not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetRemediationProposalStore(): void {
  _impl = undefined;
}
