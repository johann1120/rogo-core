// What a bench run writes: `<out>/<check>/<YYYY-MM-DD>.json` — the raw record, its score and the
// scoreboard rows — and beside it `.md`, whose table is exactly the Scoreboard rows of
// `_plans/design-review-rework/verified-review-cycle.md` that the bench fills, with this check's
// column; the per-finding statuses, each labelled mode's score per claim kind, and the notes
// follow it. A run over part of the corpus
// (`--design`) is written as `<date>--<designId>.json`, so it never stands in for a full run; a run
// over another corpus than the fixture's (`--corpus`) into `<check>-<corpus tag>/`.

/* eslint-disable security/detect-non-literal-fs-filename -- the operator's own output folder */

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { LoadedCorpus } from './corpus.js';
import { FINDING_CLASSES } from './corpus.js';
import type { BenchMode, BenchRun } from './runner.js';
import type { BenchScore, FindingStatus, ModeSummary } from './score.js';

// The plan's Scoreboard rows the bench fills, word for word.
export const SCOREBOARD_ROWS = {
  caught: 'Bench: corpus findings caught at submit, of 23 (M / V / K / X / D)',
  falseFlags: 'Bench: false flags on labelled-correct claims',
  flip: 'Bench: verdict flip rate, same input × 5 (verifier)',
  cost: 'Bench: tokens and wall clock per design (checks + review)',
} as const;

export interface ScoreboardRow {
  metric: string;
  value: string;
}

export interface BenchReport {
  version: 1;
  check: string;
  description: string;
  date: string;
  args: { runs: number; designs: string[] | null };
  corpus: { dir: string; designs: number; findings: number; problems: string[] };
  run: BenchRun;
  score: BenchScore;
  scoreboard: ScoreboardRow[];
}

export function buildReport(input: {
  description: string;
  date: string;
  designFilter: string[] | null;
  corpus: LoadedCorpus;
  run: BenchRun;
  score: BenchScore;
}): BenchReport {
  const { corpus, run, score } = input;
  const findings = corpus.findings.filter((finding) =>
    input.designFilter === null ? true : input.designFilter.includes(finding.designId),
  );
  return {
    version: 1,
    check: run.check,
    description: input.description,
    date: input.date,
    args: { runs: run.runs, designs: input.designFilter },
    corpus: {
      dir: corpus.dir,
      designs: input.designFilter?.length ?? corpus.designs.length,
      findings: findings.length,
      problems: corpus.problems,
    },
    run,
    score,
    scoreboard: scoreboardRows(run, score),
  };
}

/** The Scoreboard rows the bench fills, valued for this run. */
export function scoreboardRows(run: BenchRun, score: BenchScore): ScoreboardRow[] {
  const modes = score.modes;
  const skipped = run.skippedModes.map((entry) => `${entry.mode}: ${entry.reason}`);
  const perMode = (value: (mode: ModeSummary) => string): string => {
    const parts = modes.map((mode) =>
      modes.length > 1 || mode.mode !== 'delivered' ? `${mode.mode}: ${value(mode)}` : value(mode),
    );
    return [...parts, ...skipped].join('; ');
  };
  return [
    { metric: SCOREBOARD_ROWS.caught, value: perMode(caughtValue) },
    { metric: SCOREBOARD_ROWS.falseFlags, value: perMode(falseFlagValue) },
    { metric: SCOREBOARD_ROWS.flip, value: perMode((mode) => flipValue(mode, run.runs)) },
    { metric: SCOREBOARD_ROWS.cost, value: perMode(costValue) },
  ];
}

function rangeText({ min, max }: { min: number; max: number }): string {
  return min === max ? String(min) : `${String(min)}–${String(max)}`;
}

function caughtValue(mode: ModeSummary): string {
  const classes = FINDING_CLASSES.map(
    (findingClass) =>
      // eslint-disable-next-line security/detect-object-injection -- a key of the closed FINDING_CLASSES list
      `${findingClass} ${rangeText(mode.byClass[findingClass])}/${String(mode.byClass[findingClass].of)}`,
  ).join(' · ');
  const apart = (['not_reached', 'no_target', 'not_stated', 'not_run'] as const)
    // eslint-disable-next-line security/detect-object-injection -- a key of the closed status list above
    .filter((status) => mode.statuses[status].max > 0)
    // eslint-disable-next-line security/detect-object-injection -- a key of the closed status list above
    .map((status) => `${statusWord(status, mode.mode)} ${rangeText(mode.statuses[status])}`);
  const tail = apart.length === 0 ? '' : ` — ${apart.join(', ')}`;
  return `${rangeText(mode.caught)} of ${String(mode.caught.total)} (${classes})${tail}`;
}

