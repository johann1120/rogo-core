import type { SiteConversationEvent } from '@rogo/site-api';
import { z } from 'zod';
import { getAgentSessionLog } from '../ports/AgentSessionLog.port.js';
import { type ConversationView, getConversations } from '../ports/Conversations.port.js';
import { SITE_SUMMARISED_EVENT, siteEventsOf } from './site-filter.js';

export const PRIMER_MESSAGES = 30;
const PRIMER_WINDOW = 1000;

export const siteSummarisedPayloadSchema = z.object({
  upToSeq: z.number().int().nonnegative(),
});

export interface PrimerFile {
  readonly name: string;
  readonly format: string;
  readonly version: number;
}

export interface Primer {
  readonly text: string;
  readonly upToSeq: number;
}

export interface SitePrimer {
  of(conv: ConversationView): Promise<Primer | null>;
  summarised(conv: ConversationView, upToSeq: number): Promise<void>;
}

export function openCardsOf(events: readonly SiteConversationEvent[]): string[] {
  const open = new Map<string, string>();
  for (const event of events) {
    if (event.type === 'proposal') open.set(event.id, event.summary);
    if (event.type === 'proposal.decided') open.delete(event.id);
  }
  return [...open.values()];
}

function said(event: SiteConversationEvent): string | null {
  if (event.type === 'message') return `The person (${event.at}): ${event.text}`;
  if (event.type === 'answer' && event.summarised === undefined && !event.notAnswered)
    return `You (${event.at}): ${event.text}`;
  return null;
}

export function primerOf(
  events: readonly SiteConversationEvent[],
  files: readonly PrimerFile[],
  openCards: readonly string[],
): Primer | null {
  const lastMessage = events.findLastIndex((event) => event.type === 'message');
  const before = lastMessage === -1 ? events : events.slice(0, lastMessage);
  const spoken = before.filter((event) => said(event) !== null);
  const recent = spoken.slice(-PRIMER_MESSAGES);
  if (recent.length === 0 && files.length === 0 && openCards.length === 0) return null;
  const lines = [
    '<earlier-conversation>',
    'This conversation continues from an earlier session that has ended. What was said before, oldest first:',
    ...recent.flatMap((event) => said(event) ?? []),
    ...(files.length > 0
      ? [
          'Files in this conversation:',
          ...files.map(
            (file) => `- ${file.name} (${file.format}, version ${String(file.version)})`,
          ),
        ]
      : []),
    ...(openCards.length > 0
      ? ['Cards still waiting for the person:', ...openCards.map((card) => `- ${card}`)]
      : []),
    '</earlier-conversation>',
  ];
  return { text: lines.join('\n'), upToSeq: before.at(-1)?.seq ?? 0 };
}

export function sitePrimerFromPorts(
  filesOf: (events: readonly SiteConversationEvent[]) => readonly PrimerFile[] = () => [],
): SitePrimer {
  return {
    async of(conv) {
      const stored = await getAgentSessionLog().readLatest(conv.sessionKey, PRIMER_WINDOW);
      const events = siteEventsOf(stored);
      return primerOf(events, filesOf(events), openCardsOf(events));
    },
    summarised: (conv, upToSeq) =>
      getConversations().emitPurposeEvent(conv.sessionKey, SITE_SUMMARISED_EVENT, { upToSeq }),
  };
}
