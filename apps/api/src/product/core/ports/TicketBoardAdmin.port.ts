import type {
  TicketBoardConnectInput,
  TicketBoardDiscoverInput,
  TicketBoardMapInput,
  TicketBoardShowInput,
} from '@rogo/api-schemas';

import { DomainError } from '../../../shared/core/domain/errors.js';
import type { TicketBoardConnection } from './TicketBoardConnections.port.js';
import type { DiscoveredBoard } from './TicketBoards.port.js';

export type TicketBoardRefusal =
  | 'PREVIEW_STALE'
  | 'CONNECTION_DISABLED'
  | 'PASS_BUSY'
  | 'TICKET_NOT_ON_BOARD'
  | 'NOTHING_TO_DO'
  | 'TRIAGE_FAILED'
  | 'NOT_FOUND'
  | 'GROUP_NOT_FOUND'
  | 'LABEL_NOT_FOUND'
  | 'INVALID_LINK'
  | 'ITEM_NOT_FOUND'
  | 'OWNER_NOT_FOUND'
  | 'INVALID_MAP'
  | 'NO_SECRET_KEY'
  | 'NO_TOKEN'
  | 'BOARD_NOT_FOUND'
  | 'COLUMN_NOT_FOUND'
  | 'OUTSIDE_CUSTOMER'
  | 'BOARD_UNAVAILABLE';

export class TicketBoardRefusedError extends DomainError {
  constructor(
    readonly code: TicketBoardRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'TicketBoardRefusedError';
  }
}

export type TicketBoardConnectionView = Omit<
  TicketBoardConnection,
  'tokenSealed' | 'createdAt' | 'updatedAt' | 'triageFrom' | 'mirrorWorkFrom'
> & {
  readonly triageFrom: string;
  readonly mirrorWorkFrom: string | null;
  readonly hasToken: boolean;
  readonly active: boolean;
};

export interface FailedTicketView {
  readonly ticketId: string;
  readonly attempts: number;
  readonly lastFailure: string;
  readonly firstFailedAt: string;
  readonly lastFailedAt: string;
  readonly givenUpAt: string | null;
  readonly labelWritten: boolean;
}

export type TicketBoardShownConnection = TicketBoardConnectionView & {
  readonly failedTickets: readonly FailedTicketView[];
};

export interface TicketBoardAdmin {
  connect(input: TicketBoardConnectInput): Promise<TicketBoardConnectionView>;
  show(input: TicketBoardShowInput): Promise<{ connections: TicketBoardShownConnection[] }>;
  discover(input: TicketBoardDiscoverInput): Promise<{ boards: DiscoveredBoard[] }>;
  map(input: TicketBoardMapInput): Promise<TicketBoardConnectionView>;
}

let implementation: TicketBoardAdmin | undefined;
export function registerTicketBoardAdmin(port: TicketBoardAdmin): void {
  implementation = port;
}
export function getTicketBoardAdmin(): TicketBoardAdmin {
  if (!implementation) throw new Error('TicketBoardAdmin not wired');
  return implementation;
}
export function resetTicketBoardAdmin(): void {
  implementation = undefined;
}
