// `design:bench`'s flags (post-deploy-bench B.1, 0.4, 1.1-1.3, 2.3), parsed and checked before
// anything runs — pinned by `design-bench-adapters.spec.ts`. Every refusal exits 2.

import { parseArgs } from 'node:util';
import type { BenchVerdict } from '../../src/run-insights/core/bench/framework/domain.js';

export const DESIGN_BENCH_OPTIONS = {
  // The suite to run (plan-review-on-the-shared-doer-reviewer-base 0.6): `design` (the default) or
  // `planning`; each reads its own config beside the CLI (`SUITE_CONFIGS`).
  suite: { type: 'string' },
  label: { type: 'string' },
  runs: { type: 'string' },
  scenario: { type: 'string' },
  compare: { type: 'boolean' },
  // A legacy copy of the report, `<out>/<label>/<YYYY-MM-DD>.{json,md}` (`.design-bench/` on the
  // host): the wrapper's staging folder for a local run. The report itself is always stored.
  out: { type: 'string' },
  models: { type: 'string' },
  // `--compare` of two reports on different profiles: refused without it (0.4).
  'across-models': { type: 'boolean' },
  // 1.1-1.3: which stack this is, the run's id (its folder under `$DATA_DIR/bench/`), the build
  // the run is told it measures, and a local run's working tree.
  stack: { type: 'string' },
  'run-id': { type: 'string' },
  sha: { type: 'string' },
  'build-id': { type: 'string' },
  digest: { type: 'string', multiple: true },
  'working-tree': { type: 'string' },
  // 2.3: judge against this run (`<run-id|label|sha>`) instead of the newest earlier green one. A
  // suite whose config says `reference: explicit` (planning) takes a run id only, and picks none
  // without it (7.1).
  reference: { type: 'string' },
  // The store's root; `$DATA_DIR/bench` by default.
  store: { type: 'string' },
} as const;

export function parseDesignBenchArgs(argv: readonly string[]) {
  return parseArgs({
    args: argv.filter((arg) => arg !== '--'),
    options: DESIGN_BENCH_OPTIONS,
    allowPositionals: true,
  });
}

export type DesignBenchValues = ReturnType<typeof parseDesignBenchArgs>['values'];

// Each suite's config, beside the CLI: the one place a suite's file is named.
export const SUITE_CONFIGS: Readonly<Record<string, string>> = {
  design: 'design-bench.json',
  planning: 'plan-bench.json',
};

export const DEFAULT_SUITE = 'design';

/** The suite `--suite` names (the design suite without it), and its config's file name. */
export function suiteOf(values: Pick<DesignBenchValues, 'suite'>): {
  suite: string;
  configFile: string;
} | null {
  const suite = values.suite ?? DEFAULT_SUITE;
  const configFile = Object.entries(SUITE_CONFIGS).find(([id]) => id === suite)?.[1];
  return configFile === undefined ? null : { suite, configFile };
}

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DIGEST_PARTS = new Set(['api', 'web', 'worker']);

/** `--digest api=sha256:…` flags, or why one is malformed. */
export function digestsOf(
  flags: readonly string[] | undefined,
): { digests: { api?: string; web?: string; worker?: string } } | { error: string } {
  const digests: { api?: string; web?: string; worker?: string } = {};
  for (const flag of flags ?? []) {
    const at = flag.indexOf('=');
    const part = flag.slice(0, at);
    const digest = flag.slice(at + 1);
    if (at <= 0 || digest === '' || !DIGEST_PARTS.has(part)) {
      return { error: `--digest takes api|web|worker=<digest>, not ${flag}` };
    }
    Object.assign(digests, { [part]: digest });
  }
  return { digests };
}

/** Why these flags cannot run; null when they can. */
export function benchArgsRefusal(
  values: DesignBenchValues,
  positionals: readonly string[],
): string | null {
  if (suiteOf(values) === null) {
    return `--suite takes ${Object.keys(SUITE_CONFIGS).join(' or ')}, not ${String(values.suite)}`;
  }
  if (values.compare === true) {
    return positionals.length === 2 ? null : '--compare takes two labels: --compare <a> <b>';
  }
  if (values.label === undefined) return '--label <name> names the run (or --compare <a> <b>)';
  if (values.runs !== undefined) {
    const runs = Number.parseInt(values.runs, 10);
    if (!Number.isInteger(runs) || runs < 1 || String(runs) !== values.runs) {
      return '--runs takes a positive integer';
    }
  }
  if (values.stack !== undefined && values.stack !== 'local' && values.stack !== 'develop') {
    return `--stack takes local or develop, not ${values.stack}`;
  }
  const runId = values['run-id'];
  if (runId !== undefined && !RUN_ID.test(runId)) {
    return `--run-id takes [A-Za-z0-9._-], at most 64, not ${runId}`;
  }
  const digests = digestsOf(values.digest);
  return 'error' in digests ? digests.error : null;
}

/** A fresh run id: `bench-<UTC yyyymmddThhmmss>-<4 hex>`. */
export function newRunId(now: Date, random: () => number = Math.random): string {
  const stamp = now.toISOString().replaceAll(/[-:]/g, '').slice(0, 15);
  const tail = Math.floor(random() * 0x1_00_00)
    .toString(16)
    .padStart(4, '0');
  return `bench-${stamp}-${tail}`;
}

// The exit code of a run that printed a verdict; 2 is a refusal before the run.
export const EXIT_OF_VERDICT: Readonly<Record<BenchVerdict, number>> = {
  green: 0,
  red: 1,
  skipped: 3,
  error: 4,
};
