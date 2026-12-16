import { CARRIED_HEADING } from '../deliverables/requirements-brief.js';
// What a start carries, written into `requirements.md`
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 7a, "What a start carries"). Every
// design step already reads `requirements.md`, so no step changes: the section is there when the
// design reads the brief. Pure and idempotent: the same brief and the same `carried` render the
// same file, so a start retried after its branch was cut writes it again and commits nothing new.

import type { Carried, CarriedChangeRequest } from '../../../work-tracking/core/domain/carried.js';

export { CARRIED_HEADING } from '../deliverables/requirements-brief.js';

function changedLine(cr: CarriedChangeRequest): string {
  if (cr.changed.length === 0) return 'Changed: nothing recorded.';
  const parts = cr.changed.map(
    (c) => `${c.functionalAreaId} (${String(c.files)} file${c.files === 1 ? '' : 's'})`,
  );
  return `Changed, by functional area: ${parts.join(', ')}.`;
}

function renderChangeRequest(cr: CarriedChangeRequest): string {
  const where = cr.sameRepository ? 'this repository' : `\`${cr.repositoryName}\``;
  const lines = [`#### ${cr.displayNumber}: ${cr.title} (${where})`, '', changedLine(cr)];
  if (cr.documentsPath !== null) lines.push(`Its documents: \`${cr.documentsPath}\`.`);
  if (cr.prUrl !== null) lines.push(`Its PR: ${cr.prUrl}`);
  if (cr.mergeSha !== null) lines.push(`Merged as \`${cr.mergeSha}\`.`);
  if (!cr.sameRepository) {
    lines.push('Its repository is not in your checkout: its brief below is what you have of it.');
  }
  lines.push('', '<details><summary>Its brief</summary>', '', cr.brief, '', '</details>');
  return lines.join('\n');
}

// The section alone; empty when nothing was carried.
export function renderCarried(carried: Carried): string {
  if (carried.length === 0) return '';
  const notes = carried.filter((entry) => entry.note !== null && entry.note.trim() !== '');
  const out = [CARRIED_HEADING, ''];
  if (notes.length > 0) {
    out.push('Notes to this change request:', '');
    for (const entry of notes) out.push(`- From ${entry.from.displayNumber}: ${entry.note ?? ''}`);
    out.push('');
  }
  for (const entry of carried) {
    out.push(`### ${entry.from.displayNumber}: ${entry.from.title}`, '');
    if (entry.changeRequests.length === 0) out.push('It changed nothing through Rogo.', '');
    for (const cr of entry.changeRequests) out.push(renderChangeRequest(cr), '');
  }
  return out.join('\n').trimEnd();
}

// The brief with the section after it.
export function renderRequirements(brief: string, carried: Carried): string {
  const section = renderCarried(carried);
  if (section === '') return brief;
  return `${brief.trimEnd()}\n\n${section}\n`;
}
