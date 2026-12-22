// A change request's recorded checks (model-step-tools 10.2): what `cr_checks` answers in Ask,
// step-in, run copy and the ask judge — each local verification run, its commands passed or
// failed with their failing tests and output, and whether each failure is the base's own (the base
// verification's fact for the current base, `baseChecksOf`). Typed failures read from the record
// in place of a model's regex over a persisted run's ANSI output.
//
// Reads only: the CR store's attempts and its base verification fact, the change request's base.
// Each run's result is read by the one shaper of a verification run (`checkResultsOf`).

import type { CrViewBaseVerification } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import type { ActivityRecordRow } from '../domain/activity-record.js';
import type { IChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import type { ICrStore } from '../ports/CrStore.port.js';
import { getCrStore } from '../ports/CrStore.port.js';
import type { VerificationCheck, VerificationResult } from '../ports/VerificationRunner.port.js';
import { type BaseChecksAnswer, baseChecksOf } from './check-environment.js';
import { type CheckCommandResult, checkResultsOf } from './check-failures.js';

const LOCAL_VERIFICATION = 'local_verification';
// The most runs one answer lists, newest first.
const CR_CHECKS_RUNS = 10;
// What one failed command keeps of its output.
const OUTPUT_CHARS = 1500;

export interface CrChecksDeps {
  readonly store: Pick<ICrStore, 'read'> & {
    readonly attempts: Pick<ICrStore['attempts'], 'list'>;
  };
  readonly changeRequests: Pick<IChangeRequestService, 'findById'>;
}

export interface CrCheckRun {
  readonly recordId: string;
  readonly phaseId: string | null;
  // The attempt's own status (`success`, `blocked`, `failed`, `running`).
  readonly status: string;
  readonly completedAt: string | null;
  // The run as the shared policy reads it; null when the attempt recorded no result yet.
  readonly outcome: 'passed' | 'skipped' | 'failed' | 'unavailable' | 'mixed' | null;
  readonly reason: string | null;
  // Every command that did not pass: failed, timed out, not run or failed on the environment.
  readonly notPassed: readonly CheckCommandResult[];
  readonly passed: readonly string[];
  // Each failing command against the base: red there too, passed there (the change's), or not
  // checked on the base.
  readonly onBase: readonly { name: string; onBase: 'red' | 'passed' | 'not_checked' }[];
}

export interface CrChecksAnswer {
  readonly changeRequestId: string;
  readonly base: BaseChecksAnswer;
  readonly runs: readonly CrCheckRun[];
  // Runs past `CR_CHECKS_RUNS`, not listed.
  readonly older: number;
  readonly says: string;
}

// A recorded local verification output as a runner result: its checks, its package manager, its
// skip. Null when the attempt recorded none.
function resultOf(output: unknown): VerificationResult | null {
  if (!isRecord(output) || !Array.isArray(output['checks'])) return null;
  const packageManager = output['packageManager'];
  const skipped = output['skipped'];
  return {
    packageManager: typeof packageManager === 'string' ? packageManager : null,
    checks: output['checks'] as VerificationCheck[],
    ...(typeof skipped === 'string' && { skipped }),
  };
}

function runOf(
  record: Pick<ActivityRecordRow, 'id' | 'phaseId' | 'status' | 'completedAt' | 'outputData'>,
  fact: CrViewBaseVerification | undefined,
  baseSha: string | null,
): CrCheckRun {
  const result = resultOf(record.outputData);
  const base = {
    recordId: record.id,
    phaseId: record.phaseId,
    status: record.status,
    completedAt: record.completedAt?.toISOString() ?? null,
  };
  if (result === null)
    return { ...base, outcome: null, reason: null, notPassed: [], passed: [], onBase: [] };
  const shaped = checkResultsOf(result, OUTPUT_CHARS);
  const against = baseChecksOf(fact, baseSha, { check: LOCAL_VERIFICATION, result });
  return {
    ...base,
    outcome: shaped.outcome,
    reason: shaped.reason,
    notPassed: shaped.commands.filter(
      (command) => command.status !== 'passed' && command.status !== 'reused',
    ),
    passed: shaped.commands
      .filter((command) => command.status === 'passed' || command.status === 'reused')
      .map((command) => command.name),
    onBase: (against.lastRun?.failing ?? []).map((failing) => ({
      name: failing.name,
      onBase: failing.onBase,
    })),
  };
}

function baseWordsOf(base: BaseChecksAnswer): string {
  if (base.state === 'red')
    return `The base fails ${base.red.map((check) => check.name).join(', ')} on its own.`;
  if (base.state === 'passed') return 'The base passed its checks.';
  return `The base's checks are ${base.state.replace('_', ' ')}.`;
}

function latestWordsOf(latest: CrCheckRun): string {
  const failing = latest.notPassed.map((command) => command.name);
  if (failing.length === 0) return `The latest verification ${latest.outcome ?? latest.status}.`;
  return `The latest verification did not pass ${failing.join(', ')}${attributionTail(latest)}.`;
}

function attributionTail(latest: CrCheckRun): string {
  const compared = new Map(latest.onBase.map((one) => [one.name, one.onBase]));
  if (latest.notPassed.every((command) => compared.get(command.name) === 'red'))
    return ', each red on the base too';
  if (latest.notPassed.every((command) => command.attribution === 'candidate'))
    return ', each attributed to this change';
  return '';
}

function saysOf(base: BaseChecksAnswer, runs: readonly CrCheckRun[]): string {
  const latest = runs.at(0);
  const baseWords = baseWordsOf(base);
  if (latest === undefined) return `No local verification has run yet. ${baseWords}`;
  return `${latestWordsOf(latest)} ${baseWords}`;
}

/** The change request's local verification runs, newest first, each failure against its base. */
export async function crChecks(
  changeRequestId: string,
  deps: CrChecksDeps,
  options: { phaseId?: string } = {},
): Promise<CrChecksAnswer> {
  const cr = await deps.changeRequests.findById(changeRequestId);
  const baseSha = cr?.baseSha ?? null;
  const read = await deps.store.read(changeRequestId);
  const fact = read?.view.baseVerification;
  const listed = await deps.store.attempts.list(changeRequestId);
  const records = listed
    .filter(
      (record) =>
        record.activityType === LOCAL_VERIFICATION &&
        (options.phaseId === undefined || record.phaseId === options.phaseId),
    )
    .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const runs = records.slice(0, CR_CHECKS_RUNS).map((record) => runOf(record, fact, baseSha));
  const base = baseChecksOf(fact, baseSha);
  return {
    changeRequestId,
    base,
    runs,
    older: Math.max(0, records.length - CR_CHECKS_RUNS),
    says: saysOf(base, runs),
  };
}

/** What `base_verification` found on the change request's current base (`baseChecksOf`). */
export async function recordedBaseChecks(
  changeRequestId: string,
  deps: CrChecksDeps,
): Promise<BaseChecksAnswer> {
  const cr = await deps.changeRequests.findById(changeRequestId);
  const read = await deps.store.read(changeRequestId);
  return baseChecksOf(read?.view.baseVerification, cr?.baseSha ?? null);
}

/** `crChecks` over the registered ports: what the agent interface's `cr_checks` row calls. */
export async function crChecksOfStore(
  changeRequestId: string,
  options: { phaseId?: string } = {},
): Promise<CrChecksAnswer> {
  return await crChecks(
    changeRequestId,
    { store: getCrStore(), changeRequests: getChangeRequestService() },
    options,
  );
}
