// The hermetic revise (obligation-list-review-and-scoped-revision 3.2): what the Null architect
// submits on a revise — an envelope on the gate context's base that edits ONE part, the first the
// failed list names that a canned edit can change, and says which failed entries it fixes. Every
// other part of the previous design stands, so the `dispute` scenario's e2e spec sees a revision
// that changes only its part. Null when the run is not a revise.

import type { ReviseEdit } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import { failedEntryIds } from '../../review-protocol/failed-list.js';
import { partsInBounds } from '../../review-protocol/revise-run.js';

import type { DesignGateContext } from './gate.js';
import { designPartsOf, designPartValue } from './parts.js';
import { solutionDesignProtocol } from './review-protocol.js';
import type { SubmitDesignInput } from './schema.js';

const REVISED = 'Revised to fix the failed entries of the last review round (hermetic revise).';
const REASON = 'The hermetic revise changes this one part to fix the failed entries it names.';

// The fact lists a canned edit appends a line to, and the most entries each may hold.
const FACT_FIELDS: ReadonlyMap<string, number> = new Map([
  ['context', 9],
  ['goals', 20],
  ['nonGoals', 20],
]);

export function nullDesignRevise(
  ctx: Pick<DesignGateContext, 'revise' | 'reviewProtocol'>,
): Record<string, unknown> | null {
  const revise = ctx.revise;
  if (revise === undefined) return null;
  const base = revise.basePayload as SubmitDesignInput;
  const parts = designPartsOf(base);
  const named = partsInBounds(
    solutionDesignProtocol,
    revise,
    (payload) => payload.documentConformance,
  ).filter((part) => parts.includes(part));
  for (const part of [...named, 'context']) {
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

// One canned change to a part, or null when the part is not one a canned edit can change.
function cannedEdit(base: SubmitDesignInput, part: string): ReviseEdit | null {
  const value = designPartValue(base, part);
  if (part.startsWith('narrative ') && typeof value === 'string') {
    return { op: 'replace', part, value: `${value.trimEnd()}\n\n${REVISED}` };
  }
  const max = FACT_FIELDS.get(part);
  if (max !== undefined && Array.isArray(value) && value.length < max) {
    return { op: 'replace', part, value: [...(value as unknown[]), REVISED] };
  }
  if (part === 'risks' && Array.isArray(value) && isRecord(value[0])) {
    const [first, ...rest] = value as Record<string, unknown>[];
    return { op: 'replace', part, value: [{ ...first, mitigation: REVISED }, ...rest] };
  }
  if (part.startsWith('component ') && isRecord(value)) {
    const responsibility: unknown[] = Array.isArray(value['responsibility'])
      ? (value['responsibility'] as unknown[])
      : [];
    if (responsibility.length >= 8) return null;
    return {
      op: 'replace',
      part,
      value: { ...value, responsibility: [...responsibility, REVISED] },
    };
  }
  return null;
}