const STATUS_WORDS = new Map<FindingStatus, string>([
  ['caught', 'caught'],
  ['missed', 'missed'],
  ['not_reached', 'not reached'],
  ['no_target', 'no claim stated'],
  ['not_stated', 'not stated by the doer'],
  ['not_run', 'not run'],
]);

// A finding with nothing to target is, to a check of obligations, one that names no obligation.
function statusWord(status: FindingStatus, mode: BenchMode): string {
  return status === 'no_target' && mode === 'delivered'
    ? 'names no obligation'
    : (STATUS_WORDS.get(status) ?? status);
}

function falseFlagValue(mode: ModeSummary): string {
  const flags = rangeText(mode.falseFlags);
  if (mode.falseFlags.basis === 'obligations_no_finding_names') {
    return `n/a (judges obligations, not claims); ${flags} flag(s) on obligations no finding names`;
  }
  if (mode.falseFlags.basis === 'labelled_correct_claims') {
    return `${flags} of ${String(mode.labelledCorrect ?? 0)} labelled-correct`;
  }
  return `${flags} on doer claims matching a labelled-correct claim`;
}

function flipValue(mode: ModeSummary, runs: number): string {
  if (runs < 2) return `n/a: ${String(runs)} run (needs --runs 2 or more)`;
  if (mode.flip.rate === null) return `n/a: nothing judged in two runs`;
  const percent = (mode.flip.rate * 100).toFixed(1);
  return `${String(mode.flip.flipped)} of ${String(mode.flip.items)} items (${percent}%) over ${String(runs)} runs`;
}

function costValue(mode: ModeSummary): string {
  const wall =
    mode.perDesign.wallMs === null
      ? 'no design ran'
      : `${(mode.perDesign.wallMs / 1000).toFixed(1)} s`;
  if (mode.perDesign.tokens === null) return `no model call; ${wall}`;
  const cost = mode.perDesign.costUsd === null ? '' : `, $${mode.perDesign.costUsd.toFixed(3)}`;
  return `${Math.round(mode.perDesign.tokens).toLocaleString('en-US')} tokens${cost}; ${wall}`;
}

/** The markdown summary: the Scoreboard rows, then each finding's status per run, then notes. */
export function renderMarkdown(report: BenchReport): string {
  const { run, score } = report;
  const lines: string[] = [
    `# review:bench — ${report.check}, ${report.date}`,
    '',
    `${report.description}.`,
    '',
    `Corpus: ${String(report.corpus.designs)} design(s), ${String(report.corpus.findings)} finding(s). Runs: ${String(run.runs)}. Modes: ${run.modes.join(', ')}.`,
    '',
    `| Metric | ${report.check} |`,
    '|---|---|',
    ...report.scoreboard.map((row) => `| ${row.metric} | ${escapePipes(row.value)} |`),
    '',
  ];
  for (const mode of run.modes) lines.push(...findingsTable(score, mode));
  for (const mode of score.modes) lines.push(...kindsTable(mode, run.runs));
  const notes = notesOf(report);
  if (notes.length > 0) lines.push('## Notes', '', ...notes.map((note) => `- ${note}`), '');
  return lines.join('\n');
}

// A table cell's text with its pipes escaped.
function escapePipes(text: string): string {
  return text.replaceAll('|', String.raw`\|`);
}

// One mode's findings, a column per run; nothing when the mode has no run.
function findingsTable(score: BenchScore, mode: BenchMode): string[] {
  const runs = score.perRun.filter((entry) => entry.mode === mode);
  const first = runs[0];
  if (first === undefined) return [];
  const runHeads = runs.map((entry) => `Run ${String(entry.run)}`).join(' | ');
  const rows = first.findings.map((finding, index) => {
    const cells = runs
      .map((entry) => statusWord(entry.findings.at(index)?.status ?? 'not_run', mode))
      .join(' | ');
    return `| ${finding.findingId} | ${finding.class} | ${finding.designId} | ${cells} |`;
  });
  return [
    `## Findings (${mode})`,
    '',
    `| Finding | Class | Design | ${runHeads} |`,
    `|---|---|---|${runs.map(() => '---').join('|')}|`,
    ...rows,
    '',
  ];
}

