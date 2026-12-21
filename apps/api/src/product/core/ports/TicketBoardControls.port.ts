import type { TicketBoardRunInput } from '@rogo/api-schemas';

export interface TicketBoardControls {
  of(connectionId: string, ticketId: string): Promise<unknown>;
  run(input: TicketBoardRunInput): Promise<unknown>;
}

let implementation: TicketBoardControls | undefined;
export function registerTicketBoardControls(port: TicketBoardControls): void {
  implementation = port;
}
export function getTicketBoardControls(): TicketBoardControls {
  if (!implementation) throw new Error('TicketBoardControls not wired');
  return implementation;
}
export function resetTicketBoardControls(): void {
  implementation = undefined;
}
