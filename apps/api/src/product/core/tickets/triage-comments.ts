import type { TicketTriageDevItem, TicketTriageEnrichment } from '@rogo/api-schemas';
import { truncate } from '@rogo/api-schemas/primitives';

const ESCAPES: ReadonlyMap<string, string> = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
]);

function text(value: string): string {
  return value.replaceAll(/[&<>"]/g, (char) => ESCAPES.get(char) ?? char);
}

function paragraph(value: string): string {
  return `<p>${text(value)}</p>`;
}

function titled(title: string, value: string): string {
  return `<p><strong>${text(title)}</strong></p>${paragraph(value)}`;
}

function listed(tag: 'ol' | 'ul', items: readonly string[]): string {
  const entries = items.map((item) => `<li>${text(item)}</li>`).join('');
  return `<${tag}>${entries}</${tag}>`;
}

export function questionsComment(questions: readonly string[]): string {
  return [
    paragraph('Please help the team by answering these questions.'),
    listed('ol', questions),
  ].join('');
}

export function unsortedComment(reason: string): string {
  return `${paragraph('This ticket is linked to the catch-all for review.')}${paragraph(reason)}`;
}

export function reminderComment(): string {
  return paragraph('Please share any answers you have to the questions above.');
}

export function enrichmentComment(
  ticket: { readonly id: string; readonly name: string },
  item: Pick<TicketTriageDevItem, 'kind' | 'whatNeedsDoing' | 'codeEvidence'>,
  enrichment: TicketTriageEnrichment,
  finding?: string,
): string {
  const parts = [
    paragraph(`From ticket ${ticket.id}: ${ticket.name}`),
    titled('What needs doing', item.whatNeedsDoing),
    titled('Summary', enrichment.summary),
  ];
  if (finding !== undefined) parts.push(titled('Why it belongs in this module', finding));
  if (item.codeEvidence.length > 0)
    parts.push(
      `<p><strong>Code read</strong></p>`,
      listed(
        'ul',
        item.codeEvidence.map((cited) => `${cited.path}: ${cited.why}`),
      ),
    );
  if (enrichment.likelyCode.length > 0)
    parts.push(
      `<p><strong>Likely code</strong> (a hypothesis from the code map, not a reading of the code)</p>`,
      listed('ul', enrichment.likelyCode),
    );
  if (enrichment.duplicates.length > 0)
    parts.push(
      `<p><strong>Possibly related items</strong></p>`,
      listed('ul', enrichment.duplicates),
    );
  if (item.kind === 'bug' && enrichment.cause !== undefined && enrichment.cause !== '')
    parts.push(titled('Likely cause', enrichment.cause));
  if (
    item.kind === 'bug' &&
    enrichment.reproduction !== undefined &&
    enrichment.reproduction !== ''
  )
    parts.push(titled('Reproduction', enrichment.reproduction));
  return parts.join('');
}

export function mondayItemUrl(boardId: string, itemId: string): string {
  return `https://monday.com/boards/${encodeURIComponent(boardId)}/pulses/${encodeURIComponent(itemId)}`;
}

export function replyComment(boardId: string, ticketId: string, reply: string) {
  const url = mondayItemUrl(boardId, ticketId);
  return `<p>Reply on <a href="${url}">ticket ${text(ticketId)}</a></p><blockquote>${text(truncate(reply, 1500, { noting: true }))}</blockquote>`;
}
