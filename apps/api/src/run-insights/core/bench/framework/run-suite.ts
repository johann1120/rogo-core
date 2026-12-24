// One bench run, over the ports (post-deploy-bench 0.2, 1.2, 2.3): the reference frozen first, the
// stack's identity looked at, each scenario's seed made sure of and its runs driven and measured,
// the identity looked at again, the report built, judged, rendered and stored. No I/O of its own:
// every effect is a port, so a spec drives it with fakes and the CLI with the real adapters.

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { SuiteConfig } from './config.js';
import { configVersionOf } from './config.js';
import {
  type BenchFailure,
  type BenchProfile,
  type BenchReport,
  type BenchRunIdentity,
  type BenchStack,
  type BuildIdentity,
  type CrNumbers,
  DEFAULT_PROFILE,
  type ObservedIdentity,
  type SeedProvenance,
} from './domain.js';
import type {
  BenchEvidence,
  BenchReportStore,
  DriveProfile,
  ScenarioDriver,
  SeedKeeper,
  StackIdentity,
  TypedFailure,
} from './ports.js';
import type { BenchEvent } from './protocol.js';
import { chooseReference, comparisonKeyOf } from './reference.js';
import type { BenchRegistry } from './registry-factory.js';
import { renderReport, viewOf } from './render.js';
import { buildSuiteReport } from './summary.js';
import { verdictOf } from './verdict.js';

export interface RunSuiteDeps {
  smoke?: () => Promise<NonNullable<BenchReport['smoke']>>;
  registry: BenchRegistry;
  seeds: SeedKeeper;
  driver: ScenarioDriver;
  evidence: BenchEvidence;
  // Null: nothing to look at (a run with no api to ask); the report records no observation.
  identity: StackIdentity | null;
  store: BenchReportStore;
  log: (line: string) => void;
  emit: (event: BenchEvent) => void;
}

export interface RunSuiteOptions {
  config: SuiteConfig;
  runId: string;
  label: string;
  date: string;
  runs: number;
  // `--scenario`: one scenario of the config alone.
  only: string | null;
  stack: BenchStack;
  // The SHA the run is told it measures (a local run's HEAD); the stack's own is observed.
  sha: string | null;
  expected: BuildIdentity | null;
  workingTree: string | null;
  profile: BenchProfile;
  // `--reference <run-id|label|sha>`.
  reference?: string;
}

/** The profile as every child takes it; none for the default (each scenario's own pair). */
export function driveProfileOf(profile: BenchProfile): DriveProfile | null {
  if (profile.name === DEFAULT_PROFILE.name) return null;
  return {
    producer: profile.producer,
    reviewer: profile.reviewer,
    repin: profile.repin,
    agents: profile.agents,
  };
}

function sameSha(a: string, b: string): boolean {
  return a.startsWith(b) || b.startsWith(a);
}

/**
 * Why the stack is not serving the build the run was told it measures; null when it is, or when
 * either side does not say. A SHA matches on a common prefix (a short SHA names its commit).
 */
export function identityMismatch(
  expected: BuildIdentity | null,
  observed: ObservedIdentity | null,
): string | null {
  if (expected === null || observed === null) return null;
  if (expected.sha !== null) {
    for (const [who, sha] of [
      ['the api', observed.apiSha],
      ['this process', observed.ownSha],
    ] as const) {
      if (sha !== null && !sameSha(sha, expected.sha)) {
        return `${who} runs ${sha.slice(0, 12)}, not ${expected.sha.slice(0, 12)}`;
      }
    }
  }
  const buildId = observed.buildId;
  if (expected.buildId !== null && buildId !== null && buildId !== expected.buildId) {
    return `the stack runs build ${buildId}, not ${expected.buildId}`;
  }
  return null;
}

const RUN_SCOPE = '(run)';

async function observe(identity: StackIdentity | null, log: (line: string) => void) {
  if (identity === null) return null;
  try {
    return await identity.observe();
  } catch (error) {
    log(`identity: not observed — ${errorMessage(error)}`);
    return null;
  }
}

interface Collected {
  crs: CrNumbers[];
  failures: BenchFailure[];
  seeds: SeedProvenance[];
}

/** A typed failure as the report keeps it, under its scenario. */
function failureOf(scenario: string, failed: TypedFailure, prefix = ''): BenchFailure {
  return {
    scenario,
    reason: `${prefix}${failed.reason}`,
    ...(failed.cause !== undefined && { cause: failed.cause }),
    ...(failed.step !== undefined && { step: failed.step }),
  };
}

