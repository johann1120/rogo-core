// `base_verification`: the repository's own checks on the change request's base, run once in its
// worktree while the design steps run — before any code is written. It runs the same checks as the
// developer (_plans/base-verification-runs-the-developer-gate-checks.md Phase 1): the quick checks
// `resolveVerificationPolicy(settings, 'completion')` resolves, as the completion workspace's
// `quickChecks` does — install, then the repository's `verification.commands`, else its lint,
// typecheck and test scripts, less its required scripts (`baseRunChecksOf`). It stays in the CR's
// worktree, because what it leaves is what the developer's checks reuse: `node_modules`, the eslint
// cache, TypeScript's build info — all ignored by git, so a redo's reset keeps them. Whatever else
// it changed that git can see, outside the CR docs folder the design steps write into meanwhile, is
// put back after it (`undoWrites`, `keepWritesUnder`).
//
// It runs through the verification runner (the one owner of running checks) and records its
// outcome as a CR fact through the store (`baseVerificationRecorded`): `passed`, `red` with each
// check that failed on its own and its output, or `unavailable` with why — keyed by the base and by
// the commands it was judged by (`checksKey`), so a fact from other checks is no result for these.
// An invalid verification policy is refused before anything runs, as `unavailable`; otherwise the
// checks always run — no estimate of their time ever skips them — and only a real timeout (a
// command's own limit, or the activity's) makes the base unavailable. It writes no code to the branch — its
// step report is the executor's delivery — and keeps no kept run. The fact is fenced to the run
// that writes it (early-lint 4.11): a result lands only while its own run holds the fact, in the
// store generation it started in.

import { randomUUID } from 'node:crypto';

import type {
  CrViewBaseVerification,
  CrViewBaseVerificationCheck,
  CrViewBaseVerificationCheckState,
} from '@rogo/api-schemas';
import { errorMessage, tail } from '@rogo/api-schemas/primitives';
import { getLogger } from '../../../logger.js';
import { canonicalJson, shortDigest } from '../../../shared/core/domain/content-digest.js';
import { crDocsDirRel } from '../deliverables/layout.js';
import { CrChangeRefusedError } from '../domain/cr-store/document.js';
import {
  interpretVerification,
  resolveVerificationPolicy,
  type VerificationPolicyInputs,
} from '../domain/verification-policy.js';
import type { IChangeRequestService } from '../ports/ChangeRequestService.port.js';
import type { ICrStore } from '../ports/CrStore.port.js';
import type {
  IVerificationRunner,
  VerificationResult,
  VerifyOptions,
} from '../ports/VerificationRunner.port.js';
import { writeDecided } from '../run-history/cr-store-write.js';
import { type BasePark, baseParkOf } from './base-park.js';
import { failingTestsOf, plainOutput } from './check-failures.js';

// What the fact keeps of one red check's output.
const OUTPUT_CHARS = 4000;

// The version of the commands' key: a fact keyed by another version (or by none — one recorded
// before the base run ran the developer's checks) is no result for today's checks.
const CHECKS_KEY_VERSION = 'developer-checks@1';

/**
 * What the base run checks: the developer's own quick checks, resolved as the completion
 * workspace's `quickChecks` resolves them — `resolveVerificationPolicy(settings, 'completion')`,
 * with the change request's frozen caps — the policy's refusal when it is invalid, and the key of
 * the commands a fact is judged by.
 */
export interface BaseChecks {
  options: VerifyOptions;
  // An invalid required script or timeout (`verification-settings.ts`): nothing runs.
  error?: string;
  key: string;
}

export function baseRunChecksOf(
  settings: Record<string, unknown>,
  caps?: VerificationPolicyInputs['caps'],
): BaseChecks {
  const policy = resolveVerificationPolicy(settings, 'completion', {
    ...(caps !== undefined && { caps }),
  });
  return {
    options: policy.options,
    ...(policy.error !== undefined && { error: policy.error }),
    key: baseChecksKey(policy.options),
  };
}

/**
 * The key of the commands a run is judged by: what selects them — the configured commands, the
 * named scripts or invocations, the commands left to the managed run — never their limits or the
 * install rule. With none configured the repository's own scripts at the base decide, and the
 * base is the fact's other key.
 */
