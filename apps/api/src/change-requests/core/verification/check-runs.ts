// The run-bound check owner (model-step-tools 6.2): the checks one run of a step has Rogo run on its
// worktree, and the one hold on that tree while one runs.
//
// One tree, edits held (decided): a check runs in the background, under the run, while the model
// waits on it or reads on; while it runs, an edit through Rogo (`restore_file`, and Phase 7's
// `edit_files` and `format_files`, through `heldBy`) is refused naming it, and Rogo's own checks of
// the tree — the submit's completion check, a document's script — wait for it (`exclusive`) and
// hold the tree in turn. The harness's own `Write` / `Edit` and Codex's shell are not held: each
// check takes the tree's check fingerprint at its start and at its end, and one whose fingerprints
// differ is `tree_changed` — reported, never kept and never reused.
//
// Bound to the run: the engine opens a run's checks when it prepares it (`openRunChecks`, a new run
// of the same record — a retry, a step-in's session — closing the one before) and closes them when
// the run ends (`closeRunChecks`): a running check is aborted with its process group (the runner's
// own abort, the cancellation lifecycle of `attempt-lifecycle.ts` reaching it through the run's
// end), and a result that arrives after its run ended or its check was aborted is discarded.
// Results are kept per run, the last few.
//
// Only a full completion-profile run that passed on an unchanged tree is kept under the tree's
// fingerprint (`keep`), so the submit's `RepoChecksPassCheck` reuses it on an identical tree (6.5);
// a one-spec, one-package or file-scoped run is information only.

import { randomUUID } from 'node:crypto';

import { errorMessage } from '@rogo/api-schemas/primitives';

import { ToolCallRefusedError } from '../../../agent-execution/core/ports/session-tools.js';
import { getLogger } from '../../../logger.js';
import {
  compareVerificationInputs,
  describeDrift,
  type KeptChecks,
  reusedResultOf,
} from '../domain/check-fingerprint.js';
import { interpretVerification } from '../domain/verification-policy.js';
import type {
  IVerificationRunner,
  VerificationResult,
  VerifyOptions,
} from '../ports/VerificationRunner.port.js';
import type { BaseChecksAnswer, CheckEnvironment } from './check-environment.js';
import { type CheckResults, checkResultsOf, outputOf } from './check-failures.js';
import { comparisonInput, type TakenFingerprint } from './check-fingerprint.js';
import {
  type CheckRequest,
  type CheckRequestSources,
  type ResolvedCheck,
  resolveCheckRequest,
  resolveFormatRequest,
} from './check-requests.js';

export type CheckRunState =
  | 'running'
  | 'passed'
  | 'failed'
  | 'skipped'
  | 'unavailable'
  | 'tree_changed'
  | 'aborted'
  | 'error';

// Who ran it: a step's own `run_check`, or Rogo's check of the tree at the submit.
export type CheckRunSource = 'run_check' | 'completion' | 'document';

export interface CheckRun {
  readonly id: string;
  readonly label: string;
  readonly source: CheckRunSource;
  readonly full: boolean;
  state: CheckRunState;
  readonly startedAt: string;
  endedAt?: string;
  result?: VerificationResult;
  // Why it ended without a result: aborted with its run, or the run itself failed.
  reason?: string;
  // The tree's check fingerprint at its start and its end; null where none could be taken.
  fingerprint?: { start: string | null; end: string | null };
  // Kept under the tree's fingerprint for the submit (6.5).
  kept?: boolean;
  // Answered from a run kept on the same tree, which finished then (ISO): nothing ran.
  reusedFrom?: string;
  // The pictures a `screen` check took, by absolute path.
  pictures?: readonly string[];
}

// What a check's work ends with.
interface CheckEnd {
  state: Exclude<CheckRunState, 'running' | 'aborted'>;
  result?: VerificationResult;
  reason?: string;
  fingerprint?: { start: string | null; end: string | null };
  kept?: boolean;
  reusedFrom?: string;
  pictures?: readonly string[];
}

interface Active {
  run: CheckRun;
  controller: AbortController;
  done: Promise<void>;
}

// The most runs one run keeps.
const KEPT_RUNS = 20;

/** One run's checks and its hold on the tree. */
export class RunCheckLedger {
  private readonly runs: CheckRun[] = [];
  private active: Active | null = null;
  // Rogo's own check of the tree, holding it (`exclusive`).
  private holder: { label: string; done: Promise<void> } | null = null;
  private closedBecause: string | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  /** What holds the tree now — the running check, or Rogo's own — by name; null when nothing. */
  heldBy(): string | null {
    if (this.active !== null) return `${this.active.run.label}, id ${this.active.run.id}`;
    return this.holder?.label ?? null;
  }