// One stopped CR read and measured, or the failure that it could not be read.
async function measured(
  deps: RunSuiteDeps,
  suite: string,
  scenario: SuiteConfig['scenarios'][number],
  stopped: { crId: string },
  seedBaseSha: string,
): Promise<CrNumbers | TypedFailure> {
  let evidence: Awaited<ReturnType<BenchEvidence['read']>>;
  try {
    evidence = await deps.evidence.read(stopped.crId);
  } catch (error) {
    return {
      kind: 'failed',
      reason: `CR ${stopped.crId} not read — ${errorMessage(error)}`,
      cause: 'infrastructure',
    };
  }
  // Seed instantiation can leave the CR's baseSha unset. The captured base is authoritative
  // provenance for that input; it is neither the seed's delivered tip nor the remote branch's
  // current tip (which cr-test logs separately before starting the run).
  if (evidence.baseSha === null) {
    deps.log(
      `CR-${String(evidence.timing.crNumber)} has no baseSha; report targetSha uses captured seed base ${seedBaseSha}`,
    );
  }
  return deps.registry.numbersOf(suite, {
    scenario,
    timing: evidence.timing,
    records: evidence.records,
    targetSha: evidence.baseSha ?? seedBaseSha,
  });
}

// A failed drive that made a CR (plan-review-on-the-shared-doer-reviewer-base 0.6): measured as far
// as it got, before the driver cleans it up, and kept as a partial run beside its failure — the
// failure still decides the verdict; the numbers say how far it got and what that cost. A drive
// that failed before any CR existed, or whose CR could not be read, stays a failure alone.
async function measuredFailure(
  deps: RunSuiteDeps,
  suite: string,
  scenario: SuiteConfig['scenarios'][number],
  failed: TypedFailure,
  seedBaseSha: string,
  into: Collected,
  run: number,
): Promise<void> {
  const { crId } = failed;
  if (crId === undefined) return;
  const numbers = await measured(deps, suite, scenario, { crId }, seedBaseSha);
  if ('kind' in numbers) {
    deps.log(`${scenario.scenario} run ${String(run)}: failed, not measured — ${numbers.reason}`);
  } else {
    into.crs.push({ ...numbers, completed: false, endedAt: failed.step ?? null });
    const at = failed.step === undefined ? '' : ` at ${failed.step}`;
    deps.log(
      `${scenario.scenario} run ${String(run)}: CR-${String(numbers.crNumber)} failed${at}; measured as a partial run`,
    );
  }
  if (deps.driver.cleanup === undefined) return;
  try {
    await deps.driver.cleanup(crId);
  } catch (error) {
    deps.log(
      `${scenario.scenario} run ${String(run)}: cleanup of ${crId} failed — ${errorMessage(error)}`,
    );
  }
}

async function runScenario(
  deps: RunSuiteDeps,
  options: RunSuiteOptions,
  scenario: SuiteConfig['scenarios'][number],
  into: Collected,
): Promise<void> {
  const { config } = options;
  const profile = driveProfileOf(options.profile);
  const seed = await deps.seeds.ensure({
    scenario: scenario.scenario,
    boundary: config.seedBoundary,
    wake: config.wake,
    profile,
    benchRunId: options.runId,
  });
  if (seed.kind === 'failed') {
    into.failures.push(failureOf(scenario.scenario, seed));
    return;
  }
  into.seeds.push(seed.provenance);
  deps.log(
    `${scenario.scenario}: seed branch ${seed.targetBranch}, captured base ${seed.baseSha}, delivered tip ${seed.tipSha}; remote target tip is logged separately by cr-test`,
  );
  for (let run = 1; run <= options.runs; run += 1) {
    const driven = await deps.driver.drive({
      scenario: scenario.scenario,
      from: config.seedBoundary,
      stopAfter: config.stopAfter,
      profile,
      benchRunId: options.runId,
    });
    if (driven.kind === 'failed') {
      into.failures.push(failureOf(scenario.scenario, driven, `run ${String(run)}: `));
      await measuredFailure(deps, config.suite, scenario, driven, seed.baseSha, into, run);
      continue;
    }
    const numbers = await measured(deps, config.suite, scenario, driven, seed.baseSha);
    if ('kind' in numbers) {
      into.failures.push(failureOf(scenario.scenario, numbers, `run ${String(run)}: `));
      continue;
    }
    into.crs.push(numbers);
    const matched = numbers.depthMatched ? '' : ' (not the expected one)';
    deps.log(
      `${scenario.scenario} run ${String(run)}: CR-${String(numbers.crNumber)} depth ${numbers.input.depth ?? '?'}${matched}`,
    );
  }
}

