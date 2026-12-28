import type { TicketTriageVerdict } from '@rogo/api-schemas';

import type { TicketBoardModule } from './TicketBoardConnections.port.js';
import type { DevItem, Ticket, TicketAttachmentContent } from './TicketBoards.port.js';

export interface TicketConversationEntry {
  readonly fromRogo: boolean;
  readonly at: Date;
  readonly text: string;
}

import type { RepositoryFinding } from '../../../models/core/ports/RepositoryQuestions.port.js';

export interface TicketTriageQuestion {
  readonly evaluation?: {
    readonly id: string;
    findings?: readonly RepositoryFinding[];
    attachments?: Map<string, Promise<TicketAttachmentContent | null>>;
  };
  readonly summaryMaxLength: number;
  readonly severityLabels: readonly string[];
  readonly customerId: string;
  readonly ticket: Ticket;
  readonly conversation: readonly TicketConversationEntry[];
  readonly modules: readonly TicketBoardModule[];
  readonly devTypeLabels: readonly string[];
  readonly openDevItems: readonly DevItem[];
  readonly siblings?: readonly Ticket[];
  readonly refused?: string;
  readonly readAttachment?: (attachmentId: string) => Promise<TicketAttachmentContent | null>;
}

export type TicketTriageReply =
  | { readonly ok: true; readonly verdict: TicketTriageVerdict }
  | {
      readonly ok: false;
      readonly cause: 'invalid' | 'timeout' | 'failed' | 'no_model' | 'stopped';
      readonly refused?: string;
    }
  | {
      readonly ok: false;
      readonly cause: 'code_unreadable';
      readonly repositoryIds: readonly string[];
      readonly refused?: undefined;
    };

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
