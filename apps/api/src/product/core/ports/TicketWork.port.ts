import type { CrStatus, WorkItemStatus } from '@rogo/api-schemas';

export interface TicketProposer {
  readonly id: string;
  readonly active: boolean;
  readonly proposalsCustomerId: string | null;
}

export type TicketProposalDecision = 'pending' | 'accepted' | 'declined';

export interface TicketProposalDraft {
  readonly systemId: string;
  readonly key: string;
  readonly projectId: string;
  readonly kind: 'bug' | 'request';
  readonly title: string;
  readonly description: string;
  readonly expected: string | null;
  readonly steps: string | null;
  readonly rationale: string;
}

export interface TicketProposal {
  readonly id: string;
  readonly decision: TicketProposalDecision;
  readonly workItemId: string | null;
}

export interface TicketWorkOrder {
  readonly systemId: string;
  readonly customerId: string;
  readonly laterWorkItemId: string;
  readonly earlierWorkItemId: string;
  readonly note: string;
}

export type TicketChangeRequestStage = 'architect' | 'design' | 'code';

export interface TicketChangeRequest {
  readonly status: CrStatus;
  readonly stage: TicketChangeRequestStage | null;
  readonly waitingForYou: boolean;
  readonly prUrl: string | null;
}

export interface TicketWorkItem {
  readonly id: string;
  readonly displayNumber: string;
  readonly status: WorkItemStatus;
  readonly link: string;
}

export interface TicketWorkStatus {
  readonly workItem: TicketWorkItem;
  readonly changeRequests: readonly TicketChangeRequest[];
}

export class TicketWorkError extends Error {
  constructor(
    readonly code: 'unknown_system' | 'refused',
    message: string,
  ) {
    super(message);
    this.name = 'TicketWorkError';
  }
}

export interface TicketWorkDetail {
  readonly description: string;
  readonly id: string;
  readonly displayNumber: string;
  readonly title: string;
  readonly projectIds: readonly string[];
  readonly createdAt: Date;
  readonly proposalId: string | null;
  readonly proposalKey: string | null;
  readonly opId: string | null;
}

export const TICKET_WORK_PAGE_SIZE = 25;
export function ticketWorkPage(rows: readonly { id: string }[]) {
  const ids = rows.slice(0, TICKET_WORK_PAGE_SIZE).map((row) => row.id);
  return { ids, next: rows.length > TICKET_WORK_PAGE_SIZE ? (ids.at(-1) ?? null) : null };
}

export interface TicketWork {
  workItem(customerId: string, id: string): Promise<TicketWorkDetail | null>;
  workItemsSince(
    customerId: string,
    projectIds: readonly string[],
    since: Date,
    cursor: string | null,
  ): Promise<{ ids: string[]; next: string | null }>;
  proposer(systemId: string): Promise<TicketProposer | null>;
  propose(draft: TicketProposalDraft): Promise<TicketProposal>;
  proposal(id: string): Promise<TicketProposal | null>;
  order(order: TicketWorkOrder): Promise<void>;
  workStatus(customerId: string, workItemId: string): Promise<TicketWorkStatus | null>;
}

let implementation: TicketWork | undefined;
export function registerTicketWork(port: TicketWork): void {
  implementation = port;
}
export function getTicketWork(): TicketWork {
  if (!implementation) throw new Error('TicketWork not wired');
  return implementation;
}
export function resetTicketWork(): void {
  implementation = undefined;
}
