// The design and plan gates' "Now" block (_plans/gate-cycle-history.md,
// Phase 4): which of the producer's documents changed since its previous
// round, read from git. A reviewer in round 3 sees at once whether the design
// it objected to was touched at all. Pure: the reader does the diff.

import { PLAN_FILE_YAML } from '../deliverables/layout.js';

import type { GatePosition } from './gate.js';
import { byteOrder } from './now.js';
import type { GateTrail } from './trail.js';

// The documents each document-producing gate's producer writes, relative to
// the CR docs dir: a folder (trailing `/`) or one file. The phase gate's
// producer writes code, and has the worktree "Now" block instead.
const PRODUCER_DOCUMENTS: ReadonlyMap<string, readonly string[]> = new Map([
  ['solution_architect', ['design/']],
  // The detailed design writes one document (_plans/mvp-rework/07-design-split.md).
  ['detailed_design', ['design/detailed-design.md']],
  ['release_planner', [PLAN_FILE_YAML]],
]);

export function producerDocuments(producer: string): readonly string[] | null {
  return PRODUCER_DOCUMENTS.get(producer) ?? null;
}

// What a producer's folder holds that is another producer's (_plans/mvp-rework/07-design-split.md):
// `design/` is the architect's, but the detailed design and its review write there too, after the
// architect's gate — its reviewers' "Now" block leaves them out. Relative to the CR docs dir.
const OTHER_PRODUCERS_DOCUMENTS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['solution_architect', new Set(['design/detailed-design.md', 'design/detailed-review.md'])],
]);

/** Whether `document` (relative to the CR docs dir) is another producer's, in `producer`'s folder. */
export function isOtherProducersDocument(producer: string, document: string): boolean {
  return OTHER_PRODUCERS_DOCUMENTS.get(producer)?.has(document) ?? false;
}

// The producer delivery to diff from: the one before the delivery the run is
// looking at. A reviewer in round N reviews delivery N, so it diffs from N−1;
// the producer's revise turn in round N last delivered N−1, so from N−2. Only
// a delivery the trail kept counts — a folder left over from an earlier run
// of the gate is no base. Null when there is none.
export function docsBaseOf(
  position: GatePosition,
  trail: GateTrail,
): { cycle: number; sha: string } | null {
  const cycle = position.role === 'reviewer' ? position.cycle - 1 : position.cycle - 2;
  if (cycle < 1) return null;
  const sha = trail.rounds.find((r) => r.cycle === cycle)?.producer?.deliveredSha ?? null;
  return sha === null ? null : { cycle, sha };
}

export interface DocsNow {
  sinceCycle: number;
  // Relative to the CR docs dir, in path order.
  documents: { path: string; changed: boolean }[];
}

// `documents` and `changed` are both relative to the CR docs dir.
export function docsNowOf(
  sinceCycle: number,
  documents: readonly string[],
  changed: ReadonlySet<string>,
): DocsNow {
  return {
    sinceCycle,
    documents: [...documents]
      .toSorted(byteOrder)
      .map((p) => ({ path: p, changed: changed.has(p) })),
  };
}

export function renderDocsNow(now: DocsNow): string {
  const lines = [
    `### Now — the documents since the cycle ${String(now.sinceCycle)} delivery (from the store, not from any report)`,
  ];
  if (now.documents.length === 0) lines.push('  (no documents)');
  for (const d of now.documents)
    lines.push(`  ${d.changed ? 'changed  ' : 'unchanged'}  ${d.path}`);
  return lines.join('\n');
}
