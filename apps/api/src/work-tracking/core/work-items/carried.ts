// What a start carries from what a change request comes after
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 7a, "What a start carries"): for each
// predecessor that completed, the note to this one, then what each of its change requests
// changed, where its documents are and its PR. A change request it comes after gives one entry;
// a work item its work item comes after gives one entry with each of its completed change
// requests (only for a change request of its work item's first wave, as readiness reads it).
// The CR workflow writes it into `requirements.md`.

import { truncate } from '@rogo/api-schemas/primitives';
import {
  type ChangeRequestSummary,
  type CompletedFacts,
  getChangeRequestGateway,
} from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { BRIEF_CLIP, type Carried, type CarriedChangeRequest } from '../domain/carried.js';
import { displayNumber } from './kinds.js';
import { type ChainFacts, inFirstWave } from './readiness.js';

function carriedChangeRequest(
  summary: ChangeRequestSummary,
  facts: CompletedFacts | undefined,
  repositoryId: string,
): CarriedChangeRequest {
  const sameRepository = summary.repositoryId === repositoryId;
  return {
    displayNumber: summary.displayNumber,
    repositoryName: summary.repositoryName,
    title: summary.title,
    prUrl: facts?.prUrl ?? summary.prUrl,
    mergeSha: facts?.mergeSha ?? null,
    changed: facts?.changed.map((c) => ({ ...c })) ?? [],
    sameRepository,
    documentsPath: sameRepository ? (facts?.documentsPath ?? null) : null,
    brief: truncate(facts?.requirements ?? '', BRIEF_CLIP),
  };
}

interface Entry {
  from: Carried[number]['from'];
  note: string | null;
  crs: ChangeRequestSummary[];
}

function completedOf(facts: ChainFacts, id: string): ChangeRequestSummary[] {
  const summary = facts.summaries.get(id);
  return summary?.status === 'completed' ? [summary] : [];
}

// Each change request it comes after that completed.
function ownEntries(changeRequestId: string, facts: ChainFacts): Entry[] {
  return (facts.comesAfter.get(changeRequestId) ?? []).flatMap((row) =>
    completedOf(facts, row.afterId).map((summary) => ({
      from: {
        kind: 'change_request' as const,
        id: summary.id,
        displayNumber: summary.displayNumber,
        title: summary.title,
      },
      note: row.note,
      crs: [summary],
    })),
  );
}

// Each work item its work item comes after, done or with a change request that completed: only
// for a change request of its work item's first wave, as readiness reads it.
function workItemEntries(changeRequestId: string, facts: ChainFacts): Entry[] {
  const link = facts.links.get(changeRequestId);
  if (link === undefined || !inFirstWave(changeRequestId, facts)) return [];
  return (facts.workItemAfter.get(link.workItemId) ?? []).flatMap((row) => {
    const item = facts.predecessorItems.get(row.afterWorkItemId);
    if (item === undefined) return [];
    const crs = item.changeRequestIds.flatMap((id) => completedOf(facts, id));
    if (crs.length === 0 && item.status !== 'done') return [];
    return [
      {
        from: {
          kind: 'work_item' as const,
          id: item.id,
          displayNumber: displayNumber(item.kind, item.number),
          title: item.title,
        },
        note: row.note,
        crs,
      },
    ];
  });
}

// `repositoryId`: the starting change request's own, to say which predecessors share it.
export async function carriedFor(
  changeRequestId: string,
  repositoryId: string,
  facts: ChainFacts,
  viewer: Viewer,
): Promise<Carried> {
  const entries = [
    ...ownEntries(changeRequestId, facts),
    ...workItemEntries(changeRequestId, facts),
  ];
  if (entries.length === 0) return [];
  const ids = [...new Set(entries.flatMap((entry) => entry.crs.map((cr) => cr.id)))];
  const completedFacts =
    ids.length === 0
      ? new Map<string, CompletedFacts>()
      : await getChangeRequestGateway().completedFacts(ids, viewer);
  return entries.map((entry) => ({
    from: entry.from,
    note: entry.note,
    changeRequests: entry.crs.map((cr) =>
      carriedChangeRequest(cr, completedFacts.get(cr.id), repositoryId),
    ),
  }));
}
