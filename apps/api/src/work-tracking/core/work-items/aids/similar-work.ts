// "Already in the list?" — the customer's open work items that look like the
// draft, each with its reason (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 3b). A question to Ask; a word-overlap check is not wanted.
//
// The candidates are the customer's open work items in the draft's functional
// areas, the areas above them and the areas under them (R28) — or every open
// one while the draft names no area. The model may only name candidates: an
// answer naming anything else is dropped.
//
// Ids resolve both ways (_plans/functional-areas/functional-area-hierarchy.md,
// step 2.4): a draft area named by a former id is the areas it became, and an
// open work item still naming one of the related areas by a former id is a
// candidate.

import type { AidDraft, SimilarWorkSuggestion } from '@rogo/api-schemas';
import { z } from 'zod';
import {
  ancestorsOf,
  descendantsOf,
} from '../../../../governance/core/code-map-driven-governance/functional-area-store.js';
import {
  definitionsOf,
  resolveIds,
} from '../../../../governance/core/code-map-driven-governance/hierarchy.js';
import { ask } from '../../../../models/core/ask/ask.js';
import type { Viewer } from '../../../../shared/core/domain/access-scope.js';
import { displayNumber, kindRules } from '../kinds.js';
import { getWorkItemStore } from '../ports/WorkItemStore.port.js';
import type { WorkItemListRow } from '../types.js';
import { instructionsSection, mapsOf, repositoryInstructions } from './context.js';

export const SIMILAR_WORK = 'similar_work';
// Enough for the model to compare; a customer's open work is rarely more.
const MAX_CANDIDATES = 150;

const answerSchema = z.object({
  items: z
    .array(z.object({ workItem: z.string().min(1).max(20), reason: z.string().min(1).max(300) }))
    .max(3),
});

async function candidatesOf(draft: AidDraft, viewer: Viewer): Promise<WorkItemListRow[]> {
  const maps = await mapsOf(
    draft.functionalAreas.map((a) => a.repositoryId),
    viewer,
  );
  const keys = new Set<string>();
  for (const { repositoryId, functionalAreaId } of draft.functionalAreas) {
    keys.add(`${repositoryId}:${functionalAreaId}`);
    const map = maps.get(repositoryId);
    if (map === undefined) continue;
    const formerly = new Map(
      definitionsOf(map.index).map((definition) => [definition.id, definition.formerly]),
    );
    for (const current of resolveIds(map.index, [functionalAreaId])) {
      const related = [
        current,
        ...ancestorsOf(map.index, current),
        ...descendantsOf(map.index, current),
      ];
      for (const id of related) {
        keys.add(`${repositoryId}:${id}`);
        for (const former of formerly.get(id) ?? []) keys.add(`${repositoryId}:${former}`);
      }
    }
  }
  const page = await getWorkItemStore().list(
    {
      customerId: draft.customerId,
      statuses: ['todo', 'in_progress'],
      ...(keys.size > 0 && { functionalAreas: [...keys] }),
      limit: MAX_CANDIDATES,
    },
    viewer,
  );
  return page.rows.filter((row) => !row.context && row.id !== draft.id);
}

function promptOf(draft: AidDraft, candidates: WorkItemListRow[], instructions: string): string {
  const lines = candidates.map(
    (row) => `- ${displayNumber(row.kind, row.number)} (${kindRules(row.kind).noun}): ${row.title}`,
  );
  return (
    [
      `Someone is adding a work item (${kindRules(draft.kind).noun}). Which of the customer's open work items already ask for the same thing, or are the same problem?`,
      '',
      `Title: ${draft.title}`,
      `${kindRules(draft.kind).descriptionLabel}: ${draft.description === '' ? '(not written yet)' : draft.description}`,
      '',
      'Open work items:',
      ...lines,
      '',
      'Name at most three, by number, only where one would be a duplicate or should be read first; each with one sentence saying why. Name none when nothing fits: an empty list is a good answer.',
    ].join('\n') + instructions
  );
}

export async function similarWork(
  draft: AidDraft,
  viewer: Viewer,
  signal?: AbortSignal,
): Promise<SimilarWorkSuggestion[]> {
  if (draft.title.trim() === '') return [];
  const candidates = await candidatesOf(draft, viewer);
  if (candidates.length === 0) return [];
  const maps = await mapsOf(
    draft.functionalAreas.map((a) => a.repositoryId),
    viewer,
  );
  const instructions = instructionsSection(
    repositoryInstructions(maps, SIMILAR_WORK, draft.functionalAreas),
  );
  const answer = await ask({
    purpose: SIMILAR_WORK,
    prompt: promptOf(draft, candidates, instructions),
    output: {
      description:
        'The open work items that look like the new one: at most three, each by its number (as `B-17`) with one sentence of reason. An empty list when none does.',
      schema: answerSchema,
      example: {
        items: [{ workItem: 'B-17', reason: 'The same symptom after a worker restart.' }],
      },
    },
    scope: {
      clientId: draft.clientId,
      customerId: draft.customerId,
      repositoryId: draft.functionalAreas[0]?.repositoryId ?? null,
    },
    ...(signal !== undefined && { signal }),
  });
  if (!answer.ok) return [];
  const byNumber = new Map(candidates.map((row) => [displayNumber(row.kind, row.number), row]));
  const seen = new Set<string>();
  const out: SimilarWorkSuggestion[] = [];
  for (const item of answer.value.items) {
    const row = byNumber.get(item.workItem.trim().toUpperCase());
    if (row === undefined || seen.has(row.id)) continue;
    seen.add(row.id);
    out.push({
      workItem: {
        id: row.id,
        kind: row.kind,
        displayNumber: displayNumber(row.kind, row.number),
        title: row.title,
        status: row.status,
      },
      reason: item.reason,
    });
  }
  return out;
}
