// The hermetic revise of a change (obligation-list-review-and-scoped-revision 3.2): what the Null
// developer submits on a revise — an envelope on the gate context's base that edits ONE file's
// entry, the first file the failed list names (the `dispute` scenario's code review cites
// `README.md:1` or `package.json`), and says which failed entries it fixes. A file the base did
// not report gains an entry; every other file's entry stands, so the `dispute` scenario's e2e
// spec sees a revision that touches only what the failed entry permits. Like the canned whole
// report, it writes nothing to the work tree. Null when the run is not a revise.

import type { ReviseEdit } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import { failedEntryIds } from '../../review-protocol/failed-list.js';
import { partsInBounds } from '../../review-protocol/revise-run.js';

import type { DeveloperGateContext } from './gate.js';
import { developerPartsOf, developerPartValue } from './parts.js';
import { developerProtocol } from './review-protocol.js';
import type { SubmitFileChangesInput } from './schema.js';

const REVISED = 'Revised to fix the failed entries of the last review round (hermetic revise).';
const REASON = 'The hermetic revise changes this one file to fix the failed entries it names.';

// The most entries a file's `summary` holds (`fileChangeSchema`).
const MAX_FILE_FACTS = 4;

export function nullDeveloperRevise(
  ctx: Pick<DeveloperGateContext, 'revise' | 'reviewProtocol' | 'pathExists'>,
): Record<string, unknown> | null {
  const revise = ctx.revise;
  if (revise === undefined) return null;
  const base = revise.basePayload as SubmitFileChangesInput;
  const named = partsInBounds(
    developerProtocol,
    revise,
    (payload) => payload.documentConformance ?? [],
  ).filter((part) => !part.endsWith('*'));
  // The file a failed entry's anchor cites first: a finding's `target` (verified-review-cycle
  // 5.2) falls back to the first reported file when the cited one was not reported, and the
  // revise edits what the review cites.
  const cited = revise.failedList
    .flatMap((entry) =>
      (entry.source === 'reviewer' || entry.source === 'person') && entry.anchor !== null
        ? (developerProtocol.partsAt?.(entry.anchor, base) ?? [])
        : [],
    )
    .filter((part) => named.includes(part));
  // Nothing in bounds: the first file the base reported, with its reason.
  const fallback = developerPartsOf(base).slice(0, 1);
  for (const part of [...cited, ...named, ...fallback]) {
    const edit = cannedEdit(base, part, ctx.pathExists);
    if (edit === null) continue;
    return {
      base: { recordId: revise.baseRecordId, digest: revise.baseDigest },
      edits: [edit],
      fixes: [{ part: edit.part, entries: failedEntryIds(revise.failedList), reason: REASON }],
    };
  }
  return null;
}

// One canned change to a file's entry: a line appended to a reported file's summary, or a new
// entry for a file the base did not report — `modify` where it is in the work tree.
function cannedEdit(
  base: SubmitFileChangesInput,
  part: string,
  pathExists: DeveloperGateContext['pathExists'],
): ReviseEdit | null {
  const value = developerPartValue(base, part);
  if (isRecord(value)) {
    const summary = Array.isArray(value['summary']) ? (value['summary'] as unknown[]) : [];
    if (summary.length >= MAX_FILE_FACTS) return null;
    return { op: 'replace', part, value: { ...value, summary: [...summary, REVISED] } };
  }
  return {
    op: 'insert',
    part,
    value: {
      filePath: part,
      operation: pathExists === null || pathExists(part) ? 'modify' : 'create',
      isTest: false,
      summary: [REVISED],
    },
  };
}
