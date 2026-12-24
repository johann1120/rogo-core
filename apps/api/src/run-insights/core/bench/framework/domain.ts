// The bench's vocabulary (post-deploy-bench, Design): what a suite measures on one change request,
// a run's report, its identity (stack, SHA, build), the typed cause a run failed on and the verdict
// it is given. Pure types; the numbers are made by the measurers (`measurers/`), summed up by
// `summary.ts`, judged by `verdict.ts` and rendered by `render.ts`.
//
// Moved here from `apps/api/scripts/design-bench/report.ts` (0.1, 0.2): every field that file had
// keeps its name, order and meaning — the golden (`design-bench-golden.spec.ts`) holds today's
// numbers and Markdown byte for byte. Everything added since is optional and rendered only when
// present, so a report from before reads and renders as it did.

export const DESIGN_DOERS = ['solution_architect', 'detailed_design'] as const;
export type DesignDoer = (typeof DESIGN_DOERS)[number];

/** The model a step ran on, as its record keeps it (`inputData.execution`). */
export interface RecordExecution {
  agentId: string | null;
  // The agent row's name, when the reader resolved it.
  agentName: string | null;
  harness: string | null;
  model: string | null;
  effort: string | null;
}

/**
 * Why an activity record's attempt failed, as its row keeps it (plan-review-on-the-shared-doer-
 * reviewer-base 0.6): the typed class (`failure_class`), the error's message and the names on its
 * cause chain (`error_detail[].name`, outermost first). Typed fields are read before the message.
 */
export interface RecordFailure {
  failureClass: { kind: string; source: string; detail: string } | null;
  errorMessage: string | null;
  errorNames: string[];
}

/** One activity record as the bench reads it. */
export interface BenchRecord {
  activityType: string;
  status: string;
  createdAt: string;
  outputData: unknown;
  // Absent on a record read before 0.4, or one that names no execution.
  execution?: RecordExecution | null;
  // Null: the record carries no failure. Absent: the evidence was not read (a reader from before
  // 0.6, or a fixture without it) — a rule that needs it treats it as unavailable, never as none.
  failure?: RecordFailure | null;
}

/** The scenario as a suite's config lists it. */
export interface BenchScenario {
  // `<repo>/<name>`, as `cr:test -- --scenario` takes it.
  scenario: string;
  expectedDepth: string;
}

export interface CrInput {
  depth: string | null;
  requirementCount: number | null;
  targetSha: string | null;
  // The document ids the high-level design answered, sorted: the profile it was given.
  documentProfile: string[];
}

export interface LevelNumbers {
  // Null: no delivery of this level (a `minimal` CR has no detailed design).
  claims: number | null;
  obligations: number | null;
  failureMatrixRows: number | null;
  // Review rounds of this level's gate: the distinct cycles its reviewers ran.
  rounds: number;
  // On a revise verdict: its comments by kind.
  reviseCommentKinds: Record<string, number>;
  belowLevelComments: number;
}

/** One step's resolved execution on one CR: what the profile became on this stack. */
export interface StepExecution extends RecordExecution {
  activityType: string;
}

export interface CrNumbers {
  scenario: string;
  crNumber: number;
  crId: string;
  input: CrInput;
  depthMatched: boolean;
  designWallMs: number;
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
  rejectedSubmits: number;
  levels: Record<DesignDoer, LevelNumbers>;
  // Design steps whose cost is unknown (`cost.usd` null): `costUsd` counts them as zero, so a
  // cost rule never passes on them (2.1). Absent on a report from before.
  unpricedSteps?: number;
  // Every design step's resolved execution (0.4). Absent on a report from before.
  steps?: StepExecution[];
  // False: a drive that failed, measured as far as it got (plan-review-on-the-shared-doer-reviewer-
  // base 0.6) — its failure stays in the report's failures, and its numbers are summed apart from
  // the completed runs' (`ScenarioSummary.partial`), so an early failure never reads as completed
  // work. Absent (every report from before) or true: the drive reached its stop.
  completed?: boolean;
  // A partial run: the step its failure names, when it names one.
  endedAt?: string | null;
  // The planning suite's numbers (`planning.plan`). Absent on another suite's CR.
  planning?: PlanNumbers;
}