export function baseChecksKey(options: VerifyOptions): string {
  return `${CHECKS_KEY_VERSION}:${shortDigest(
    canonicalJson({
      gate: options.gate ?? null,
      commands: options.commands ?? null,
      invocations: options.invocations ?? null,
      scripts: options.scripts ?? null,
      excludeCommands: options.excludeCommands ?? null,
      requiredScripts: (options.requiredScripts ?? []).map((script) => script.command),
    }),
    32,
  )}`;
}

export interface BaseVerificationInput {
  changeRequestId: string;
  // What it checks (`baseRunChecksOf`): the options it hands the runner whole — commands, install
  // rule, the frozen limits — and the policy's refusal, when there is one.
  checks: BaseChecks;
  signal?: AbortSignal;
  // The run's identity on the fact (4.11): the executed activity's record and attempt. A fresh id
  // when none is given.
  runId?: string;
}

export interface BaseVerificationDeps {
  runner: Pick<IVerificationRunner, 'verify'>;
  store: ICrStore;
  changeRequests: Pick<IChangeRequestService, 'findById'>;
  now?: () => number;
}

export type BaseVerificationOutcome =
  // A fact for this base was already recorded: nothing ran.
  | { kind: 'already'; fact: CrViewBaseVerification }
  // This run's fact, recorded.
  | { kind: 'recorded'; fact: CrViewBaseVerification }
  // The base moved while it ran: its fact is another base's, and is not recorded.
  | { kind: 'stale'; fact: CrViewBaseVerification }
  // There is nothing to run on: no worktree or no base yet.
  | { kind: 'not_run'; reason: string }
  // Another run holds the fact now, or the store moved to another generation: this run's write was
  // refused, and nothing of it is recorded (4.11).
  | { kind: 'superseded'; reason: string };

// A result the base was judged by, with these checks: a pass or a red base on this base, keyed by
// these commands. `running` is no result (a run that died mid-way is run again), nor is
// `unavailable` (it could not judge the base — the next chance runs it again; early-lint 4.11), nor
// a fact from other commands — one keyed by none was recorded when the base run left the tests out.
function judged(
  fact: CrViewBaseVerification | undefined,
  baseSha: string,
  checksKey: string,
): fact is CrViewBaseVerification {
  return (
    fact?.baseSha === baseSha &&
    fact.checksKey === checksKey &&
    (fact.outcome === 'passed' || fact.outcome === 'red')
  );
}

/**
 * The fact the CR's current base was judged by with the checks keyed `checksKey`, or null when
 * none is (or there is no base yet).
 */
export async function recordedForCurrentBase(
  changeRequestId: string,
  checksKey: string,
  deps: Pick<BaseVerificationDeps, 'store' | 'changeRequests'>,
): Promise<CrViewBaseVerification | null> {
  const cr = await deps.changeRequests.findById(changeRequestId);
  const baseSha = cr?.baseSha ?? null;
  if (baseSha === null) return null;
  const read = await deps.store.read(changeRequestId);
  const recorded = read?.view.baseVerification;
  return judged(recorded, baseSha, checksKey) ? recorded : null;
}

/**
 * The park the CR's stored base fact asks for now (`baseParkOf`): read from the store after a run,
 * so what the workflow is told is the fact as recorded — a red one for the current base and today's
 * checks, or an unavailable one — never a copy the workflow keeps.
 */
export async function baseParkForCurrentBase(
  changeRequestId: string,
  checksKey: string,
  deps: Pick<BaseVerificationDeps, 'store' | 'changeRequests'>,
): Promise<BasePark | null> {
  const cr = await deps.changeRequests.findById(changeRequestId);
  if (cr === null) return null;
  const read = await deps.store.read(changeRequestId);
  return baseParkOf(read?.view.baseVerification, cr, checksKey);
}