  get closed(): boolean {
    return this.closedBecause !== null;
  }

  /** Starts `work` in the background as a check; refused while another holds the tree. */
  start(
    meta: { label: string; source: CheckRunSource; full: boolean },
    work: (signal: AbortSignal) => Promise<CheckEnd>,
  ): CheckRun {
    if (this.closedBecause !== null)
      throw new ToolCallRefusedError(`This run's checks are closed: ${this.closedBecause}.`);
    const held = this.heldBy();
    if (held !== null)
      throw new ToolCallRefusedError(
        `A check (${held}) is running on this tree: one check at a time — call check_status with its id.`,
      );
    const run: CheckRun = {
      id: randomUUID().slice(0, 8),
      label: meta.label,
      source: meta.source,
      full: meta.full,
      state: 'running',
      startedAt: new Date(this.now()).toISOString(),
    };
    const controller = new AbortController();
    this.remember(run);
    const done = work(controller.signal).then(
      (end) => {
        this.finish(run, end);
      },
      (error: unknown) => {
        this.finish(run, {
          state: controller.signal.aborted ? 'unavailable' : 'error',
          reason: errorMessage(error),
        });
      },
    );
    this.active = { run, controller, done };
    void done.finally(() => {
      if (this.active?.run === run) this.active = null;
    });
    return run;
  }

  /**
   * Rogo's own check of the tree (the submit's completion check, a document's script): it waits
   * for a running check to end, then holds the tree while it runs. A closed ledger runs it at once.
   */
  async exclusive<T>(label: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    while (this.active !== null || this.holder !== null) {
      const waiting = this.active?.done ?? this.holder?.done ?? Promise.resolve();
      await abortable(waiting, signal);
    }
    let release: (() => void) | undefined;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.holder = { label, done };
    try {
      return await work();
    } finally {
      this.holder = null;
      release?.();
    }
  }

  /** A run Rogo made of the tree outside `run_check`, kept with this run's checks. */
  record(
    meta: { label: string; source: CheckRunSource; full: boolean },
    result: VerificationResult,
    startedAt: number,
  ): CheckRun {
    const run: CheckRun = {
      id: randomUUID().slice(0, 8),
      label: meta.label,
      source: meta.source,
      full: meta.full,
      state: stateOf(result),
      startedAt: new Date(startedAt).toISOString(),
      endedAt: new Date(this.now()).toISOString(),
      result,
      ...(result.reused !== undefined && { reusedFrom: result.reused.at }),
    };
    if (this.closedBecause === null) this.remember(run);
    return run;
  }

  /** The check, once it ended or after `ms`, whichever is first. */
  async wait(id: string, ms: number, signal?: AbortSignal): Promise<CheckRun | undefined> {
    const run = this.get(id);
    if (run?.state !== 'running' || this.active?.run !== run) return run;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await abortable(
        Promise.race([
          this.active.done,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, Math.max(0, ms));
          }),
        ]),
        signal,
      );
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    return run;
  }

  get(id: string): CheckRun | undefined {
    return this.runs.find((run) => run.id === id);
  }

  /** The last check that ended, newest first by start. */
  lastEnded(): CheckRun | undefined {
    return this.runs.findLast((run) => run.state !== 'running');
  }

  list(): readonly CheckRun[] {
    return this.runs;
  }

  /** Aborts the running check and closes the ledger: a later result is discarded. */
  close(reason: string): void {
    if (this.closedBecause !== null) return;
    this.closedBecause = reason;
    const active = this.active;
    if (active === null) return;
    active.run.state = 'aborted';
    active.run.reason = reason;
    active.run.endedAt = new Date(this.now()).toISOString();
    active.controller.abort(new Error(`the check was stopped: ${reason}`));
    this.active = null;
  }

  private remember(run: CheckRun): void {
    this.runs.push(run);
    if (this.runs.length > KEPT_RUNS) this.runs.splice(0, this.runs.length - KEPT_RUNS);
  }

  private finish(run: CheckRun, end: CheckEnd): void {
    // A late result: its run ended, or the check was aborted, before it came.
    if (run.state !== 'running' || this.closedBecause !== null) {
      getLogger().info({ checkId: run.id, check: run.label }, 'run_checks.late_result_discarded');
      return;
    }
    run.state = end.state;
    run.endedAt = new Date(this.now()).toISOString();
    if (end.result !== undefined) run.result = end.result;
    if (end.reason !== undefined) run.reason = end.reason;
    if (end.fingerprint !== undefined) run.fingerprint = end.fingerprint;
    if (end.kept !== undefined) run.kept = end.kept;
    if (end.reusedFrom !== undefined) run.reusedFrom = end.reusedFrom;
    if (end.pictures !== undefined) run.pictures = end.pictures;
  }
}