/** The planner's level on one CR (the planning suite): its cost, rounds, verdicts and refusals. */
export interface PlanNumbers {
  // The planner's and its reviewers' rows that ran on this CR (seeded rows excluded).
  wallMs: number;
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
  // Of those rows, the ones whose cost is unknown (`cost.usd` null): `costUsd` counts them as 0.
  unpricedSteps: number;
  // Review rounds of the plan review gate: the distinct cycles its reviewers ran.
  rounds: number;
  // Submits the planner's contract refused (the release planner's rows).
  plannerRejectedSubmits: number;
  // Submits the plan reviewers' contracts refused.
  reviewerRejectedSubmits: number;
  // Every plan reviewer's delivered verdict, counted by verdict (`approve`, `revise`, …).
  verdicts: Record<string, number>;
  // The newest delivered plan review's verdict; null when none delivered.
  lastVerdict: string | null;
  // Phases in the planner's newest delivery; null when it delivered none.
  phases: number | null;
  // Records refused at a hand-off (a reviewer or the planner could not read the delivery it was
  // handed: `DesignCorrectionRefusedError`, CR-16). Null: unavailable — the records were read
  // without their failures, or the hand-off to plan review never happened (`handoffEvidence` says
  // which). Unavailable is never counted as zero.
  handoffRefusals: number | null;
  handoffEvidence: 'read' | 'not_read' | 'not_exercised';
  // Each refusal: `<activity>: <message>`.
  refusals: string[];
}

export interface Spread {
  median: number | null;
  min: number | null;
  max: number | null;
  // Runs that had the number (a `minimal` CR has no detailed-design numbers).
  n: number;
}

export interface ScenarioSummary {
  scenario: string;
  expectedDepth: string;
  runs: number;
  // Runs left out: their depth was not the scenario's.
  depthMismatched: number;
  // In the suite's summary-metric order.
  metrics: { name: string; spread: Spread }[];
  // Every input seen across the runs, so a change of input is visible.
  inputs: CrInput[];
  // The runs that failed, measured as far as they got (0.6): summed apart, never in `metrics`.
  // Present only when there was one, so a report without one reads as it did.
  partial?: PartialSummary;
}

/** A scenario's partial runs: how many, where they ended, and their numbers' spread. */
export interface PartialSummary {
  runs: number;
  depthMismatched: number;
  // The step each one's failure named, sorted and distinct; `?` for one that named none.
  endedAt: string[];
  metrics: { name: string; spread: Spread }[];
}

// ── why a run failed, typed (2.2) ────────────────────────────────────────────

// Carried from the seed keeper, the driver and the `cr-test` child as a structured value, never
// read off error text:
// - `subscription_unavailable` — a plan's usage used up or rate limited at a required step: a
//   usage floor, not a regression.
// - `capability_unavailable` — the profile names an agent this stack cannot run for a step.
// - `infrastructure` — the stack failed under the run (unreachable provider, timeout, a crash).
// - `configuration` — the bench or the stack is set up wrong (no such scenario, a bad seed, auth).
// - `cancelled` — the run, or a CR of it, was cancelled from outside.
// - `superseded` — the stack stopped serving the build the run measures.
// - `seed_refused` — the seed judge refused the seed a scenario needs.
// - `regression` — the change itself: a step's model or contract failed, a gate never converged.
export const BENCH_FAILURE_CAUSES = [
  'subscription_unavailable',
  'capability_unavailable',
  'infrastructure',
  'configuration',
  'cancelled',
  'superseded',
  'seed_refused',
  'regression',
] as const;
export type BenchFailureCause = (typeof BENCH_FAILURE_CAUSES)[number];

/** A scenario run that produced no stopped CR: why, and the typed cause when it is known. */
export interface BenchFailure {
  scenario: string;
  reason: string;
  // Absent on a report from before 2.2, and on a failure nothing classified (read as `error`).
  cause?: BenchFailureCause;
  // The step the cause names, when it names one.
  step?: string;
}