// One labelled mode's score per claim kind; nothing for a mode without one.
function kindsTable(mode: ModeSummary, runs: number): string[] {
  if (mode.kinds === null || mode.kinds.length === 0) return [];
  const rows = mode.kinds.map((kind) => {
    const rate = kind.flip.rate === null ? 'n/a' : `${(kind.flip.rate * 100).toFixed(1)}%`;
    const flip =
      runs < 2
        ? 'n/a (1 run)'
        : `${String(kind.flip.flipped)} of ${String(kind.flip.items)} (${rate})`;
    return `| ${kind.kind} | ${String(kind.claims)} (${String(kind.labelledTrue)} / ${String(kind.labelledFalse)}) | ${rangeText(kind.trueFlagged)} | ${rangeText(kind.falseFlagged)} of ${String(kind.labelledFalse)} | ${rangeText(kind.notChecked)} | ${flip} |`;
  });
  return [
    `## Per claim kind (${mode.mode})`,
    '',
    `Per run (min–max over ${String(runs)}): labelled-true claims flagged (refuted), labelled-false claims flagged (caught), claims given no verdict. Flip: claims whose verdict was not the same in every run.`,
    '',
    '| Kind | Claims (true / false) | True refuted | False caught | No verdict | Flip |',
    '|---|---|---|---|---|---|',
    ...rows,
    '',
  ];
}

function notesOf(report: BenchReport): string[] {
  const { run, score } = report;
  const doerStated = run.doerClaims.reduce((sum, design) => sum + design.count, 0);
  const noneStated = doerStated === 0 ? ' — none is stated today (Phase 1 adds them)' : '';
  return [
    ...report.corpus.problems.map((problem) => `Corpus: ${problem}`),
    ...run.skippedModes.map((skipped) => `Mode ${skipped.mode} not run: ${skipped.reason}.`),
    `Doer-written claims: ${String(doerStated)} in ${String(run.doerClaims.length)} deliveries${noneStated}.`,
    ...score.perRun.flatMap((entry) =>
      entry.designsFailed.map(
        (failed) =>
          `Run ${String(entry.run)} ${entry.mode}: ${failed.designId} not run — ${failed.error}`,
      ),
    ),
    ...outcomeNotes(run),
  ];
}

// What the checks noted of each design, and the refusals that name no item — each once.
function outcomeNotes(run: BenchRun): string[] {
  const notes = new Set<string>();
  for (const record of run.records) {
    for (const outcome of record.designs) {
      if (!outcome.ok) continue;
      for (const note of outcome.result.notes) notes.add(`${outcome.designId}: ${note}`);
      for (const refusal of outcome.result.refusals) {
        notes.add(`${outcome.designId}: refused, naming no item — ${refusal.code}`);
      }
    }
  }
  return [...notes];
}

/**
 * Where a run's files go: `<out>/<check>[-<corpus>]/<date>[--<designs>].{json,md}` — `corpus` the
 * corpus tag (`corpusTagOf`), so a run over another corpus never overwrites the fixture's report.
 */
export function reportPaths(
  out: string,
  check: string,
  date: string,
  designFilter: readonly string[] | null,
  corpus: string | null = null,
): { json: string; md: string } {
  const suffix = designFilter === null ? '' : `--${designFilter.join('+')}`;
  const folder = corpus === null ? check : `${check}-${corpus}`;
  const base = path.join(out, folder, `${date}${suffix}`);
  return { json: `${base}.json`, md: `${base}.md` };
}

/**
 * A corpus folder's tag in its report's path: null for the fixture's own corpus (`review-bench/`,
 * `defaultDir`), else the folder's name less its `review-bench-` prefix (`review-bench-hld` →
 * `hld`).
 */
export function corpusTagOf(dir: string, defaultDir: string): string | null {
  if (path.resolve(dir) === path.resolve(defaultDir)) return null;
  const name = path.basename(path.resolve(dir));
  const tag = name.startsWith('review-bench-') ? name.slice('review-bench-'.length) : name;
  return tag === '' || tag === 'review-bench' ? null : tag;
}

export async function writeReport(
  report: BenchReport,
  paths: { json: string; md: string },
): Promise<void> {
  await mkdir(path.dirname(paths.json), { recursive: true });
  await writeFile(paths.json, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  await writeFile(paths.md, renderMarkdown(report), 'utf8');
}