async function runScenarios(
  deps: RunSuiteDeps,
  options: RunSuiteOptions,
  scenarios: SuiteConfig['scenarios'],
  collected: Collected,
) {
  let smoke: BenchReport['smoke'];
  if (deps.smoke) {
    try {
      smoke = await deps.smoke();
      if (!smoke.landed || smoke.errors.length > 0) {
        collected.failures.push({
          scenario: smoke.scenario,
          reason: smoke.errors.join(' / ') || 'No landed commit',
          cause: 'regression',
        });
      }
    } catch (error) {
      collected.failures.push({
        scenario: 'cr-smoke',
        reason: errorMessage(error),
        cause: 'infrastructure',
      });
    }
    deps.log(collected.failures[0]?.reason ?? 'CR smoke passed and cleaned up');
  }
  if (collected.failures.length === 0) {
    for (const scenario of scenarios) await runScenario(deps, options, scenario, collected);
  }
  return smoke;
}

/** The run, start to stored report. Throws only before anything is spent (a refused reference). */
export async function runSuite(
  deps: RunSuiteDeps,
  options: RunSuiteOptions,
): Promise<{ report: BenchReport; markdown: string; paths: { json: string; markdown: string } }> {
  const { config, registry } = { config: options.config, registry: deps.registry };
  const suite = registry.suite(config.suite);
  const budgets = registry.resolveBudgets(config.suite, config.budgets);
  const scenarios = config.scenarios.filter(
    (s) => options.only === null || s.scenario === options.only,
  );
  if (scenarios.length === 0) {
    throw new Error(`no scenario ${String(options.only)} in the bench config`);
  }
  const comparisonKey = comparisonKeyOf({
    suite: suite.id,
    configVersion: configVersionOf(config),
    profile: options.profile,
    scenarios: scenarios.map((s) => s.scenario),
  });

  // Frozen before the run starts: a report written meanwhile is never this run's reference.
  const choice = chooseReference(await deps.store.list(), {
    key: comparisonKey,
    runId: options.runId,
    policy: config.reference,
    ...(options.reference !== undefined && { override: options.reference }),
  });
  if (choice.kind === 'refused') throw new Error(choice.why);
  const referenceReport = choice.kind === 'chosen' ? await deps.store.read(choice.run.runId) : null;
  const reference =
    choice.kind === 'chosen' && referenceReport !== null
      ? { runId: choice.run.runId, report: referenceReport }
      : null;
  deps.log(`reference: ${reference === null ? 'none' : reference.runId} — ${choice.why}`);
  deps.emit({
    event: 'run',
    runId: options.runId,
    suite: suite.id,
    stack: options.stack,
    label: options.label,
  });

  const collected: Collected = { crs: [], failures: [], seeds: [] };
  const start = await observe(deps.identity, deps.log);
  const atStart = identityMismatch(options.expected, start);
  let smoke: BenchReport['smoke'];
  if (atStart === null) {
    smoke = await runScenarios(deps, options, scenarios, collected);
  } else {
    collected.failures.push({
      scenario: RUN_SCOPE,
      reason: `at the start: ${atStart}`,
      cause: 'superseded',
    });
  }
  const end = atStart === null ? await observe(deps.identity, deps.log) : null;
  const atEnd = identityMismatch(options.expected, end);
  if (atEnd !== null) {
    collected.failures.push({
      scenario: RUN_SCOPE,
      reason: `at the end: ${atEnd}`,
      cause: 'superseded',
    });
  }

  const run: BenchRunIdentity = {
    runId: options.runId,
    suite: suite.id,
    stack: options.stack,
    sha: options.expected?.sha ?? start?.apiSha ?? options.sha,
    expected: options.expected,
    workingTree: options.workingTree,
    observed: { start, end },
  };
  const built = buildSuiteReport(suite.summaryMetrics, {
    label: options.label,
    date: options.date,
    runsPerScenario: options.runs,
    scenarios,
    crs: collected.crs,
    failures: collected.failures,
  });
  const measured: BenchReport = {
    ...built,
    ...(smoke && { smoke }),
    run,
    profile: options.profile,
    seeds: collected.seeds,
    comparisonKey,
  };
  const report: BenchReport = { ...measured, verdict: verdictOf(measured, reference, budgets) };
  const markdown = renderReport(viewOf(suite), report);
  const paths = await deps.store.write(report, markdown);
  deps.emit({ event: 'report', runId: options.runId, ...paths });
  const { verdict } = report;
  if (verdict !== undefined) {
    deps.emit({
      event: 'verdict',
      runId: options.runId,
      verdict: verdict.verdict,
      decidedBy: verdict.decidedBy,
      reason: verdict.reason,
    });
  }
  return { report, markdown, paths };
}