/** Runs the developer's checks on the CR's base once, and records what they found. */
export async function baseVerification(
  input: BaseVerificationInput,
  deps: BaseVerificationDeps,
): Promise<BaseVerificationOutcome> {
  const now = deps.now ?? Date.now;
  const { checks } = input;
  const cr = await deps.changeRequests.findById(input.changeRequestId);
  const baseSha = cr?.baseSha ?? null;
  const worktreePath = cr?.worktreePath ?? null;
  if (cr === null || worktreePath === null || baseSha === null)
    return { kind: 'not_run', reason: 'the change request has no worktree or base yet' };
  const read = await deps.store.read(input.changeRequestId);
  const recorded = read?.view.baseVerification;
  if (judged(recorded, baseSha, checks.key)) return { kind: 'already', fact: recorded };
  const started = now();
  const runId = input.runId ?? randomUUID();
  // The CR page shows it running from here (4.3); the run takes the fact over, in the generation it
  // starts in, and only its own result replaces it (4.11).
  const running = await recordBaseVerification(deps.store, input.changeRequestId, (generation) => ({
    baseSha,
    outcome: 'running',
    red: [],
    reason: null,
    ran: [],
    durationMs: 0,
    at: new Date(started).toISOString(),
    startedAt: new Date(started).toISOString(),
    checks: [],
    checksKey: checks.key,
    runId,
    generation,
  }));
  if (running.kind === 'refused') return { kind: 'superseded', reason: running.reason };
  const run = {
    runId,
    generation: running.fact.generation ?? 0,
    startedAt: new Date(started),
    checksKey: checks.key,
  };
  const options: VerifyOptions = {
    ...checks.options,
    changeRequestId: input.changeRequestId,
    baseCommit: baseSha,
    // What the checks write that git can see is put back after them — never in the CR docs
    // folder, where the design steps write while they run; what git ignores (the install, the
    // caches the developer reuses) is left.
    undoWrites: true,
    keepWritesUnder: [crDocsDirRel(cr.crNumber, cr.slug)],
    ...(input.signal !== undefined && { signal: input.signal }),
  };
  let fact: CrViewBaseVerification;
  try {
    if (checks.error === undefined) {
      const result = await deps.runner.verify(worktreePath, options);
      fact = baseVerificationFactOf(result, baseSha, now() - started, new Date(now()), run);
    } else
      fact = unavailableFact(baseSha, `the verification policy is invalid: ${checks.error}`, {
        durationMs: now() - started,
        at: new Date(now()),
        run,
      });
  } catch (error) {
    if (input.signal?.aborted === true) {
      // A stopped run closes its own fact (4.11) — fenced, so it never writes over a newer run's —
      // and whoever stopped it decides what comes next.
      await closeStopped(deps.store, input.changeRequestId, run, baseSha, now).catch(
        (closeError: unknown) => {
          // The stop is the caller's to handle; a closing fact that could not be written leaves the
          // `running` one, which counts as no result, so the next chance runs it again.
          getLogger().warn(
            { err: closeError, changeRequestId: input.changeRequestId, runId },
            'base_verification.close_failed',
          );
        },
      );
      throw error;
    }
    fact = unavailableFact(baseSha, `the base checks could not run: ${errorMessage(error)}`, {
      durationMs: now() - started,
      at: new Date(now()),
      run,
    });
  }
  // A base that moved while the checks ran (an update from main) is not the one they checked.
  const after = await deps.changeRequests.findById(input.changeRequestId);
  if ((after?.baseSha ?? null) !== baseSha) return { kind: 'stale', fact };
  const written = await recordBaseVerification(deps.store, input.changeRequestId, () => fact);
  if (written.kind === 'refused') return { kind: 'superseded', reason: written.reason };
  return { kind: 'recorded', fact };
}

// A stopped run's closing fact: `unavailable`, its own run's, so the page never shows it running.
async function closeStopped(
  store: ICrStore,
  changeRequestId: string,
  run: BaseRun,
  baseSha: string,
  now: () => number,
): Promise<void> {
  await recordBaseVerification(store, changeRequestId, () =>
    unavailableFact(baseSha, 'the base checks were stopped before they finished', {
      durationMs: now() - run.startedAt.getTime(),
      at: new Date(now()),
      run,
    }),
  );
}

