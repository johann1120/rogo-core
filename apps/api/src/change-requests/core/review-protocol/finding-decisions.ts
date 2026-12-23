import type { ClosedRow } from '@rogo/api-schemas';
import type { FailedEntry } from './failed-list.js';

type ReviewerEntry = Extract<FailedEntry, { source: 'reviewer' }>;

export function settlesFinding(row: ClosedRow): boolean {
  if (row.status === 'accepted_dispute') return Boolean(row.note?.trim());
  return row.status === 'closed' && row.evidence.some((place) => place.trim() !== '');
}

function settleAnswers(
  open: Map<string, ReviewerEntry>,
  reviewer: string,
  rows: readonly ClosedRow[],
) {
  const decisions = new Map<string, ClosedRow | null>();
  for (const row of rows) decisions.set(row.id, decisions.has(row.id) ? null : row);
  for (const [id, row] of decisions)
    if (row !== null && open.get(id)?.reviewer === reviewer && settlesFinding(row)) open.delete(id);
}

export function outstandingFindings(
  prior: readonly FailedEntry[],
  incoming: readonly FailedEntry[],
  answers: readonly { reviewer: string; rows: readonly ClosedRow[] }[],
): FailedEntry[] {
  const open = new Map<string, ReviewerEntry>();
  for (const entry of prior) {
    if (entry.source === 'reviewer' && entry.origin !== undefined) open.set(entry.origin.id, entry);
  }
  for (const { reviewer, rows } of answers) settleAnswers(open, reviewer, rows);
  for (const entry of incoming) {
    if (entry.source !== 'reviewer' || entry.origin === undefined) continue;
    const { id, predecessor } = entry.origin;
    if (predecessor !== undefined && open.get(predecessor)?.reviewer === entry.reviewer)
      open.delete(predecessor);
    open.set(id, entry);
  }
  return [...open.values()];
}

export function decisionRefusal(
  rows: readonly ClosedRow[],
  owed: readonly { id: string; response?: { status: string } }[],
  findings: readonly { blocking: boolean; predecessor?: string }[],
): string | null {
  const open = new Map(owed.map((row) => [row.id, row]));
  const kept = new Set<string>();
  for (const row of rows) {
    const original = open.get(row.id);
    if (!original) return 'Unknown or duplicate decision: ' + row.id;
    open.delete(row.id);
    if (row.status === 'not_closed') {
      if (!row.note?.trim()) return 'Name the unmet acceptance condition for ' + row.id;
      kept.add(row.id);
      continue;
    }
    const invalid = invalidSettlement(original.response?.status, row);
    if (invalid !== null) return invalid;
  }
  if (open.size > 0) return 'Missing decisions: ' + [...open.keys()].join(', ');
  return linkRefusal(kept, findings);
}
function linkRefusal(
  kept: Set<string>,
  findings: readonly { blocking: boolean; predecessor?: string }[],
) {
  for (const finding of findings) {
    if (finding.predecessor === undefined) continue;
    if (!finding.blocking || !kept.delete(finding.predecessor))
      return 'Link each continuing blocker to exactly one open predecessor: ' + finding.predecessor;
  }
  return kept.size > 0
    ? 'Keep the blocking finding and cite its predecessor: ' + [...kept].join(', ')
    : null;
}

function invalidSettlement(status: string | undefined, row: ClosedRow) {
  if (status === 'blocked') return 'A missing dependency cannot be closed by review: ' + row.id;
  if ((status === 'disputed') !== (row.status === 'accepted_dispute'))
    return 'Answer the dispute explicitly; only a dispute can be accepted: ' + row.id;
  if (!settlesFinding(row))
    return 'Provide evidence for closure or a reason for accepting the dispute: ' + row.id;
  return null;
}
