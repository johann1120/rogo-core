// The review bench (_plans/design-review-rework/verified-review-cycle.md 0.3): a candidate check
// run over the corpus of detailed-design findings (`apps/api/test/fixtures/review-bench/`), scored
// on what it catches, what it flags that it should not, whether it answers the same way twice,
// and what it costs.
//
//   pnpm review:bench -- --check gate-today
//   pnpm review:bench -- --check judge-today --runs 5
//   pnpm review:bench -- --check judge-today --design cr15-dd1 --runs 1
//   pnpm review:bench -- --check gate-today --out /some/dir
//   pnpm review:bench -- --replay [--runs N] [--cr CR-14]   (5.10: `review-bench/replay.ts`)
//
// For each corpus design the design's base SHA is checked out into a scratch worktree (one per SHA,
// shared by every design on it, all removed when the run ends, a failed one included) and the
// check is run on the design's delivered files and that worktree. Writes
// `.review-bench/<check>/<YYYY-MM-DD>.json` and `.md` (see `review-bench/report.ts`); `--out`
// names another folder than `.review-bench/`.
//
// `pnpm review:bench` runs this inside the local api container (`review-bench/run.sh`), which has
// the subscriptions the judge runs on and the api's environment every `src` module reads at import;
// a check of pure rules runs there the same way, and wires nothing. Where the commits are read
// from: `--repo`, else `ROGO_BENCH_REPO` (run.sh's mirror of this clone), else the clone the
// working directory is in. `--corpus` reads another corpus folder than the fixture's, and its report
// goes to `<check>-<corpus tag>/` (`review-bench-hld` → `claims-deterministic-hld/`).
//
// The last line is the verdict, as JSON. Exit 0: the run finished (whatever it scored); 1: no
// design could be run; 2: a usage error.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { errorMessage } from '@rogo/api-schemas/primitives';

import type { LoadedCorpus, LoadedDesign } from './review-bench/corpus.js';
import { doerClaimsOf, loadCorpus, readDelivered } from './review-bench/corpus.js';
import { disputesMain } from './review-bench/disputes.js';
import { findCheck, loadCheck, loadReplay, UnknownCheckError } from './review-bench/registry.js';
import { buildReport, corpusTagOf, reportPaths, writeReport } from './review-bench/report.js';
import { runBench } from './review-bench/runner.js';
import { scoreBench } from './review-bench/score.js';
import { gitTopLevel, openWorktreePool } from './review-bench/worktrees.js';

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export interface BenchArgs {
  // Empty with `replay`: the replay is a mode of its own, not a check.
  check: string;
  // The replay bench (verified-review-cycle 5.10, `review-bench/replay-run.ts`): the recorded
  // rounds re-reviewed with the checkpoint brief. `crs` limits it to those change requests.
  replay: boolean;
  // The verifier disputes the CR store holds (one-cr-store 7.4, `review-bench/disputes.ts`): every
  // ask a doer made against a standing verifier verdict, as bench entries.
  disputes: boolean;
  crs: string[] | null;
  runs: number;
  designs: string[] | null;
  out: string | null;
  corpus: string;
  repo: string | null;
}

export const DEFAULT_CORPUS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../test/fixtures/review-bench',
);

export function parseBenchArgs(argv: readonly string[], env: NodeJS.ProcessEnv = {}): BenchArgs {
  let values: ReturnType<typeof parse>['values'];
  try {
    ({ values } = parse(argv));
  } catch (error) {
    throw new UsageError(errorMessage(error));
  }
  const replay = values.replay === true;
  const disputes = values.disputes === true;
  if (!replay && !disputes && (values.check === undefined || values.check === '')) {
    throw new UsageError('review-bench: --check <name>, --replay or --disputes is required');
  }
  const runs = values.runs === undefined ? 1 : Number(values.runs);
  if (!Number.isInteger(runs) || runs < 1) {
    throw new UsageError(
      `review-bench: --runs must be a whole number of 1 or more, not ${values.runs ?? ''}`,
    );
  }
  const designs = (values.design ?? [])
    .flatMap((value) => value.split(','))
    .filter((id) => id !== '');
  const crs = (values.cr ?? []).flatMap((value) => value.split(',')).filter((id) => id !== '');
  return {
    check: values.check ?? '',
    replay,
    disputes,
    crs: crs.length === 0 ? null : crs,
    runs,
    designs: designs.length === 0 ? null : designs,
    out: values.out ?? env['ROGO_BENCH_OUT'] ?? null,
    corpus: values.corpus ?? DEFAULT_CORPUS,
    repo: values.repo ?? env['ROGO_BENCH_REPO'] ?? null,
  };
}