/**
 * Records the base run as unavailable — the run's own crash or time out, which the workflow caught.
 * It closes the `running` fact the run left, as that run's (the store refuses it once another run
 * holds the fact); with no run in progress, it records an unavailable fact only when the current
 * base has none from these checks (`checksKey`), so a newer base's result, or this base's with
 * today's checks, is never relabelled — and a fact from other checks (a lint-only pass recorded
 * before the base run ran the developer's checks) never reads as this run's result.
 */
export async function recordBaseVerificationUnavailable(
  input: { changeRequestId: string; reason: string; checksKey: string },
  deps: Pick<BaseVerificationDeps, 'store' | 'changeRequests' | 'now'>,
): Promise<CrViewBaseVerification | null> {
  const now = deps.now ?? Date.now;
  const read = await deps.store.read(input.changeRequestId);
  const recorded = read?.view.baseVerification;
  if (recorded?.outcome === 'running') {
    const startedAt = new Date(recorded.startedAt ?? recorded.at);
    const fact = unavailableFact(recorded.baseSha, input.reason, {
      durationMs: now() - startedAt.getTime(),
      at: new Date(now()),
      ...(recorded.runId !== undefined && {
        run: {
          runId: recorded.runId,
          generation: recorded.generation ?? 0,
          startedAt,
          ...(recorded.checksKey !== undefined && { checksKey: recorded.checksKey }),
        },
      }),
    });
    const written = await recordBaseVerification(deps.store, input.changeRequestId, () => fact);
    if (written.kind === 'recorded') return written.fact;
    // Another run holds the fact now: its fact stands.
    const current = await deps.store.read(input.changeRequestId);
    return current?.view.baseVerification ?? null;
  }
  const cr = await deps.changeRequests.findById(input.changeRequestId);
  const baseSha = cr?.baseSha ?? null;
  if (baseSha === null) return null;
  // Whatever is recorded for this base with these checks already says more than "did not finish".
  if (recorded?.baseSha === baseSha && recorded.checksKey === input.checksKey) return recorded;
  const fact: CrViewBaseVerification = {
    ...unavailableFact(baseSha, input.reason, { durationMs: 0, at: new Date(now()) }),
    checksKey: input.checksKey,
  };
  const written = await recordBaseVerification(deps.store, input.changeRequestId, () => fact);
  return written.kind === 'recorded' ? written.fact : null;
}

interface BaseRun {
  runId: string;
  generation: number;
  startedAt: Date;
  // The key of the commands the run was given (`baseChecksKey`); absent for a failure recorded
  // where the commands are not known.
  checksKey?: string;
}

type Recorded =
  | { kind: 'recorded'; fact: CrViewBaseVerification }
  | { kind: 'refused'; reason: string };

// One write of the fact, decided on the document it reads (`factFor` is handed its generation).
// The store refuses a fact from a run that no longer holds it (4.11); that is said, not thrown.
async function recordBaseVerification(
  store: ICrStore,
  changeRequestId: string,
  factFor: (generation: number) => CrViewBaseVerification,
): Promise<Recorded> {
  let ended: Awaited<ReturnType<typeof writeDecided>>;
  try {
    ended = await writeDecided(store, changeRequestId, (read) => {
      const fact = factFor(read.generation);
      const current = read.view.baseVerification;
      return current?.baseSha === fact.baseSha &&
        current.outcome === fact.outcome &&
        current.at === fact.at &&
        current.runId === fact.runId
        ? null
        : {
            change: { kind: 'baseVerificationRecorded', result: fact },
            opId: `base-verification:${fact.baseSha}:${fact.outcome}`,
          };
    });
  } catch (error) {
    if (error instanceof CrChangeRefusedError) return { kind: 'refused', reason: error.message };
    throw error;
  }
  // The document the write ended on holds the fact: the one written, or the same one already there.
  const fact = ended.view.baseVerification;
  if (fact === undefined) throw new Error('base verification: the fact was not recorded');
  return { kind: 'recorded', fact };
}

