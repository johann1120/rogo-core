import { sectionRange, splitLines } from '@rogo/api-schemas/primitives';

export const CARRIED_HEADING = '## Before you begin: what this comes after';
export const FILES_HEADING = '## Files attached to the request';
export const PARALLEL_HEADING = '## Work being built alongside this change';

export function requirementsBrief(content: string): string {
  let brief = content;
  for (const heading of [FILES_HEADING, CARRIED_HEADING, PARALLEL_HEADING]) {
    const range = sectionRange(brief, heading.slice(3), { levels: [2] });
    if (range === null) continue;
    const lines = splitLines(brief);
    brief = [...lines.slice(0, range.start - 1), ...lines.slice(range.end)].join('\n');
  }
  return brief.trimEnd();
}
