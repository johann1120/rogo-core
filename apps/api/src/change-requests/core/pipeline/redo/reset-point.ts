// The commit a redo returns the branch to (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 9a "Prepared once", step 1): among the steps it runs again, in the frozen definition's order,
// the first whose latest run's `head_at_start` is an ancestor of HEAD; that head. None: nothing
// to reset, and the redone step runs on top, as before 9a.
//
// A run's head is its first activity's, never a commit's parent: an interactive step and the
// phase committer each make several commits. "Latest run" keeps an earlier redo's work (after
// redo 1 of the design merged main, the design's latest run started from that merge, so redo 2
// returns to it); "ancestor of HEAD" drops runs an earlier reset already removed. A run starts
// after the newest applied redo that came before its latest record.

import { commitAncestry } from '../../../../shared/core/domain/commit-ancestry.js';
import type { IGitService } from '../../../../shared/core/ports/GitService.port.js';
import type { ActivityRecordRow } from '../../domain/activity-record.js';
import type { RedoRequest } from '../../ports/RedoRequests.port.js';

import type { ReplayedStep } from './target.js';

export interface HeadRecord {
  readonly stepKey: string | null;
  readonly createdAt: Date;
  readonly headAtStart: string | null;
}

export interface ResetCandidate {
  readonly prefix: string;
  readonly label: string;
  readonly head: string;
}

// The step key the executor filed a record under.
export function stepKeyOf(record: Pick<ActivityRecordRow, 'inputData'>): string | null {
  const key = record.inputData?.['stepKey'];
  return typeof key === 'string' ? key : null;
}

export function headRecordOf(record: ActivityRecordRow): HeadRecord {
  return {
    stepKey: stepKeyOf(record),
    createdAt: record.createdAt,
    headAtStart: record.headAtStart ?? null,
  };
}

// Where one run ends and the next begins: every redo the workflow applied.
export function runBoundaries(requests: readonly RedoRequest[]): Date[] {
  return requests.flatMap((r) => (r.appliedAt === null ? [] : [r.appliedAt]));
}

// The records of the step under `prefix` that belong to its latest run, oldest first.
export function latestRun<T extends HeadRecord>(
  records: readonly T[],
  prefix: string,
  boundaries: readonly Date[],
): T[] {
  const mine = records
    .filter((r) => r.stepKey?.startsWith(prefix) === true)
    .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const last = mine.at(-1);
  if (last === undefined) return [];
  const before = boundaries.filter((b) => b.getTime() < last.createdAt.getTime());
  if (before.length === 0) return mine;
  const since = Math.max(...before.map((b) => b.getTime()));
  return mine.filter((r) => r.createdAt.getTime() > since);
}

// The steps whose latest run recorded the head it started from, in replay order.
export function resetCandidates(
  steps: readonly ReplayedStep[],
  records: readonly HeadRecord[],
  boundaries: readonly Date[],
): ResetCandidate[] {
  const out: ResetCandidate[] = [];
  for (const step of steps) {
    const head = latestRun(records, step.prefix, boundaries)[0]?.headAtStart ?? null;
    if (head !== null) out.push({ prefix: step.prefix, label: step.label, head });
  }
  return out;
}

// What a restart carries its intake from (_plans/conversation-windows-and-detail-level.md 6.1):
// the commit the start put the brief and the intake documents in (the `request_intake` record's),
// else the head the first step's latest run started from — the branch held them then, and nothing
// a step wrote. Null: neither was recorded, and the branch is not reset, as for a redo whose steps
// ran before `head_at_start`.
export function intakeHeadOf(
  records: readonly Pick<ActivityRecordRow, 'activityType' | 'status' | 'deliveredSha'>[],
  candidates: readonly ResetCandidate[],
  first: Pick<ReplayedStep, 'prefix'> | undefined,
): string | null {
  const intake = records.find((r) => r.activityType === 'request_intake' && r.status === 'success');
  const delivered = intake?.deliveredSha ?? null;
  if (delivered !== null) return delivered;
  if (first === undefined) return null;
  return candidates.find((c) => c.prefix === first.prefix)?.head ?? null;
}

// `a` is `b` or one of its ancestors. `merge-base --is-ancestor` answers with its exit code
// alone, which simple-git swallows; the merge base of the two is the same question.
export async function isAncestor(
  git: Pick<IGitService, 'mergeBase'>,
  repositoryId: string,
  a: string,
  b: string,
): Promise<boolean> {
  return (await commitAncestry(git, repositoryId, a, b)) === 'ancestor';
}

export async function findResetPoint(
  git: Pick<IGitService, 'mergeBase'>,
  repositoryId: string,
  candidates: readonly ResetCandidate[],
  head: string,
): Promise<ResetCandidate | null> {
  for (const candidate of candidates) {
    if (await isAncestor(git, repositoryId, candidate.head, head)) return candidate;
  }
  return null;
}
