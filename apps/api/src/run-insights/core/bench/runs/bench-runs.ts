// Bench runs as a service (post-deploy-bench 3.1-3.4): the stored row of one run, the store's port,
// the ports the runner acts through, and the one registered runner the routes and the MCP tools
// read. The runner itself (`CliBenchRunner`) is infrastructure: it runs the CLI as a child.
//
// Lifecycle: `queued` → `running` → `done` (a verdict printed) | `error` (no verdict, a refusal
// before the run, a lost child) | `cancelled` / `superseded` (a cancel; verdict `skipped`). A row
// that is not queued or running never changes again, so a repeated cancel answers it unchanged.

import type { BenchVerdict } from '../framework/domain.js';
import type {
  BenchRun,
  BenchRunner,
  BenchRunStatus,
  BenchStartRequest,
} from '../framework/ports.js';

/** What a row keeps beyond the contract's `BenchRun`. */
export interface BenchRunRow extends BenchRun {
  idempotencyKey: string;
  requiredBy: BenchStartRequest['requiredBy'] | null;
  digests: { api?: string; web?: string; worker?: string };
  comparisonKey: string | null;
  referenceRunId: string | null;
  reportJson: string | null;
  reportMarkdown: string | null;
  // The child's process group while it runs.
  pid: number | null;
}

export type NewBenchRun = Pick<
  BenchRunRow,
  | 'id'
  | 'idempotencyKey'
  | 'stack'
  | 'suite'
  | 'sha'
  | 'buildId'
  | 'digests'
  | 'profile'
  | 'label'
  | 'requiredBy'
>;

export type BenchRunPatch = Partial<
  Pick<
    BenchRunRow,
    | 'status'
    | 'verdict'
    | 'decidedBy'
    | 'reason'
    | 'comparisonKey'
    | 'referenceRunId'
    | 'reportJson'
    | 'reportMarkdown'
    | 'pid'
    | 'startedAt'
    | 'finishedAt'
  >
>;

export const OPEN_STATUSES: readonly BenchRunStatus[] = ['queued', 'running'];

export function isOpen(status: BenchRunStatus): boolean {
  return OPEN_STATUSES.includes(status);
}

export interface BenchRunStore {
  /** A new `queued` row, or the row its idempotency key already names (`created: false`). */
  insert(row: NewBenchRun): Promise<{ row: BenchRunRow; created: boolean }>;
  get(id: string): Promise<BenchRunRow | null>;
  /** Newest first. */
  list(filter: { limit: number; status?: BenchRunStatus }): Promise<BenchRunRow[]>;
  /** The stack's queued and running rows, oldest first. */
  open(stack: string): Promise<BenchRunRow[]>;
  /**
   * Applies `patch` only while the row's status is one of `when` (a finished row never changes);
   * answers the row as it is after, or null when there is no row.
   */
  update(
    id: string,
    patch: BenchRunPatch,
    when?: readonly BenchRunStatus[],
  ): Promise<BenchRunRow | null>;
  /** Adds a CR or an intake the run made (once each). */
  addOwned(id: string, owned: { crId?: string; intakeId?: string }): Promise<void>;
}

/** What a cancel stops besides the run's own processes: exactly the CRs and intakes it made. */
export interface BenchOwnedWork {
  cancelChangeRequest(crId: string, by: string): Promise<void>;
  cancelIntake(intakeId: string, by: string): Promise<void>;
}

/**
 * Why a run may not start now, or null: a `cr-test` / `cr-drive` run or a design bench this api did
 * not start is going on the stack (they share its subscriptions and seeds; the bench gives way).
 */
export interface BenchAdmissionProbe {
  busy(): Promise<string | null>;
}

/** The verdict a cancelled run records: a cancel is not a regression (2.2). */
export const CANCELLED_VERDICT: BenchVerdict = 'skipped';

/** The contract's view of a row: what the routes and the tools answer. */
export function benchRunOf(row: BenchRunRow): BenchRun {
  return {
    id: row.id,
    stack: row.stack,
    sha: row.sha,
    buildId: row.buildId,
    suite: row.suite,
    profile: row.profile,
    label: row.label,
    status: row.status,
    verdict: row.verdict,
    decidedBy: row.decidedBy,
    reason: row.reason,
    crIds: [...row.crIds],
    intakeIds: [...row.intakeIds],
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
  };
}

/** A start the runner refuses: a suite it does not run. */
export class BenchRunRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BenchRunRefusedError';
  }
}

/** The runner and its reports, as the routes and the tools reach them. */
export interface BenchRuns extends BenchRunner {
  report(runId: string): Promise<{ json: object | null; markdown: string | null } | null>;
}

let _runs: BenchRuns | null = null;

/** From the composition root, on a stack that runs the bench (never production). */
export function registerBenchRuns(runs: BenchRuns): void {
  _runs = runs;
}

/** The registered runner; null where the bench is not served (production, the worker). */
export function findBenchRuns(): BenchRuns | null {
  return _runs;
}

export function resetBenchRuns(): void {
  _runs = null;
}
