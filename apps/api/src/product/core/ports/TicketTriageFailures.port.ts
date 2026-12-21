export interface TicketTriageFailure {
  readonly connectionId: string;
  readonly ticketId: string;
  readonly attempts: number;
  readonly lastFailure: string;
  readonly firstFailedAt: Date;
  readonly lastFailedAt: Date;
  readonly givenUpAt: Date | null;
  readonly labelWritten: boolean;
}

export interface TicketTriageFailures {
  list(connectionId: string): Promise<TicketTriageFailure[]>;
  all(): Promise<TicketTriageFailure[]>;
  save(failure: TicketTriageFailure): Promise<void>;
  clear(connectionId: string, ticketId: string): Promise<void>;
}

export const CODE_UNREADABLE_FAILURE = 'code_unreadable';

export function isSetupFault(failure: string): boolean {
  return failure === CODE_UNREADABLE_FAILURE || failure.startsWith(`${CODE_UNREADABLE_FAILURE}:`);
}
