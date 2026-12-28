import type { TicketProposalDecision } from './TicketWork.port.js';

export interface TicketWorkLink {
  readonly connectionId: string;
  readonly key: string;
  readonly createdAt: Date;
  readonly attemptedAt: Date | null;
  readonly parentItemId: string | null;
  readonly groupId: string | null;
  readonly moduleItemId: string;
  readonly ticketId: string | null;
  readonly devItemId: string | null;
  readonly proposalId: string | null;
  readonly decision: TicketProposalDecision | null;
  readonly workItemId: string | null;
  readonly mirroredStatus: string | null;
  readonly statusOperationId?: string | null;
  readonly linkPosted: boolean;
  readonly needsOperator: boolean;
  readonly open: boolean;
}
export interface TicketWorkLinks {
  get(connectionId: string, key: string): Promise<TicketWorkLink | null>;
  byProposal(proposalId: string): Promise<TicketWorkLink | null>;
  byWorkItem(workItemId: string): Promise<TicketWorkLink[]>;
  open(connectionId: string): Promise<TicketWorkLink[]>;
  createdSince(connectionId: string, at: Date): Promise<number>;
  change(
    connectionId: string,
    key: string,
    mutate: (
      current: TicketWorkLink | null,
    ) => TicketWorkLink | null | Promise<TicketWorkLink | null>,
    limit?: { since: Date; max: number },
  ): Promise<TicketWorkLink | null>;
}

export type LinkMutation = Parameters<TicketWorkLinks['change']>[2];
export type ReservationLimit = NonNullable<Parameters<TicketWorkLinks['change']>[3]>;

export function reservationRow(
  connectionId: string,
  key: string,
  current: TicketWorkLink | null,
  next: TicketWorkLink,
): TicketWorkLink {
  if ((next.parentItemId === null) === (next.groupId === null))
    throw new Error('A reservation needs exactly one parent or group.');
  return { ...next, connectionId, key, createdAt: current?.createdAt ?? next.createdAt };
}
