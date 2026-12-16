import { availableParallelism } from 'node:os';

import { defineConfig } from 'vitest/config';
import type { TestSpecification } from 'vitest/node';
import { BaseSequencer } from 'vitest/node';

import { ISOLATED_SPECS } from './test/_helpers/isolated-specs.js';
import { REAL_PROCESS_SPECS } from './test/_helpers/real-process-specs.js';

const sharedEnv = {
  DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
  REDIS_URL: 'redis://localhost:6379',
  TEMPORAL_ADDRESS: 'localhost:7233',
  AUTH0_ISSUER: 'https://test.example.com/',
  AUTH0_AUDIENCE: 'https://api.test.local',
  WEB_ORIGIN: 'http://localhost:3000',
  HEALTH_TOKEN: 'test-health-token',
  GITHUB_WEBHOOK_SECRET: 'test-webhook-secret',
  WEBHOOK_RECONCILE_INTERVAL_MS: '300000',
  LOG_LEVEL: 'fatal',
};

// The test workers a vitest stage may start, from `scripts/check.sh` (12, or the cores less
// two). Unset, 12 or the cores less two: measured on 18 cores with the
// unit projects split (_plans/faster-check-gates.md 4.5), 4 workers took 55s, 8 31s, 12 27s and
// 16 28s, at 3.1 / 4.2 / 5.4 / 6.1 GiB — past 12 the forks only contend.
const testWorkers =
  Number(process.env['ROGO_TEST_WORKERS']) || Math.min(12, Math.max(2, availableParallelism() - 2));

// A seeded shuffle (a mulberry32 key per file, sorted by key): the same seed gives the same file
// order, so an order-dependent failure found under one seed reproduces.
function shuffled<T>(items: T[], seed: number): T[] {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 1_831_565_813) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return items
    .map((item) => ({ item, key: next() }))
    .toSorted((a, b) => a.key - b.key)
    .map(({ item }) => item);
}

class SeededSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    // eslint-disable-next-line unicorn/no-array-sort -- the sequencer API, not Array#sort
    let sorted = await super.sort(files);
    // A custom sequencer replaces vitest's own shuffling of files, so it is done here.
    // ROGO_TEST_SEED=<n> shuffles the files by that seed and leaves the tests inside each file in
    // order (vitest keeps `--sequence.shuffle.files` to itself and hands a custom sequencer only
    // the tests flag); `--sequence.shuffle --sequence.seed=<n>` shuffles both. ROGO_TEST_ORDER=
    // reverse runs the files back to front. The leak hunt, _plans/faster-check-gates.md 4.4.
    const { shuffle, seed } = this.ctx.config.sequence;
    const fileSeed = Number(process.env['ROGO_TEST_SEED']);
    if (Number.isInteger(fileSeed)) sorted = shuffled(sorted, fileSeed);
    else if (shuffle) sorted = shuffled(sorted, seed);
    if (process.env['ROGO_TEST_ORDER'] === 'reverse') sorted = sorted.toReversed();
    return sorted;
  }
}

// The gate's fake-only guard (_plans/fake-only-build-gate.md, Phase 4): `default` and `isolated`
// refuse every child process; `real` runs without it.
const NO_CHILD_PROCESS = './test/_helpers/no-child-process.ts';
// The run tool table every process registers at boot (model-step-tools 1.1).
const RUN_TOOLS = './test/_helpers/run-tools-setup.ts';

// The unit projects' common settings; `default` and `isolated` differ in their files and in
// `isolate` (test/_helpers/isolated-specs.ts says which file goes where).
const unitTest = {
  environment: 'node' as const,
  // Bound the worker pool: the default is one fork per core, and each
  // fork loads the whole app — on a loaded machine that fork-storm is
  // what tips `pnpm check` into an OOM (exit 137). `scripts/check.sh`
  // sets ROGO_TEST_WORKERS (12, or the cores less two); a CLI
  // `--maxWorkers` does not reach a project's own setting.
  maxWorkers: testWorkers,
  // These are full-app supertest integration tests (each boots Express
  // + every in-memory fake). Vitest's 5s default testTimeout is too
  // tight when the host is CPU-starved — `pnpm check` runs this suite
  // while Docker builds images / workflow agents run, and a starved
  // fork blows 5s mid-request, failing whichever test was in flight
  // (the "flaky, random victim" symptom). 20s never bites a healthy run
  // (a passing test finishes in ms) but absorbs scheduler starvation,
  // so the gate stops flaking under load. hookTimeout covers the
  // beforeEach buildTestApp() boot under the same pressure.
  testTimeout: 20_000,
  hookTimeout: 20_000,
  // One retry, for these projects only. It was added for supertest's
  // per-request ephemeral listener colliding with another local socket
  // (a wrong status or a hang from a server that is not ours); that
  // cause is fixed — every test server is bound to 127.0.0.1 before
  // supertest sees it (test/_helpers/loopback.ts). A retry costs
  // milliseconds; it does not hide a real failure, which fails twice.
  retry: 1,
  // Both unit projects run in one group, side by side; vitest requires a group order where
  // projects of one run could differ in `maxWorkers`.
  sequence: { groupOrder: 0 },
  env: sharedEnv,
};

