import type { ReviseFixesRow } from '@rogo/api-schemas';
import { type FindingResponse, findingRevisionShape, reviseBaseRefSchema } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import type { GateFinding } from '../structured-contract/gate-findings.js';
import type { ReviseBase } from './revise-base.js';

export interface TreeWork {
  // Whether the tree's difference from the previous delivery was read.
  readonly read: boolean;
}

function treeResponseProblem(
  response: FindingResponse,
  changed: ReadonlySet<string>,
  tree: TreeWork,
): string | null {
  if (response.status !== 'fixed') return null;
  if (tree.read && changed.size === 0)
    return 'A fixed finding needs a change: this revision changed nothing since your previous delivery. Make the fix, or answer `disputed` with counterevidence or `blocked` with what is missing.';
  const absent = response.parts.filter((part) => !changed.has(part));
  return tree.read && absent.length > 0
    ? `The parts it names did not change since your previous delivery: ${absent.join(', ')}. Name only what changed, or leave \`parts\` empty.`
    : null;
}

function responseProblem(
  response: FindingResponse,
  changed: ReadonlySet<string>,
  fixes: readonly ReviseFixesRow[],
): string | null {
  const linked = new Set(
    fixes.filter((row) => row.entries.includes(response.id)).map((row) => row.part),
  );
  if (response.status !== 'fixed') {
    return response.parts.length === 0 && linked.size === 0
      ? null
      : 'Only a fixed finding can claim changed parts or fixes.';
  }
  const parts = new Set(response.parts);
  if (
    parts.size === 0 ||
    parts.size !== response.parts.length ||
    linked.size !== parts.size ||
    response.parts.some((part) => !changed.has(part) || !linked.has(part))
  )
    return 'A fixed finding must name exactly its changed parts and corresponding fixes rows.';
  return null;
}

function refusal(reason: string): GateFinding[] {
  return [{ code: 'invalid_finding_response', reason }];
}

export function responseFindings(
  revise: ReviseBase,
  payload: unknown,
  changed: readonly string[],
  fixes: readonly ReviseFixesRow[],
  tree?: TreeWork,
): GateFinding[] {
  const owed = new Set(
    revise.failedList.flatMap((entry) =>
      entry.source === 'reviewer' && entry.origin !== undefined ? [entry.origin.id] : [],
    ),
  );
  if (!isRecord(payload)) return refusal('Missing revision responses.');
  if (owed.size === 0 && payload['responses'] === undefined) return [];
  const base = reviseBaseRefSchema.safeParse(payload['responseBase']).data;
  if (base?.recordId !== revise.baseRecordId || base.digest !== revise.baseDigest)
    return refusal('Answer the findings against this exact base record and digest.');
  const responses = findingRevisionShape.responses.safeParse(payload['responses']).data;
  if (responses === undefined) return refusal('Every open finding needs a response with proof.');
  const actual = new Set(changed);
  for (const response of responses) {
    if (!owed.delete(response.id))
      return refusal(`Duplicate, foreign or stale finding: ${response.id}.`);
    const problem =
      tree === undefined
        ? responseProblem(response, actual, fixes)
        : treeResponseProblem(response, actual, tree);
    if (problem !== null) return refusal(`${response.id}: ${problem}`);
  }
  return owed.size === 0 ? [] : refusal(`Missing responses for: ${[...owed].join(', ')}.`);
}
