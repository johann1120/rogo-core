import type { WorkflowStepRow } from './workflow.js';

export function testSelectionOwnerOf(
  rows: readonly WorkflowStepRow[] | null | undefined,
): string | null {
  for (const row of rows ?? [])
    if (row.kind === 'activity' && row.config.selectsTests === true) return row.activityType;
  return null;
}

const OPEN = /^<!-- tests:(design|decision) -->$/u;
const CLOSE = '<!-- /tests -->';

export function testSelectionText(text: string, owner: string | null | undefined): string {
  if (!text.includes(CLOSE)) return text;
  const kept: string[] = [];
  let within: 'design' | 'decision' | null = null;
  const wanted = owner == null ? 'design' : 'decision';
  for (const line of text.split('\n')) {
    const opened = OPEN.exec(line)?.[1];
    if (opened === 'design' || opened === 'decision') within = opened;
    else if (line === CLOSE) within = null;
    else if (within === null || within === wanted) kept.push(line);
  }
  return kept.join('\n');
}
