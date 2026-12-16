// The bench framework's ports (post-deploy-bench, Design): each does one job, and a caller depends
// on the one it uses. The framework (`run-suite.ts`, `verdict.ts`, `summary.ts`, `render.ts`)
// depends on these and on nothing that implements them; the CLI (`scripts/design-bench.ts`), the
// api's routes and the MCP tools are adapters.
//
// | Port              | One job                                                              |
// |-------------------|----------------------------------------------------------------------|
// | BenchSuite        | names its measurers, its summary metrics and the rules it accepts    |
// | ScenarioSource    | the fixed scenarios, profiles and budgets (`design-bench.json`)      |
// | ScenarioDriver    | one scenario to its end point: a CR id, or a typed failure           |
// | SeedKeeper        | a usable seed: reused, or rebuilt when missing / hard-stale          |
// | Measurer          | one family of numbers from one CR                                    |
// | BudgetRule        | one rule → pass | fail | not_applicable, with its reason             |
// | BenchReportStore  | write, read and list reports (files today; `bench_runs` rows later)  |
// | BenchRunner       | one suite on one stack, one at a time, cancellable (the run API)     |
//
// And two the run reads through: BenchEvidence (a CR's timing report and records) and
// StackIdentity (what the stack serves, `GET /api/deployment`).

import type { TimingReport } from '../../../../change-requests/core/timing/timing-report.js';
import type { SuiteConfig } from './config.js';
import type {
  BenchFailureCause,
  BenchRecord,
  BenchReport,
  BenchScenario,
  BenchVerdict,
  CrNumbers,
  ObservedIdentity,
  RuleOutcome,
  SeedProvenance,
} from './domain.js';

// ── measuring ────────────────────────────────────────────────────────────────

/** What a measurer reads: one CR's timing report and its records. */
export interface MeasureInput {
  scenario: BenchScenario;
  timing: TimingReport;
  records: readonly BenchRecord[];
  targetSha: string | null;
}

/**
 * One family of numbers from one CR. `fields` are the keys `measure` answers, in order: a suite's
 * CR numbers are its measurers' answers laid side by side, and no two of a suite's measurers may
 * answer the same key (refused when the registry is built).
 */
export interface Measurer<TFields extends object = object> {
  id: string;
  fields: readonly (keyof TFields & string)[];
  measure(input: MeasureInput): TFields;
}

/** Any measurer, whatever its fields: what a registry holds. */
export interface AnyMeasurer {
  id: string;
  fields: readonly string[];
  measure(input: MeasureInput): object;
}

/** A number a summary takes the median and spread of, read off one CR's numbers. */
export interface SummaryMetric<TNumbers = CrNumbers> {
  name: string;
  read: (cr: TNumbers) => number | null;
}

// ── judging ──────────────────────────────────────────────────────────────────

export interface RuleContext {
  report: BenchReport;
  reference: BenchReport | null;
  params: Readonly<Record<string, unknown>>;
}

/** One budget rule. `check` refuses a config entry it cannot run (at load, never mid-run). */
export interface BudgetRule {
  id: string;
  kind: 'hard' | 'relative';
  check(params: Readonly<Record<string, unknown>>): string | null;
  evaluate(context: RuleContext): RuleOutcome[];
}

// ── a suite ──────────────────────────────────────────────────────────────────

export interface BenchSuite {
  id: string;
  // The report's heading: `# <title> — <label> (<date>)`.
  title: string;
  // More of one CR's numbers for its line under `## Runs`; absent: the line as the design suite has it.
  runDetail?: (cr: CrNumbers) => string;
  // Measurer ids, in the order their fields appear in a CR's numbers.
  measurers: readonly string[];
  summaryMetrics: readonly SummaryMetric[];
  // The budget rule ids a config of this suite may use.
  rules: readonly string[];
}

export interface ScenarioSource {
  load(): Promise<SuiteConfig>;
}

// ── driving ──────────────────────────────────────────────────────────────────

/** Why a seed or a drive did not produce what was asked, typed when it is known. */
export interface TypedFailure {
  kind: 'failed';
  reason: string;
  cause?: BenchFailureCause;
  step?: string;
  crId?: string;
}

