// Repo checks per round for `pnpm cr:timing` (developer-loop-speed-and-judge-convergence 2.6): each
// run of a doer's repository checks at the end of a round — the judge round it came before, its
// seconds, whether a run kept on the same tree answered instead (skipped) and its outcome — read
// from the record's validation record (its `run` part's `validationRecord.repoChecks`, read through
// the contract reader) beside the judge's rounds. Pure. A record whose run checked nothing has none
// (null).

import { readDelivery } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

export interface RepoCheckRun {
  judgeRound: number;
  seconds: number;
  skipped: boolean;
  outcome: string;
}

export interface StepRepoChecks {
  runs: RepoCheckRun[];
  // The judge rounds the same run asked.
  judgeRounds: number;
}

function runOf(value: unknown): RepoCheckRun | null {
  if (!isRecord(value)) return null;
  const { judgeRound, seconds, skipped, outcome } = value;
  if (
    typeof judgeRound !== 'number' ||
    typeof seconds !== 'number' ||
    typeof skipped !== 'boolean' ||
    typeof outcome !== 'string'
  )
    return null;
  return { judgeRound, seconds, skipped, outcome };
}

/** A run's repository checks per round; null for a record whose run recorded none. */
export function stepRepoChecksOf(outputData: unknown): StepRepoChecks | null {
  const record = readDelivery(outputData).run.validationRecord;
  if (!isRecord(record) || !Array.isArray(record['repoChecks'])) return null;
  const runs = record['repoChecks'].flatMap((entry) => {
    const run = runOf(entry);
    return run === null ? [] : [run];
  });
  if (runs.length === 0) return null;
  const judge = record['judge'];
  const rounds = isRecord(judge) && Array.isArray(judge['rounds']) ? judge['rounds'] : [];
  const judgeRounds = rounds.filter(
    (round) => isRecord(round) && Number(round['calls']) > 0,
  ).length;
  return { runs, judgeRounds };
}

interface RepoCheckedRow {
  repoChecks?: StepRepoChecks | null;
  seeded: boolean;
}

function runCell(run: RepoCheckRun): string {
  const how = run.skipped ? 'skipped' : 'ran';
  return `r${String(run.judgeRound)} ${run.seconds.toFixed(1)}s ${how} ${run.outcome}`;
}

/**
 * The `REPO CHECKS` block: one line per run that checked, its label from the caller — every run in
 * order, then the judge rounds the same run asked. Empty when no run recorded any.
 */
export function repoCheckLines<T extends RepoCheckedRow>(
  rows: readonly T[],
  labelOf: (row: T) => string,
): string[] {
  const checked = rows.flatMap((row) =>
    row.repoChecks === null || row.repoChecks === undefined || row.seeded
      ? []
      : [{ row, checks: row.repoChecks }],
  );
  if (checked.length === 0) return [];
  const width = Math.max(30, ...checked.map(({ row }) => labelOf(row).length + 2));
  const runs = checked.flatMap(({ checks }) => checks.runs);
  const skipped = runs.filter((run) => run.skipped).length;
  const seconds = runs.reduce((sum, run) => sum + run.seconds, 0);
  return [
    '',
    `REPO CHECKS (per round: before judge round · seconds · ran|skipped · outcome) — ` +
      `${String(runs.length)} runs, ${String(skipped)} skipped, ${seconds.toFixed(1)}s`,
    ...checked.map(
      ({ row, checks }) =>
        `  ${labelOf(row).padEnd(width)}${checks.runs.map((run) => runCell(run)).join(' · ')}` +
        `  (judge rounds ${String(checks.judgeRounds)})`,
    ),
  ];
}
