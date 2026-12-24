// design:bench — what the design steps cost and deliver, measured on real runs
// (_plans/design-review-rework/design-levels-adoption.md 0.3), judged against the newest earlier
// green run (_plans/post-deploy-bench.md).
//
//   pnpm design:bench -- --label baseline [--runs 2] [--scenario <repo>/<name>] [--models <profile>]
//                        [--reference <run-id|label|sha>] [--env local|develop] [--suite <id>]
//   pnpm design:bench -- --compare baseline final [--across-models] [--suite <id>]
//
// `--suite` (plan-review-on-the-shared-doer-reviewer-base 0.6) picks the suite and its config
// beside this file (`design-bench/args.ts`, `SUITE_CONFIGS`): `design` (the default, today's
// bench, `design-bench.json`) or `planning` (`plan-bench.json`: the planner and its plan reviewers
// through Plan review). The planning suite's reference is explicit: `--reference <run-id>`, the
// run the budgets are applied against, whatever its verdict — it picks none by itself (7.1).
// `--compare <a> <b>` renders the two side by side and applies the suite's budgets to `b` with `a`
// as its reference, so a comparison says what a run would have been judged.
//
// A thin CLI over the bench framework (`src/run-insights/core/bench/`): it reads its flags, puts the
// adapters together — the `cr-test` driver and seed keeper (`design-bench/drivers.ts`), the stack's
// api and database (`design-bench/stack.ts`), the report store under `$DATA_DIR/bench/<run-id>/`
// (`FileBenchReportStore`) — and hands them to `runSuite`, which measures with the design suite's
// registered measurers and judges with its config's budgets (`design-bench.json`).
//
// Each scenario of `design-bench.json` runs from its seed at `design_triage` (intake and triage
// only, so every run of one label has the same depth and requirements) and is stopped after the
// detailed design's gate (`--stop-after detailed_design`): nothing is implemented, no PR opens, and
// the change request is cancelled once its numbers are read. Every run is a `cr-test.ts` child:
//
//   no usable seed     `cr-test --scenario X --until design_triage` on the run's profile: a fresh
//                      run to the boundary, its seed captured (the seed judge accepts it) and the CR
//                      cancelled. A hard stale seed is removed and rebuilt this way — never forced.
//   each run           `cr-test --scenario X --from design_triage --stop-after detailed_design`
//
// Machine-readable output, one line each at a line's first column (`framework/protocol.ts`), for a
// parent process (the api's runner, Phase 3) to read as it comes:
//
//   ROGO-BENCH {"event":"run","runId":…,"suite":"design","stack":…,"label":…}
//   ROGO-BENCH {"event":"cr"|"intake",…}       relayed from each cr-test child as it makes one
//   ROGO-BENCH {"event":"report","runId":…,"json":<path>,"markdown":<path>}
//   ROGO-BENCH {"event":"verdict","runId":…,"verdict":"green|red|skipped|error","decidedBy":…,"reason":…}
//
// Exit: 0 green, 1 red, 3 skipped, 4 error (a verdict was printed); 2 refused before the run (bad
// flags, a bad config, a refused `--reference`, no store). `--compare` exits 0, or 2 when refused.
//
// Runs INSIDE the stack's api container (`scripts/design-bench.sh` puts it there, through
// `scripts/cr-exec.sh`); `--compare` needs no stack. A real model runs at every design step: the
// operator's run, and it costs money.

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { profileNamed, type SuiteConfig } from '../src/run-insights/core/bench/framework/config.js';
import type { BenchReport, BenchStack } from '../src/run-insights/core/bench/framework/domain.js';
import { benchLine } from '../src/run-insights/core/bench/framework/protocol.js';
import { resolveRun } from '../src/run-insights/core/bench/framework/reference.js';
import { renderComparison, verdictText } from '../src/run-insights/core/bench/framework/render.js';
import { runSuite } from '../src/run-insights/core/bench/framework/run-suite.js';
import { verdictOf } from '../src/run-insights/core/bench/framework/verdict.js';
import { BENCH_REGISTRY, suiteViewOf } from '../src/run-insights/core/bench/registry.js';
import { FileBenchReportStore } from '../src/run-insights/infrastructure/data/disk/bench/FileBenchReportStore.js';
import {
  benchArgsRefusal,
  DEFAULT_SUITE,
  digestsOf,
  EXIT_OF_VERDICT,
  newRunId,
  parseDesignBenchArgs,
  suiteOf,
} from './design-bench/args.js';
import { runCrSmoke } from './design-bench/cr-smoke.js';
import { crTestChild, stopChildren } from './design-bench/cr-test-child.js';
import { CrTestDriver, CrTestSeedKeeper } from './design-bench/drivers.js';
import { smokeFixture } from './design-bench/smoke-fixture.js';
import {
  apiBaseOf,
  apiClient,
  apiCrWatch,
  apiSeedLibrary,
  apiStackIdentity,
  jsonScenarioSource,
  ownShaOf,
  prismaBenchEvidence,
} from './design-bench/stack.js';

