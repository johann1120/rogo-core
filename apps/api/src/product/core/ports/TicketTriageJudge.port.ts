import type { TicketTriageVerdict } from '@rogo/api-schemas';

import type { TicketBoardModule } from './TicketBoardConnections.port.js';
import type { DevItem, Ticket } from './TicketBoards.port.js';

export interface TicketConversationEntry {
  readonly fromRogo: boolean;
  readonly at: Date;
  readonly text: string;
}

export interface TicketTriageQuestion {
  readonly summaryMaxLength: number;
  readonly severityLabels: readonly string[];
  readonly customerId: string;
  readonly ticket: Ticket;
  readonly conversation: readonly TicketConversationEntry[];
  readonly modules: readonly TicketBoardModule[];
  readonly devTypeLabels: readonly string[];
  readonly openDevItems: readonly DevItem[];
  readonly refused?: string;
}

export type TicketTriageReply =
  | { readonly ok: true; readonly verdict: TicketTriageVerdict }
  | { readonly ok: false; readonly cause: 'invalid' | 'timeout' | 'failed' | 'no_model' };

export interface TicketTriageJudge {
  judge(
    question: TicketTriageQuestion,
    accept: (verdict: TicketTriageVerdict) => string | null,
    signal?: AbortSignal,
  ): Promise<TicketTriageReply>;
}

let implementation: TicketTriageJudge | undefined;
export function registerTicketTriageJudge(port: TicketTriageJudge): void {
  implementation = port;
}
export function getTicketTriageJudge(): TicketTriageJudge {
  if (!implementation) throw new Error('TicketTriageJudge not wired');
  return implementation;
}
export function resetTicketTriageJudge(): void {
  implementation = undefined;
}