function parse(argv: readonly string[]) {
  return parseArgs({
    // pnpm 11 forwards a script's flags only after `--`, which reaches us verbatim through
    // `docker compose exec … tsx` (as in cr-test.ts, repeatability.ts).
    args: argv.filter((arg) => arg !== '--'),
    options: {
      check: { type: 'string' },
      replay: { type: 'boolean' },
      disputes: { type: 'boolean' },
      cr: { type: 'string', multiple: true },
      runs: { type: 'string' },
      design: { type: 'string', multiple: true },
      out: { type: 'string' },
      corpus: { type: 'string' },
      repo: { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  });
}

/** The corpus designs a run covers: all, or those `--design` names (each must be one). */
export function selectDesigns(corpus: LoadedCorpus, ids: readonly string[] | null): LoadedDesign[] {
  if (ids === null) return corpus.designs;
  const known = new Map(corpus.designs.map((design) => [design.id, design]));
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length > 0) {
    throw new UsageError(
      `review-bench: no corpus design ${unknown.join(', ')} — known: ${[...known.keys()].join(', ') || '(none)'}`,
    );
  }
  return ids.flatMap((id) => {
    const design = known.get(id);
    return design === undefined ? [] : [design];
  });
}

async function main(args: BenchArgs): Promise<number> {
  if (args.replay) return replayMain(args);
  if (args.disputes) return disputesMain(args);
  const entry = findCheck(args.check);
  const corpus = await loadCorpus(args.corpus);
  const designs = selectDesigns(corpus, args.designs);
  if (designs.length === 0) throw new UsageError(`review-bench: ${args.corpus} has no designs yet`);
  const repo = args.repo ?? (await gitTopLevel(process.cwd()));
  if (repo === null) {
    throw new UsageError(
      'review-bench: no git repository to check base SHAs out of — run through `pnpm review:bench`, or pass --repo / ROGO_BENCH_REPO',
    );
  }
  const out =
    args.out ?? path.join((await gitTopLevel(process.cwd())) ?? process.cwd(), '.review-bench');
  const check = await loadCheck(entry);
  const source = await openWorktreePool(repo);
  const abort = new AbortController();
  const onSignal = (): void => {
    abort.abort();
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    console.log(
      `review-bench: ${check.name} over ${String(designs.length)} design(s), ${String(args.runs)} run(s); commits from ${repo}`,
    );
    for (const problem of corpus.problems) console.log(`review-bench: corpus — ${problem}`);
    const run = await runBench({
      check,
      corpus,
      designs,
      runs: args.runs,
      source,
      readDelivered: (design) => readDelivered(corpus.dir, design),
      log: (line) => {
        console.log(line);
      },
      signal: abort.signal,
    });
    const doerClaims = new Map(
      await Promise.all(
        designs.map(
          async (design) =>
            [
              design.id,
              await readDelivered(corpus.dir, design).then(
                (files) => doerClaimsOf(files.result),
                () => [],
              ),
            ] as const,
        ),
      ),
    );
    const score = scoreBench({ run, designs, findings: corpus.findings, doerClaims });
    const date = run.startedAt.slice(0, 10);
    const report = buildReport({
      description: check.description,
      date,
      designFilter: args.designs,
      corpus,
      run,
      score,
    });
    const paths = reportPaths(
      out,
      check.name,
      date,
      args.designs,
      corpusTagOf(args.corpus, DEFAULT_CORPUS),
    );
    await writeReport(report, paths);
    for (const row of report.scoreboard) console.log(`${row.metric}: ${row.value}`);
    console.log(`review-bench: wrote ${paths.json} and ${paths.md}`);
    const ran = run.records.some((record) => record.designs.some((outcome) => outcome.ok));
    console.log(
      JSON.stringify({
        verdict: ran ? 'DONE' : 'FAIL',
        check: check.name,
        runs: args.runs,
        designs: designs.length,
        report: paths.json,
      }),
    );
    return ran ? 0 : 1;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await source.close();
  }
}

// The replay bench (5.10): its own pairs, its own report — loaded only when asked for.
async function replayMain(args: BenchArgs): Promise<number> {
  const mode = await loadReplay();
  const corpus = await loadCorpus(args.corpus);
  const repo = args.repo ?? (await gitTopLevel(process.cwd()));
  if (repo === null) {
    throw new UsageError(
      'review-bench: no git repository to read the recorded rounds out of — run through `pnpm review:bench`, or pass --repo / ROGO_BENCH_REPO',
    );
  }
  const out =
    args.out ?? path.join((await gitTopLevel(process.cwd())) ?? process.cwd(), '.review-bench');
  return mode.run({ corpus, crs: args.crs, runs: args.runs, repo, out });
}

const invokedDirectly = process.argv[1]?.endsWith('review-bench.ts') === true;

if (invokedDirectly) {
  try {
    process.exitCode = await main(parseBenchArgs(process.argv.slice(2), process.env));
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = error instanceof UsageError || error instanceof UnknownCheckError ? 2 : 1;
  }
  // The judge's wiring leaves handles a run of it has closed; nothing else is waited on.
  process.exit();
}