const { values, positionals } = parseDesignBenchArgs(process.argv.slice(2));
const scriptsDir = import.meta.dirname;

function log(line: string): void {
  console.log(`${new Date().toTimeString().slice(0, 8)} design-bench: ${line}`);
}

// ── the suite ────────────────────────────────────────────────────────────────

/** The suite's config beside this file; refused when it names another suite than `--suite`. */
async function configOf(suite: { suite: string; configFile: string }): Promise<SuiteConfig> {
  const config = await jsonScenarioSource(path.join(scriptsDir, suite.configFile)).load();
  if (config.suite !== suite.suite) {
    throw new Error(`${suite.configFile} is suite ${config.suite}, not ${suite.suite}`);
  }
  return config;
}

/** Where a suite's legacy copies go under `--out`: the design suite's at the top, as ever. */
function legacyDir(out: string, suite: string): string {
  return suite === DEFAULT_SUITE ? out : path.join(out, suite);
}

// ── --compare ────────────────────────────────────────────────────────────────

/** A label's newest report under `dir` (`<label>/<YYYY-MM-DD>.json`), else the store's by name. */
async function reportNamed(dir: string, store: FileBenchReportStore | null, name: string) {
  const folder = path.join(dir, name);
  try {
    // The folder is the operator's own label under the bench's output directory.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    const listed = await readdir(folder);
    // `<YYYY-MM-DD>.json`: the names sort by date.
    const newest = listed
      .filter((file) => file.endsWith('.json'))
      .toSorted((a, b) => a.localeCompare(b))
      .at(-1);
    if (newest !== undefined) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      return JSON.parse(await readFile(path.join(folder, newest), 'utf8')) as BenchReport;
    }
  } catch {}
  const run = store === null ? null : resolveRun(await store.list(), name);
  const report = run === null || store === null ? null : await store.read(run.runId);
  if (report === null) throw new Error(`no report under ${folder}, and no stored run ${name}`);
  return report;
}

// ── a run ────────────────────────────────────────────────────────────────────

function storeOf(): FileBenchReportStore | null {
  const dataDir = process.env['DATA_DIR'];
  const root =
    values.store ??
    (dataDir === undefined || dataDir === '' ? undefined : path.join(dataDir, 'bench'));
  return root === undefined ? null : new FileBenchReportStore(root);
}

/** The legacy copy (`--out`): `<out>/<label>/<date>.{json,md}`, as `.design-bench/` holds them. */
async function writeLegacyCopy(
  out: string,
  report: BenchReport,
  markdown: string,
): Promise<string> {
  const folder = path.join(out, report.label);
  // The output folder is the bench's own (`--out`, ROGO_BENCH_OUT).
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  await mkdir(folder, { recursive: true });
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  await writeFile(path.join(folder, `${report.date}.json`), `${JSON.stringify(report, null, 2)}\n`);
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  await writeFile(path.join(folder, `${report.date}.md`), markdown);
  return path.join(folder, `${report.date}.{json,md}`);
}

/**
 * `--compare a b`: the two side by side, then the suite's budgets applied to `b` with `a` as its
 * reference (7.1) — the verdict `b` would have had against `a`. Refused across suites.
 */
async function compare(
  suite: { suite: string; configFile: string },
  outDir: string,
  store: FileBenchReportStore | null,
  [a = '', b = '']: readonly string[],
): Promise<string> {
  const dir = legacyDir(outDir, suite.suite);
  const left = await reportNamed(dir, store, a);
  const right = await reportNamed(dir, store, b);
  for (const report of [left, right]) {
    const ran = report.run?.suite ?? DEFAULT_SUITE;
    if (ran !== suite.suite) {
      throw new Error(
        `${report.label} is a ${ran} report, not ${suite.suite}: pass --suite ${ran}`,
      );
    }
  }
  const side = renderComparison(suiteViewOf(suite.suite), left, right, {
    acrossModels: values['across-models'] === true,
  });
  const config = await configOf(suite);
  const budgets = BENCH_REGISTRY.resolveBudgets(config.suite, config.budgets);
  const judged = verdictOf(right, { runId: left.run?.runId ?? left.label, report: left }, budgets);
  const keyed =
    left.comparisonKey !== undefined && left.comparisonKey === right.comparisonKey
      ? ''
      : `\n\n_The two have different comparison keys (${left.comparisonKey ?? 'none'} vs ${right.comparisonKey ?? 'none'}): another config, profile or scenario set._`;
  return `${side}\n## Budgets — ${right.label} against ${left.label}\n\n${verdictText(judged).join('\n')}${keyed}\n`;
}

const cancellation = new AbortController();
let cleaningOnExit = false;