// ── a run's identity (1.2) ───────────────────────────────────────────────────

export type BenchStack = 'local' | 'develop';

/** The build a run is told it measures (the admin's `Build`), and what it found running. */
export interface BuildIdentity {
  buildId: string | null;
  sha: string | null;
  digests: { api?: string; web?: string; worker?: string };
}

/** What the stack served when it was looked at: the api's `GET /api/deployment` and this process. */
export interface ObservedIdentity {
  at: string;
  apiSha: string | null;
  // The build the snapshot names as running here; null without a usable snapshot.
  buildId: string | null;
  // This process's own DEPLOY_SHA: the api image the worker runs too.
  ownSha: string | null;
  workingTree: boolean;
}

export interface BenchRunIdentity {
  runId: string;
  suite: string;
  stack: BenchStack;
  // The deployed SHA (develop) or the working tree's HEAD (local); null when unknown.
  sha: string | null;
  // The admin's build, as the start request named it; null on a run nobody named a build for.
  expected: BuildIdentity | null;
  // A local run: the working tree it ran (`scripts/gate-inputs.sh`'s `tree <hash>`).
  workingTree: string | null;
  observed: { start: ObservedIdentity | null; end: ObservedIdentity | null };
}

/** The model profile a run used (`--models <name>`), as the config defined it. */
export interface BenchProfile {
  // `default`: no `--models` — each scenario's own pair.
  name: string;
  producer: string | null;
  reviewer: string | null;
  repin: string[];
  agents: Record<string, string>;
}

// The default profile: no `--models`, each scenario's own pair. A report from before 0.4 ran on it.
export const DEFAULT_PROFILE: BenchProfile = {
  name: 'default',
  producer: null,
  reviewer: null,
  repin: [],
  agents: {},
};

/** The seed a scenario's runs started from, and whether this run made it (0.4). */
export interface SeedProvenance {
  scenario: string;
  boundary: string;
  stamp: string;
  capturedAt: string;
  capturedFromCr: number;
  // This run captured it (on its own profile), or found it in the library.
  built: boolean;
  // Its intake's and triage's execution as the seed recorded it (`seed.json` `execution`).
  execution: Record<
    string,
    { agentId: string | null; harness: string | null; model: string | null }
  >;
}

// ── the verdict (2.2) ────────────────────────────────────────────────────────

export const BENCH_VERDICTS = ['green', 'red', 'skipped', 'error'] as const;
export type BenchVerdict = (typeof BENCH_VERDICTS)[number];

export type RuleOutcomeKind = 'pass' | 'fail' | 'not_applicable';

/** One rule's answer for one scenario (or the whole run, `scenario` null). */
export interface RuleOutcome {
  rule: string;
  scenario: string | null;
  outcome: RuleOutcomeKind;
  reason: string;
}

export interface VerdictRecord {
  verdict: BenchVerdict;
  // The rule or cause that decided it: `rule:<id>`, `cause:<cause>` or `all-rules`.
  decidedBy: string;
  reason: string;
  // The reference the relative rules ran against; null when there was none.
  reference: { runId: string; label: string; date: string } | null;
  outcomes: RuleOutcome[];
}

export interface CrSmokeResult {
  runs?: { activity: string; model: string }[];
  scenario: string;
  crId?: string | undefined;
  landed?: string | undefined;
  elapsedMs: number;
  errors: string[];
}

export interface BenchReport {
  smoke?: CrSmokeResult;
  label: string;
  date: string;
  runsPerScenario: number;
  scenarios: ScenarioSummary[];
  crs: CrNumbers[];
  // A scenario that produced no stopped CR, and why.
  failures: BenchFailure[];
  // Added by post-deploy-bench; absent on a report from before.
  run?: BenchRunIdentity;
  profile?: BenchProfile;
  seeds?: SeedProvenance[];
  // Suite, config version, profile and scenarios, digested (2.3): reports compare only within one.
  comparisonKey?: string;
  verdict?: VerdictRecord;
}