export type DriveResult = { kind: 'stopped'; crId: string; crNumber: number } | TypedFailure;

/** The model profile handed to every child: role pair, repins and per-activity agents. */
export interface DriveProfile {
  producer: string | null;
  reviewer: string | null;
  repin: readonly string[];
  agents: Readonly<Record<string, string>>;
}

export interface ScenarioDriver {
  drive(args: {
    scenario: string;
    from: string;
    stopAfter: string;
    profile: DriveProfile | null;
    benchRunId: string;
  }): Promise<DriveResult>;
  /**
   * A failed drive's CR, once the run has measured it (0.6): cancelled, so a blocked CR does not
   * hold its worktree and its slot. Its records stay. Optional: a driver without it leaves the CR.
   */
  cleanup?(crId: string): Promise<void>;
}

export type SeedResult =
  | {
      kind: 'ready';
      provenance: SeedProvenance;
      baseSha: string;
      tipSha: string;
      targetBranch: string;
    }
  | TypedFailure;

export interface SeedKeeper {
  ensure(args: {
    scenario: string;
    boundary: string;
    // Activities the seed's run wakes from the null agent (`cr-test --repin`).
    wake: readonly string[];
    profile: DriveProfile | null;
    benchRunId: string;
  }): Promise<SeedResult>;
}

export interface BenchEvidence {
  /**
   * The CR's timing report, its records and its base SHA (null when the CR has none). Each record
   * carries its failure (`BenchRecord.failure`, 0.6): null when it did not fail.
   */
  read(crId: string): Promise<{
    timing: TimingReport;
    records: BenchRecord[];
    baseSha: string | null;
  }>;
}

export interface StackIdentity {
  observe(): Promise<ObservedIdentity>;
}

// ── storing ──────────────────────────────────────────────────────────────────

/** A stored run as a list shows it: enough to choose a reference and resolve a label or SHA. */
export interface StoredRun {
  runId: string;
  suite: string | null;
  stack: string | null;
  label: string;
  date: string;
  sha: string | null;
  comparisonKey: string | null;
  verdict: BenchVerdict | null;
  // When the report was written, ISO; orders runs of one date.
  writtenAt: string;
}

export interface BenchReportStore {
  write(report: BenchReport, markdown: string): Promise<{ json: string; markdown: string }>;
  read(runId: string): Promise<BenchReport | null>;
  /** Every stored run, newest first. */
  list(): Promise<StoredRun[]>;
}

// ── the run API (post-deploy-bench Notes, "Bench run API contract") ──────────

export const BENCH_RUN_STATUSES = [
  'queued',
  'running',
  'done',
  'cancelled',
  'superseded',
  'error',
] as const;
export type BenchRunStatus = (typeof BENCH_RUN_STATUSES)[number];

export interface BenchRun {
  id: string;
  stack: string;
  sha: string | null;
  buildId: string | null;
  suite: string;
  profile: string | null;
  label: string | null;
  status: BenchRunStatus;
  verdict: BenchVerdict | null;
  decidedBy: string | null;
  reason: string | null;
  crIds: string[];
  intakeIds: string[];
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

// Optional fields may be present and undefined: the parsed body of a route or a tool hands them on.
export interface BenchStartRequest {
  suite: string;
  idempotencyKey: string;
  buildId?: string | undefined;
  sha?: string | undefined;
  digests?:
    | { api?: string | undefined; web?: string | undefined; worker?: string | undefined }
    | undefined;
  profile?: string | undefined;
  label?: string | undefined;
  requiredBy?: 'admin' | 'mcp' | 'cli' | undefined;
}

/** Runs one suite on one stack at a time; a second start is queued, a repeated key returns the first. */
export interface BenchRunner {
  start(request: BenchStartRequest): Promise<{ run: BenchRun; created: boolean }>;
  get(runId: string): Promise<BenchRun | null>;
  list(filter: { limit: number; status?: BenchRunStatus }): Promise<BenchRun[]>;
  cancel(runId: string, reason: 'superseded' | 'cancelled'): Promise<BenchRun | null>;
}