async function runBench(label: string, store: FileBenchReportStore): Promise<number> {
  const suite = suiteOf(values);
  if (suite === null) throw new Error(`no bench suite ${String(values.suite)}`);
  const config = await configOf(suite);
  const profile = profileNamed(config, values.models);
  const parsed = digestsOf(values.digest);
  if ('error' in parsed) throw new Error(parsed.error);
  const { digests } = parsed;
  const now = new Date();
  const runId = values['run-id'] ?? newRunId(now);
  const stack: BenchStack = values.stack === 'develop' ? 'develop' : 'local';
  const named =
    values['build-id'] !== undefined || values.sha !== undefined || Object.keys(digests).length > 0;
  const api = apiClient(apiBaseOf(process.env));
  const run = crTestChild(log);

  const prisma = new PrismaClient({
    // The parent and its cr-test child share Postgres with local/develop and Temporal.
    // Timing reads are low volume; do not let their parallel queries fill the server's slots.
    adapter: new PrismaPg({
      connectionString: process.env['DATABASE_URL'] ?? '',
      max: 2,
      application_name: 'rogo-design-bench',
    }),
  });
  try {
    const { report, markdown, paths } = await runSuite(
      {
        registry: BENCH_REGISTRY,
        ...(process.env['ROGO_BENCH_CR_SMOKE'] === '1' && {
          smoke: async () => {
            const data = process.env['DATA_DIR'];
            const source = process.env['SOURCE_ROOT'];
            if (
              stack !== 'develop' ||
              process.env['NODE_ENV'] !== 'development' ||
              process.env['ROGO_STACK'] !== 'rogo-core-develop' ||
              process.env['TEMPORAL_NAMESPACE'] !== 'develop' ||
              !data ||
              !source ||
              !values.sha ||
              ownShaOf(process.env) !== values.sha ||
              !values['build-id'] ||
              process.env['ROGO_BENCH_RUN_ID'] !== runId
            ) {
              throw new Error('CR smoke requires the matching deployed Core develop build');
            }
            cleaningOnExit = true;
            try {
              const signal = AbortSignal.any([
                cancellation.signal,
                AbortSignal.timeout(90 * 60_000),
              ]);
              return await runCrSmoke(
                api,
                await smokeFixture(data, source),
                runId,
                (event) => {
                  console.log(benchLine(event));
                },
                signal,
              );
            } finally {
              cleaningOnExit = false;
              if (cancellation.signal.aborted) process.exit(143);
            }
          },
        }),
        seeds: new CrTestSeedKeeper(run, apiSeedLibrary(api), log),
        driver: new CrTestDriver(run, apiCrWatch(api), { log }),
        evidence: prismaBenchEvidence(prisma),
        identity: apiStackIdentity(api, ownShaOf(process.env)),
        store,
        log,
        emit: (event) => {
          console.log(benchLine(event));
        },
      },
      {
        config,
        runId,
        label,
        date: now.toISOString().slice(0, 10),
        runs: Number.parseInt(values.runs ?? '2', 10),
        only: values.scenario ?? null,
        stack,
        sha: values.sha ?? null,
        expected: named
          ? { buildId: values['build-id'] ?? null, sha: values.sha ?? null, digests }
          : null,
        workingTree: values['working-tree'] ?? null,
        profile,
        ...(values.reference !== undefined && { reference: values.reference }),
      },
    );
    console.log(markdown);
    log(`wrote ${paths.json}`);
    const out = values.out ?? process.env['ROGO_BENCH_OUT'];
    if (out !== undefined && out !== '')
      log(`wrote ${await writeLegacyCopy(legacyDir(out, suite.suite), report, markdown)}`);
    return EXIT_OF_VERDICT[report.verdict?.verdict ?? 'error'];
  } finally {
    await prisma.$disconnect();
  }
}

// Run only as the CLI, never on an import.
if (import.meta.url === `file://${process.argv[1] ?? ''}`) {
  // A cancelled bench (the api's runner, a person's ^C) stops its own cr-test children.
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      log(`${signal}: stopping ${String(stopChildren(signal))} cr-test child(ren)`);
      cancellation.abort();
      if (cleaningOnExit) return;
      process.exit(signal === 'SIGINT' ? 130 : 143);
    });
  }
  try {
    const refusal = benchArgsRefusal(values, positionals);
    if (refusal !== null) throw new Error(refusal);
    const store = storeOf();
    if (values.compare === true) {
      const suite = suiteOf(values);
      if (suite === null) throw new Error(`no bench suite ${String(values.suite)}`);
      const outDir = values.out ?? process.env['ROGO_BENCH_OUT'] ?? '.design-bench';
      console.log(await compare(suite, outDir, store, positionals));
    } else {
      if (store === null) throw new Error('no store: set DATA_DIR (or --store <dir>)');
      process.exitCode = await runBench(values.label ?? '', store);
    }
  } catch (error) {
    console.error(`design-bench: ${errorMessage(error)}`);
    process.exit(2);
  }
}
