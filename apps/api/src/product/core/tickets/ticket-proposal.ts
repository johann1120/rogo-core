import type { TicketTriageDevItem, TicketTriageEnrichment } from '@rogo/api-schemas';

import {
  TRIAGE_CODE_READ,
  TRIAGE_LIKELY_CODE,
  TRIAGE_POSSIBLE_CAUSE,
} from '../../../shared/core/domain/triage-sections.js';

export interface TicketProposalText {
  readonly workKind: 'bug' | 'request';
  readonly title: string;
  readonly description: string;
  readonly expected: string | null;
  readonly steps: string | null;
  readonly rationale: string;
}

export function proposalKeyOf(connectionId: string, devItemId: string): string {
  return `monday:${connectionId}:${devItemId}`;
}

function section(title: string, body: string | undefined): string[] {
  return body === undefined || body.trim() === '' ? [] : [`## ${title}\n\n${body.trim()}`];
}

function bullets(items: readonly string[]): string | undefined {
  return items.length === 0 ? undefined : items.map((item) => `- ${item}`).join('\n');
}

export function proposalTextOf(
  ticket: { readonly id: string; readonly name: string },
  item: TicketTriageDevItem,
  enrichment: TicketTriageEnrichment,
): TicketProposalText {
  const workKind = item.kind;
  if (workKind === 'other') throw new Error('Only bugs and requests may be proposed.');
  const bug = workKind === 'bug';
  const wanted = item.whatNeedsDoing;
  const description = [
    bug ? enrichment.summary : wanted,
    ...(bug || wanted === enrichment.summary ? [] : section('Summary', enrichment.summary)),
    ...section(
      TRIAGE_CODE_READ,
      bullets(item.codeEvidence.map((cited) => `${cited.path}: ${cited.why}`)),
    ),
    ...section(TRIAGE_LIKELY_CODE, bullets(enrichment.likelyCode)),
    ...section(TRIAGE_POSSIBLE_CAUSE, enrichment.cause),
    ...(bug ? [] : section('How to reproduce', enrichment.reproduction)),
    ...section('Source', `Monday ticket ${ticket.id}: ${ticket.name}`),
  ].join('\n\n');
  const steps = enrichment.reproduction?.trim() ?? '';
  return {
    workKind,
    title: item.title,
    description,
    expected: bug ? wanted : null,
    steps: bug && steps !== '' ? steps : null,
    rationale: `Triaged from Monday ticket ${ticket.id}: ${enrichment.summary}`,
  };
}