/**
 * The fact a run's result makes, read through the shared interpretation: `red` holds only the
 * checks that failed on their own (a mixed run keeps them, its other causes as the reason); a time
 * out, a check that could not start or an environment failure alone is `unavailable`; a run with
 * nothing to check, or every check green, is `passed`.
 */
export function baseVerificationFactOf(
  result: VerificationResult,
  baseSha: string,
  durationMs: number,
  at: Date,
  run?: BaseRun,
): CrViewBaseVerification {
  const interpreted = interpretVerification(result);
  const ran = result.checks.map((check) => check.name).slice(0, 20);
  // Each check by its own result (4.11): a finding of its own fails it, an environment one
  // (timed out, could not start) leaves it unavailable; no finding is a pass.
  const checks: CrViewBaseVerificationCheckState[] = result.checks.slice(0, 20).map((check) => {
    const finding = interpreted.findings.find((candidate) => candidate.check === check);
    if (finding === undefined)
      return { name: check.name.slice(0, 200), state: 'passed', reason: null };
    return {
      name: check.name.slice(0, 200),
      state: finding.action === 'environment_recovery' ? 'unavailable' : 'failed',
      reason: tail(finding.reason, 500),
    };
  });
  const own = interpreted.findings.filter(
    (finding) => finding.action !== 'environment_recovery' && finding.check !== null,
  );
  const other = interpreted.findings.filter((finding) => finding.action === 'environment_recovery');
  const base = {
    baseSha,
    ran,
    durationMs: Math.max(0, Math.round(durationMs)),
    at: at.toISOString(),
    checks,
    ...runFields(run),
  };
  if (own.length > 0)
    return {
      ...base,
      outcome: 'red',
      red: own.slice(0, 20).flatMap((finding) =>
        finding.check === null
          ? []
          : [
              {
                name: finding.check.name.slice(0, 200),
                command: finding.check.command.slice(0, 500),
                exitCode: finding.check.exitCode,
                output: tail(finding.check.outputTail, OUTPUT_CHARS),
                ...failingTestsField(finding.check),
              },
            ],
      ),
      reason: other.length === 0 ? null : boundedReason(other.map((finding) => finding.reason)),
    };
  if (interpreted.outcome === 'passed' || interpreted.outcome === 'skipped')
    return { ...base, outcome: 'passed', red: [], reason: null };
  return {
    ...base,
    outcome: 'unavailable',
    red: [],
    reason: boundedReason(
      other.length === 0
        ? [interpreted.reason ?? 'the base checks gave no result']
        : other.map((finding) => finding.reason),
    ),
  };
}

// A red check's failing tests, as the runner named them from its whole output — else from the tail
// a check recorded before it carries — each bounded, at most 50.
function failingTestsField(
  check: VerificationResult['checks'][number],
): Pick<CrViewBaseVerificationCheck, 'failingTests'> {
  const named = (check.failingTests ?? failingTestsOf(plainOutput(check.outputTail)))
    .map((test) => test.slice(0, 300))
    .filter((test) => test !== '')
    .slice(0, 50);
  return named.length === 0 ? {} : { failingTests: named };
}

function unavailableFact(
  baseSha: string,
  reason: string,
  when: { durationMs: number; at: Date; run?: BaseRun },
): CrViewBaseVerification {
  return {
    baseSha,
    outcome: 'unavailable',
    red: [],
    reason: boundedReason([reason]),
    ran: [],
    durationMs: Math.max(0, Math.round(when.durationMs)),
    at: when.at.toISOString(),
    checks: [],
    ...runFields(when.run),
  };
}

// The run's fields on its facts (4.11): who wrote it, the generation it started in, when, and the
// key of the commands it was given.
function runFields(
  run: BaseRun | undefined,
): Pick<CrViewBaseVerification, 'runId' | 'generation' | 'startedAt' | 'checksKey'> {
  return run === undefined
    ? {}
    : {
        runId: run.runId,
        generation: run.generation,
        startedAt: run.startedAt.toISOString(),
        ...(run.checksKey !== undefined && { checksKey: run.checksKey }),
      };
}

function boundedReason(reasons: readonly string[]): string {
  return tail([...new Set(reasons)].join('\n'), 2000);
}