async function abortable(promise: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) {
    await promise;
    return;
  }
  signal.throwIfAborted();
  let onAbort = (): void => undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        onAbort = () => {
          const reason: unknown = signal.reason;
          reject(reason instanceof Error ? reason : new Error('aborted'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

function stateOf(result: VerificationResult): Exclude<CheckRunState, 'running' | 'aborted'> {
  const outcome = interpretVerification(result).outcome;
  if (outcome === 'passed') return 'passed';
  if (outcome === 'skipped') return 'skipped';
  if (outcome === 'unavailable') return 'unavailable';
  return 'failed';
}

// ── The runs' checks, by the run that holds them ─────────────────────────────

const ledgers = new Map<string, RunCheckLedger>();

/** A run's checks opened: one opened before for the same run id is closed first. */
export function openRunChecks(runId: string): RunCheckLedger {
  ledgers.get(runId)?.close('a new run of this step started');
  const ledger = new RunCheckLedger();
  ledgers.set(runId, ledger);
  return ledger;
}

/** The run's checks, opened when none are. */
export function runCheckLedger(runId: string): RunCheckLedger {
  const found = ledgers.get(runId);
  if (found !== undefined && !found.closed) return found;
  return openRunChecks(runId);
}

/** The run's checks while it runs; undefined when none are open. */
export function findRunChecks(runId: string): RunCheckLedger | undefined {
  const found = ledgers.get(runId);
  return found?.closed === false ? found : undefined;
}

/** The run ended: its running check is aborted and its checks are closed. */
export function closeRunChecks(runId: string, reason = 'the run ended'): void {
  ledgers.get(runId)?.close(reason);
  ledgers.delete(runId);
}

// ── A run's check tools, over its ledger ─────────────────────────────────────

// A workspace of the run's own its checks run in, in place of the worktree.
export interface CheckWorkspace {
  open(): Promise<void>;
  // The options with what the workspace still needs before the check: its install, its preparation.
  prepare(options: VerifyOptions): Promise<VerifyOptions>;
  ended(
    check: { label: string; files: readonly string[] },
    end: { state: Exclude<CheckRunState, 'running'>; result: VerificationResult },
  ): Promise<void>;
  // The pictures written there since `since` (ms), newest first, by absolute path.
  pictures(since: number): Promise<readonly string[]>;
}

export interface RunChecksDeps {
  ledger: RunCheckLedger;
  runner: Pick<IVerificationRunner, 'verify'>;
  sources: CheckRequestSources;
  worktreePath: string;
  // Absent on a run with no change request: `repositoryId` then names the repository.
  changeRequestId?: string;
  repositoryId?: string;
  workspace?: CheckWorkspace;
  // A reviewer's checks are guarded (what they write is put back); the developer's are not.
  undoWrites: boolean;
  // The tree's check fingerprint for a run with these options; null when none can be taken.
  fingerprint: (options: VerifyOptions) => Promise<TakenFingerprint | null>;
  // The run kept under a fingerprint, and keeping a passed run (`check-fingerprint.ts`).
  kept: (fingerprint: TakenFingerprint | null) => Promise<KeptChecks | null>;
  keep: (input: {
    before: TakenFingerprint | null;
    after: TakenFingerprint | null;
    result: VerificationResult;
    startedAt: number;
  }) => Promise<boolean>;
  now?: () => number;
}

// One check as a step reads it.
export interface CheckAnswer {
  id: string;
  check: string;
  state: CheckRunState;
  startedAt: string;
  endedAt?: string;
  results?: CheckResults;
  reason?: string;
  kept?: boolean;
  reusedFrom?: string;
  // What a check that passed in the run's own workspace printed.
  output?: string;
  // The pictures `view_screen` took, to open with `Read`.
  pictures?: readonly string[];
  note?: string;
  // Set when the check wrote to the worktree: a guarded run's writes were put back.
  writesNote?: string;
}

const WRITES_NOTE =
  'This check wrote to the worktree. Rogo put back what it could — a check must not change ' +
  "the code under review; none of these files is part of the developer's change.";

export interface RunChecks {
  /** Starts a check, and answers it once it ends or after `waitMs`, still running. */
  run(request: CheckRequest, waitMs: number): Promise<CheckAnswer>;
  /** A check by id, once it ends or after `waitMs`. */
  status(id: string, waitMs: number): Promise<CheckAnswer>;
  /** A check's whole result, or the last one that ended. */
  results(id?: string): CheckAnswer;
  /** The repository's fix commands on these files (7.2): writes the tree, held like any check. */
  format(files: readonly string[], waitMs: number): Promise<CheckAnswer>;
  heldBy(): string | null;
}

// The most output one command's result keeps.
const OUTPUT_CHARS = 4000;

export function createRunChecks(deps: RunChecksDeps): RunChecks {
  const now = deps.now ?? Date.now;
  const { workspace } = deps;
  const owner = {
    ...(deps.changeRequestId !== undefined && { changeRequestId: deps.changeRequestId }),
    ...(deps.repositoryId !== undefined && { repositoryId: deps.repositoryId }),
  };
  const answer = (run: CheckRun): CheckAnswer =>
    workspace === undefined ? answerOf(run) : { ...answerOf(run), ...passedOutputOf(run) };
  const inWorkspace =
    (resolved: ResolvedCheck, files: readonly string[], into: CheckWorkspace) =>
    async (signal: AbortSignal): Promise<CheckEnd> => {
      const takesPictures = resolved.kind === 'screen';
      const startedAt = now();
      const result = await deps.runner.verify(deps.worktreePath, {
        ...(await into.prepare(resolved.options)),
        ...owner,
        signal,
        ...(deps.undoWrites && !takesPictures && { undoWrites: true }),
      });
      signal.throwIfAborted();
      const state = stateOf(result);
      await into.ended({ label: resolved.label, files }, { state, result });
      if (!takesPictures) return { state, result };
      return { state, result, pictures: await into.pictures(startedAt) };
    };
  const work =
    (resolved: ResolvedCheck) =>
    async (signal: AbortSignal): Promise<CheckEnd> => {
      const startedAt = now();
      const before = await deps.fingerprint(resolved.options);
      if (resolved.full) {
        const kept = await deps.kept(before);
        if (kept !== null)
          return {
            state: 'passed',
            result: reusedResultOf(kept),
            reusedFrom: kept.at,
            fingerprint: { start: before?.key ?? null, end: before?.key ?? null },
          };
      }
      const result = await deps.runner.verify(deps.worktreePath, {
        ...resolved.options,
        ...owner,
        signal,
        ...(deps.undoWrites && { undoWrites: true }),
      });
      signal.throwIfAborted();
      const after = await deps.fingerprint(resolved.options);
      const fingerprint = { start: before?.key ?? null, end: after?.key ?? null };
      const drift =
        before &&
        compareVerificationInputs(comparisonInput(before), after && comparisonInput(after));
      if (drift)
        return {
          state: 'tree_changed',
          result: { ...result, verificationDrift: drift },
          fingerprint,
          reason: `${describeDrift(drift)}; result reported, never reused`,
        };
      const state = stateOf(result);
      const kept =
        resolved.full && state === 'passed'
          ? await deps.keep({ before, after, result, startedAt })
          : false;
      return { state, result, fingerprint, kept };
    };
  return {
    async run(request, waitMs) {
      await workspace?.open();
      const resolved = await resolveCheckRequest(request, deps.sources);
      const run = deps.ledger.start(
        {
          label: resolved.label,
          source: 'run_check',
          full: workspace === undefined && resolved.full,
        },
        workspace === undefined
          ? work(resolved)
          : inWorkspace(resolved, request.files ?? [], workspace),
      );
      return answer((await deps.ledger.wait(run.id, waitMs)) ?? run);
    },
    async format(files, waitMs) {
      const resolved = await resolveFormatRequest(files, deps.sources);
      const run = deps.ledger.start(
        { label: resolved.label, source: 'run_check', full: false },
        async (signal) => {
          // It writes the tree on purpose: its result is its own, never a reused check.
          const result = await deps.runner.verify(deps.worktreePath, {
            ...resolved.options,
            ...owner,
            signal,
          });
          signal.throwIfAborted();
          return { state: stateOf(result), result, fingerprint: { start: null, end: null } };
        },
      );
      return answerOf((await deps.ledger.wait(run.id, waitMs)) ?? run);
    },
    async status(id, waitMs) {
      const run = await deps.ledger.wait(id, waitMs);
      if (run === undefined) throw new ToolCallRefusedError(unknownCheck(id, deps.ledger));
      return answer(run);
    },
    results(id) {
      const run = id === undefined ? deps.ledger.lastEnded() : deps.ledger.get(id);
      if (run === undefined)
        throw new ToolCallRefusedError(
          id === undefined ? 'No check has ended in this run yet.' : unknownCheck(id, deps.ledger),
        );
      return answer(run);
    },
    heldBy: () => deps.ledger.heldBy(),
  };
}

/**
 * One check run on a tree other than the run's own — a merge resolution composed into a look-only
 * copy (model-step-tools 9.1) — in the background on the run's ledger, as `run_check` runs one, and
 * answered as `run_check` answers: `open` makes the tree (or says why it cannot), and the tree is
 * closed whatever the check ends with, the run aborting it included. Its result is information
 * only: nothing is kept.
 */
export async function runCheckOn(
  deps: Pick<RunChecksDeps, 'ledger' | 'runner'> & { changeRequestId: string },
  resolved: ResolvedCheck,
  open: () => Promise<{ path: string; close: () => Promise<void> } | { unavailable: string }>,
  waitMs: number,
): Promise<CheckAnswer> {
  const run = deps.ledger.start(
    { label: resolved.label, source: 'run_check', full: false },
    async (signal) => {
      const tree = await open();
      if ('unavailable' in tree) return { state: 'unavailable', reason: tree.unavailable };
      try {
        const result = await deps.runner.verify(tree.path, {
          ...resolved.options,
          changeRequestId: deps.changeRequestId,
          signal,
        });
        signal.throwIfAborted();
        return { state: stateOf(result), result, fingerprint: { start: null, end: null } };
      } finally {
        await tree.close();
      }
    },
  );
  return answerOf((await deps.ledger.wait(run.id, waitMs)) ?? run);
}

function answerOf(run: CheckRun): CheckAnswer {
  return {
    id: run.id,
    check: run.label,
    state: run.state,
    startedAt: run.startedAt,
    ...(run.endedAt !== undefined && { endedAt: run.endedAt }),
    ...(run.result !== undefined && { results: checkResultsOf(run.result, OUTPUT_CHARS) }),
    ...(run.reason !== undefined && { reason: run.reason }),
    ...(run.kept === true && { kept: true }),
    ...(run.reusedFrom !== undefined && { reusedFrom: run.reusedFrom }),
    ...(run.pictures !== undefined && { pictures: run.pictures }),
    ...noteOf(run),
    ...((run.result?.writes?.length ?? 0) > 0 && { writesNote: WRITES_NOTE }),
  };
}

function passedOutputOf(run: CheckRun): { output: string } | Record<string, never> {
  if (run.state !== 'passed') return {};
  const output = run.result === undefined ? '' : outputOf(run.result, OUTPUT_CHARS);
  return output === '' ? {} : { output };
}

function unknownCheck(id: string, ledger: RunCheckLedger): string {
  const ids = ledger.list().map((run) => `${run.id} (${run.label})`);
  const known = ids.length === 0 ? '' : `: ${ids.join(', ')}`;
  return `No check ${id} in this run${known}.`;
}

function noteOf(run: CheckRun): { note: string } | Record<string, never> {
  if (run.state === 'running')
    return {
      note:
        'Still running in the background. Edits through Rogo wait until it ends; call ' +
        'check_status with this id to wait for it — no need to call it in a loop.',
    };
  if (run.pictures?.length === 0)
    return { note: 'It took no picture: no screen goes by that name, or the command failed.' };
  if (run.reusedFrom !== undefined)
    return {
      note: `Nothing ran: the same checks passed on this same tree at ${run.reusedFrom}.`,
    };
  if (run.kept === true)
    return {
      note: 'A full completion run that passed on this tree: the submit reuses it while the tree stays as it is.',
    };
  if (run.state === 'passed' && !run.full)
    return { note: 'A partial run is information only: the submit runs its own checks.' };
  return {};
}

// ── What a step's check tools are bound to ───────────────────────────────────

/** On a run that reads several repositories: each one's, by its folder. */
export interface RepositoryEnvironments {
  readonly repositories: Readonly<Record<string, CheckEnvironment>>;
}

/** A run's checks, its sandbox and its base's checks: the `checks` run fact. */
export interface RunCheckFacts extends RunChecks {
  environment(callWaitMs: number): Promise<CheckEnvironment | RepositoryEnvironments>;
  baseChecks(): Promise<BaseChecksAnswer>;
}

// How long one call waits on a check before it goes on in the background: under the host's own
// bound on a tool call (dsh's 60 s), with a margin for the answer to travel.
const CALL_WAIT_MS = 45_000;
const CALL_MARGIN_MS = 10_000;

export function checkCallWaitMs(callCeilingMs?: number): number {
  if (callCeilingMs === undefined) return CALL_WAIT_MS;
  return Math.max(1000, Math.min(CALL_WAIT_MS, callCeilingMs - CALL_MARGIN_MS));
}
