// The hermetic revise of a plan (obligation-list-review-and-scoped-revision 3.2): what the Null
// planner submits on a revise — an envelope on the gate context's base that edits ONE part, the
// first the failed list names that a canned edit can change (the `dispute` scenario's plan review
// anchors on the plan's first phase), and says which failed entries it fixes. Every other part of
// the previous plan stands, so the `dispute` scenario's e2e spec sees a revision that changes only
// its part. Null when the run is not a revise.

import type { ReviseEdit } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import { failedEntryIds } from '../../review-protocol/failed-list.js';
import { partsInBounds } from '../../review-protocol/revise-run.js';

import type { ReleasePlanGateContext } from './gate.js';
import { planPartsOf, planPartValue } from './parts.js';
import { releasePlanProtocol } from './review-protocol.js';
import type { SubmitReleasePlanInput } from './schema.js';

const REVISED = 'Revised to fix the failed entries of the last review round (hermetic revise).';
const REASON = 'The hermetic revise changes this one part to fix the failed entries it names.';

// The most entries a phase's `delivers` and the plan's `summary` hold (`facts()`'s default).
const MAX_FACTS = 7;

export function nullReleasePlanRevise(
  ctx: Pick<ReleasePlanGateContext, 'revise' | 'reviewProtocol'>,
): Record<string, unknown> | null {
  const revise = ctx.revise;
  if (revise === undefined) return null;
  const base = revise.basePayload as SubmitReleasePlanInput;
  const parts = planPartsOf(base);
  const named = partsInBounds(
    releasePlanProtocol,
    revise,
    (payload) => payload.documentConformance,
  ).filter((part) => parts.includes(part));
  // Nothing in bounds a canned edit can change: the summary, with its reason.
  for (const part of [...named, 'summary']) {
    const edit = cannedEdit(base, part);
    if (edit === null) continue;
    return {
      base: { recordId: revise.baseRecordId, digest: revise.baseDigest },
      edits: [edit],
      fixes: [{ part: edit.part, entries: failedEntryIds(revise.failedList), reason: REASON }],
    };
  }
  return null;
}

// One canned change to a part, or null when the part is not one a canned edit can change: a
// phase's deliverables, a step's `doneMeans`, the plan's summary — one line appended.
function cannedEdit(base: SubmitReleasePlanInput, part: string): ReviseEdit | null {
  const value = planPartValue(base, part);
  if (part === 'summary' && Array.isArray(value)) {
    return value.length < MAX_FACTS
      ? { op: 'replace', part, value: [...(value as unknown[]), REVISED] }
      : null;
  }
  if (!isRecord(value)) return null;
  const delivers = value['delivers'];
  if (Array.isArray(delivers)) {
    return delivers.length < MAX_FACTS
      ? {
          op: 'replace',
          part,
          value: { ...value, delivers: [...(delivers as unknown[]), REVISED] },
        }
      : null;
  }
  const doneMeans = value['doneMeans'];
  if (Array.isArray(doneMeans)) {
    return {
      op: 'replace',
      part,
      value: { ...value, doneMeans: [...(doneMeans as unknown[]), REVISED] },
    };
  }
  return null;
}