export default defineConfig({
  test: {
    // A project-level `sequence.sequencer` is ignored: it is set for the whole run here.
    sequence: { sequencer: SeededSequencer },
    // `pnpm test:coverage` (check:all's `check.sh --coverage`, in place of the plain run). Thresholds
    // are a ratchet: set just under the measured baseline — raise as coverage
    // grows, never lower to get past the gate.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.spec.ts'],
      thresholds: { statements: 56, branches: 48, functions: 59, lines: 58 },
    },
    projects: [
      // "default" — unit + supertest-backed integration tests. Fast, no
      // docker stack needed. Runs on every `pnpm test`, beside `isolated`.
      // `isolate: false`: the files of one worker share their imports, so
      // the app is imported once per worker instead of once per file (the
      // import was 60% of this suite's worker time). A file that swaps or
      // re-imports modules runs in `isolated` instead.
      {
        test: {
          ...unitTest,
          name: 'default',
          isolate: false,
          setupFiles: [NO_CHILD_PROCESS, RUN_TOOLS],
          include: ['test/**/*.spec.ts', 'src/**/*.spec.ts'],
          exclude: [
            'test/e2e/**',
            'test/sim/**',
            'test/replay/**',
            'test/live/**',
            '**/node_modules/**',
            ...ISOLATED_SPECS,
            ...REAL_PROCESS_SPECS,
          ],
        },
      },
      // "isolated" — the unit specs that replace or re-import modules
      // (`vi.mock`, `vi.resetModules`, …), each in a fresh module registry.
      {
        test: {
          ...unitTest,
          name: 'isolated',
          isolate: true,
          setupFiles: [NO_CHILD_PROCESS, RUN_TOOLS],
          include: ISOLATED_SPECS,
          exclude: [...REAL_PROCESS_SPECS],
        },
      },
      // "real" — the unit specs that run real git or real child processes, out of `pnpm check`
      // (test/_helpers/real-process-specs.ts). Not in the gate; `pnpm --filter @rogo/api
      // test:real` runs them, and the post-deploy `tests` suite after every develop deploy
      // (scripts/post-deploy-tests.sh). Isolated, since some of them swap modules.
      {
        test: {
          ...unitTest,
          name: 'real',
          isolate: true,
          // No guard here; with ROGO_SPAWN_TRACE set it records what each file starts.
          setupFiles:
            process.env['ROGO_SPAWN_TRACE'] === undefined
              ? [RUN_TOOLS]
              : [NO_CHILD_PROCESS, RUN_TOOLS],
          include: [...REAL_PROCESS_SPECS],
        },
      },
      // "e2e" — live HTTP suite against the running docker stack (`rogo-e2e-1`). The include
      // stays broad: `test:e2e:smoke` names the kept files on the command line, and a change
      // request's spec manifest adds its own (`scripts/e2e-stack.sh`), which must still be
      // found. Serial so shared Postgres doesn't see racey writes.
      // `globalSetup` aborts the whole run with one clear error if the API
      // isn't reachable — otherwise per-file `beforeAll` timeouts would
      // mask non-execution as 23 "skipped" tests.
      {
        test: {
          name: 'e2e',
          environment: 'node',
          include: ['test/e2e/**/*.e2e.spec.ts'],
          exclude: ['**/node_modules/**'],
          globalSetup: ['./test/e2e/_globalSetup.ts'],
          testTimeout: 30_000,
          fileParallelism: false,
          env: sharedEnv,
        },
      },
      // "replay" — the replay-determinism gate: every committed workflow
      // history in test/fixtures/histories/ replayed against the current
      // workflow code (architecture-review Phase 3). Part of `pnpm check` via
      // `pnpm test:replay`, but its own project because it bundles the
      // workflows (webpack, tens of seconds) — kept out of the ms-fast default
      // project so unit tests stay quick and the gate's cost is visible.
      {
        test: {
          name: 'replay',
          environment: 'node',
          include: ['test/replay/**/*.spec.ts'],
          testTimeout: 180_000,
          hookTimeout: 180_000,
          fileParallelism: false,
          env: sharedEnv,
        },
      },
      // "sim" — J1/J5 deterministic-simulation + game-day suites. Drives the REAL
      // workflow interpreter under @temporalio/testing's time-skipping test
      // server (Node-only, NO docker stack), so it's quarantined from the fast
      // `pnpm check` for the same reason as the replay guard: it bundles the
      // workflows (webpack) + boots a test server — seconds, not ms. Serial;
      // generous timeout for the one-time bundle + per-seed runs.
      {
        test: {
          name: 'sim',
          environment: 'node',
          include: ['test/sim/**/*.sim.spec.ts'],
          testTimeout: 120_000,
          hookTimeout: 120_000,
          fileParallelism: false,
          env: sharedEnv,
        },
      },
      // "live" — the seeded real agents against their real providers
      // (llm-provider-design D16): one harness turn and one pipeline step
      // each, in the LOCAL stack. Opt-in via `pnpm test:live` from the repo
      // root, which runs it inside the api container: it needs that
      // container's database, Temporal, provider routes and harness runtimes,
      // so it takes the container's own env and NOT `sharedEnv`, whose
      // placeholder URLs would point it at nothing. Serial, because the steps
      // share one local model host. The timeout is a pipeline step's: a step
      // on a local model takes minutes, and its activity may run for 30.
      {
        test: {
          name: 'live',
          environment: 'node',
          include: ['test/live/**/*.live.spec.ts'],
          testTimeout: 45 * 60_000,
          hookTimeout: 5 * 60_000,
          fileParallelism: false,
        },
      },
      // "resolution-check" — every agent row of a database resolved to what
      // its harness is given, captured before a migration and compared after
      // (llm-provider-design D16). Run by hand in the api container with
      // `AGENT_RESOLUTION_OUT` or `AGENT_RESOLUTION_BASELINE`; reads only.
      {
        test: {
          name: 'resolution-check',
          environment: 'node',
          include: ['test/live/**/*.check.spec.ts'],
        },
      },
    ],
  },
});
