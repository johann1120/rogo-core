import { observeProcessStart } from '../../../platform/core/ports/RuntimeOperations.port.js';
// The bench runner (post-deploy-bench 3.1, 3.4): one suite of the bench on this stack, run as a
// child of the api — `node --import tsx scripts/design-bench.ts …` from the api's own folder, by
// path, never imported (`src-not-to-scripts`). One rule for every way in (the admin's
// `POST /api/dev/bench/runs`, the `bench_*` tools, a person's `pnpm design:bench`):
//
//   start      by idempotency key: a repeat — a lost response retried, two racing starts — answers
//              the first run, and nothing runs twice.
//   admission  one run per stack at a time: a second waits `queued` and starts when the first ends.
//              None starts while a `cr:test` / `cr:drive` run or a design bench this api did not
//              start is going (`BenchAdmissionProbe`): the bench gives way, and tries again on a
//              timer. A seed is only rebuilt by the one run going, so none is rebuilt under another.
//   child      its environment is set explicitly where it matters: the internal api base with `/api`
//              (`http://127.0.0.1:<PORT>/api` — develop's inherited `ROGO_API_URL` is the box's
//              address, wrong in the container), no `NODE_OPTIONS` (no inspector), the report store
//              (`--store $DATA_DIR/bench`), the run id; the stack's database and AUTH_BYPASS come
//              with the container's environment, which the CLI's modules parse (`env.ts`). It leads
//              its own process group, so a cancel stops it and every `cr-test` below it.
//   output     `ROGO-BENCH` lines (`benchEventsOf`) as they come: each CR and intake a child made is
//              stored on the row at once, the report's paths and the verdict when printed. Every
//              line goes to `$DATA_DIR/bench/<id>/run.log`.
//   cancel     the run's process group (SIGTERM, then SIGKILL after a grace), then exactly the CRs and
//              intakes it announced — never anything found by a `[cr:test <stamp>]` title, which a
//              seed copies into every CR made from it.
//   boot       `reconcile()`: an open row has no child after a restart; a still-living orphan whose
//              command line names the run id is stopped, its CRs and intakes cancelled, and the row
//              ends `error` (`api restarted`).

import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, type WriteStream } from 'node:fs';
import path from 'node:path';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';
import type {
  BenchRun,
  BenchRunStatus,
  BenchStartRequest,
} from '../../core/bench/framework/ports.js';
import {
  BENCH_LINE_PREFIX,
  type BenchEvent,
  benchEventsOf,
} from '../../core/bench/framework/protocol.js';
import {
  type BenchAdmissionProbe,
  type BenchOwnedWork,
  BenchRunRefusedError,
  type BenchRunRow,
  type BenchRunStore,
  type BenchRuns,
  benchRunOf,
  CANCELLED_VERDICT,
  isOpen,
} from '../../core/bench/runs/bench-runs.js';
import type { BenchProcesses } from './processes.js';

// The CLI of each suite, relative to the api's folder.
const SUITE_SCRIPTS: ReadonlyMap<string, string> = new Map([['design', 'scripts/design-bench.ts']]);

/** The child as the runner uses it: a pid, its output and its end. */
export interface BenchChild {
  readonly pid: number | undefined;
  onOutput(take: (text: string) => void): void;
  onExit(done: (code: number | null) => void): void;
}

export type SpawnBench = (args: {
  command: string;
  argv: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  input?: string;
}) => BenchChild;

/** `child_process.spawn`, leading its own process group. */
export const spawnDetached: SpawnBench = ({ command, argv, cwd, env, input }) => {
  const child: ChildProcess = observeProcessStart('bench', () =>
    spawn(command, argv, {
      cwd,
      env,
      detached: true,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    }),
  );
  if (input !== undefined) {
    child.stdin?.on('error', () => child.kill());
    child.stdin?.end(input);
  }
  return {
    pid: child.pid,
    onOutput(take) {
      child.stdout?.on('data', (chunk: Buffer) => {
        take(chunk.toString());
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        take(chunk.toString());
      });
    },
    onExit(done) {
      let ended = false;
      const end = (code: number | null): void => {
        if (ended) return;
        ended = true;
        done(code);
      };
      child.on('error', () => {
        end(null);
      });
      child.on('close', (code) => {
        end(code);
      });
    },
  };
};

/** The api's folder: the nearest one above `from` that holds the bench's CLI. */
export function apiDirOf(from: string): string {
  let dir = from;
  for (;;) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    if (existsSync(path.join(dir, 'scripts', 'design-bench.ts'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) throw new Error(`no scripts/design-bench.ts above ${from}`);
    dir = up;
  }
}

/** The child's environment: the container's, with what the bench needs set explicitly. */
export function benchChildEnv(
  base: NodeJS.ProcessEnv,
  settings: { port: number; dataDir: string; runId: string },
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...base,
    ROGO_API_URL: `http://127.0.0.1:${String(settings.port)}/api`,
    NODE_OPTIONS: '',
    DATA_DIR: settings.dataDir,
    ROGO_BENCH_RUN_ID: settings.runId,
  };
  // Only the wrapper copies a local run into `.design-bench/`; the api's run is stored, not copied.
  delete env['ROGO_BENCH_OUT'];
  return env;
}

/** The CLI's arguments for one run. */
export function benchArgv(script: string, row: BenchRunRow, storeRoot: string): string[] {
  return [
    '--import',
    'tsx',
    script,
    '--label',
    row.label ?? row.id,
    '--run-id',
    row.id,
    '--stack',
    row.stack,
    '--store',
    storeRoot,
    ...(row.sha === null ? [] : ['--sha', row.sha]),
    ...(row.buildId === null ? [] : ['--build-id', row.buildId]),
    ...Object.entries(row.digests).flatMap(([part, digest]) => ['--digest', `${part}=${digest}`]),
    ...(row.profile === null ? [] : ['--models', row.profile]),
  ];
}

/** A run's label when the starter names none: the build it measures, else the run id. */
export function defaultLabel(request: BenchStartRequest, id: string): string {
  return request.sha === undefined ? id : `post-deploy-${request.sha.slice(0, 12)}`;
}

export function newBenchRunId(now: Date): string {
  const stamp = now.toISOString().replaceAll(/[-:]/g, '').slice(0, 15);
  return `bench-${stamp}-${randomBytes(3).toString('hex')}`;
}

export interface BenchReportFiles {
  read(runId: string): Promise<object | null>;
  readMarkdown(runId: string): Promise<string | null>;
}

export interface CliBenchRunnerDeps {
  store: BenchRunStore;
  reports: BenchReportFiles;
  owned: BenchOwnedWork;
  processes: BenchProcesses;
  // Built over the runner's own pids (`ownPids`) by the composition root.
  probe: (ownPids: () => ReadonlySet<number>) => BenchAdmissionProbe;
  spawn: SpawnBench;
  stack: string;
  apiDir: string;
  // `$DATA_DIR/bench`: the report store and the run logs.
  storeRoot: string;
  childEnv: (runId: string) => NodeJS.ProcessEnv;
  logger: Pick<Logger, 'info' | 'warn' | 'error'>;
  now?: () => Date;
  // Between two admission tries while the stack is busy.
  retryMs?: number;
  // From SIGTERM to SIGKILL on a cancel.
  graceMs?: number;
}

interface Live {
  child: BenchChild;
  pid: number | null;
  exited: Promise<void>;
  // Set by a cancel, so the child's end does not decide the row.
  cancelled: 'cancelled' | 'superseded' | null;
  verdictSeen: boolean;
  tail: string[];
  log: WriteStream | null;
}

const BY = 'system:bench-runner';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  const ends: (() => void)[] = [];
  const promise = new Promise<void>((done) => {
    ends.push(done);
  });
  return {
    promise,
    resolve: () => {
      for (const end of ends) end();
    },
  };
}

export class CliBenchRunner implements BenchRuns {
  private readonly live = new Map<string, Live>();
  private readonly probe: BenchAdmissionProbe;
  private readonly now: () => Date;
  private readonly retryMs: number;
  private readonly graceMs: number;
  private chain: Promise<void> = Promise.resolve();
  private retry: NodeJS.Timeout | null = null;

  constructor(private readonly deps: CliBenchRunnerDeps) {
    this.probe = deps.probe(() => this.ownPids());
    this.now = deps.now ?? (() => new Date());
    this.retryMs = deps.retryMs ?? 30_000;
    this.graceMs = deps.graceMs ?? 10_000;
  }

  private ownPids(): ReadonlySet<number> {
    return new Set(
      [...this.live.values()].flatMap((live) => (live.pid === null ? [] : [live.pid])),
    );
  }

  async start(request: BenchStartRequest): Promise<{ run: BenchRun; created: boolean }> {
    if (!SUITE_SCRIPTS.has(request.suite)) {
      throw new BenchRunRefusedError(`no bench suite ${request.suite} (known: design)`);
    }
    const id = newBenchRunId(this.now());
    const { row, created } = await this.deps.store.insert({
      id,
      idempotencyKey: request.idempotencyKey,
      stack: this.deps.stack,
      suite: request.suite,
      sha: request.sha ?? null,
      buildId: request.buildId ?? null,
      digests: Object.fromEntries(
        Object.entries(request.digests ?? {}).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      ),
      profile: request.profile ?? null,
      label: request.label ?? defaultLabel(request, id),
      requiredBy: request.requiredBy ?? null,
    });
    if (created) {
      this.deps.logger.info(
        { benchRunId: row.id, suite: row.suite, sha: row.sha, requiredBy: row.requiredBy },
        'bench.run.queued',
      );
      await this.pump();
    }
    const fresh = created ? await this.deps.store.get(row.id) : row;
    return { run: benchRunOf(fresh ?? row), created };
  }

  async get(runId: string): Promise<BenchRun | null> {
    const row = await this.deps.store.get(runId);
    return row === null ? null : benchRunOf(row);
  }

  async list(filter: { limit: number; status?: BenchRunStatus }): Promise<BenchRun[]> {
    const rows = await this.deps.store.list(filter);
    return rows.map((row) => benchRunOf(row));
  }

  async report(runId: string): Promise<{ json: object | null; markdown: string | null } | null> {
    const row = await this.deps.store.get(runId);
    if (row === null) return null;
    const [json, markdown] = await Promise.all([
      this.deps.reports.read(row.id),
      this.deps.reports.readMarkdown(row.id),
    ]);
    return { json, markdown };
  }

  async cancel(runId: string, reason: 'superseded' | 'cancelled'): Promise<BenchRun | null> {
    const row = await this.deps.store.get(runId);
    if (row === null) return null;
    if (!isOpen(row.status)) return benchRunOf(row);
    const said = reason === 'superseded' ? 'superseded by a newer deploy' : 'cancelled';
    const ended = {
      status: reason,
      verdict: CANCELLED_VERDICT,
      decidedBy: `cause:${reason}`,
      reason: said,
      finishedAt: this.now().toISOString(),
      pid: null,
    } as const;
    const live = this.live.get(row.id);
    if (live !== undefined) live.cancelled = reason;
    const after = await this.deps.store.update(row.id, ended);
    if (live !== undefined) {
      await this.stop(live);
    } else if (row.status === 'running' && row.pid !== null) {
      await this.stopOrphan(row);
    }
    this.deps.logger.info({ benchRunId: row.id, reason }, 'bench.run.cancelled');
    await this.cancelOwned(row.id);
    void this.pump();
    const fresh = await this.deps.store.get(row.id);
    return benchRunOf(fresh ?? after ?? row);
  }

  /** At api start: no open row has a child any more. */
  async reconcile(): Promise<number> {
    const open = await this.deps.store.open(this.deps.stack);
    for (const row of open) {
      if (row.status === 'running' && row.pid !== null) await this.stopOrphan(row);
      await this.deps.store.update(row.id, {
        status: 'error',
        verdict: 'error',
        decidedBy: 'cause:infrastructure',
        reason: 'api restarted',
        finishedAt: this.now().toISOString(),
        pid: null,
      });
      if (row.status === 'running') await this.cancelOwned(row.id);
      this.deps.logger.warn({ benchRunId: row.id, was: row.status }, 'bench.run.reconciled');
    }
    return open.length;
  }

  /** Stops the retry timer and every live child (the api is shutting down). */
  close(): void {
    if (this.retry !== null) clearTimeout(this.retry);
    this.retry = null;
    for (const live of this.live.values()) {
      if (live.pid !== null) this.deps.processes.signalGroup(live.pid, 'SIGTERM');
    }
  }

  // ── admission ──

  /** Starts the next queued run when the stack is free; serialized, so two never start at once. */
  pump(): Promise<void> {
    this.chain = this.chain
      .then(() => this.pumpOnce())
      .catch((error: unknown) => {
        this.deps.logger.error({ err: error }, 'bench.run.admission_failed');
      });
    return this.chain;
  }

  private async pumpOnce(): Promise<void> {
    if (this.live.size > 0) return;
    const open = await this.deps.store.open(this.deps.stack);
    const next = open.find((row) => row.status === 'queued');
    if (next === undefined) return;
    if (open.some((row) => row.status === 'running')) return;
    const busy = await this.probe.busy();
    if (busy !== null) {
      if (next.reason !== `waits: ${busy}`) {
        await this.deps.store.update(next.id, { reason: `waits: ${busy}` }, ['queued']);
        this.deps.logger.info({ benchRunId: next.id, busy }, 'bench.run.waits');
      }
      this.armRetry();
      return;
    }
    const started = await this.deps.store.update(
      next.id,
      { status: 'running', startedAt: this.now().toISOString(), reason: null },
      ['queued'],
    );
    if (started?.status !== 'running') {
      // Cancelled in between: the next one, if any.
      await this.pumpOnce();
      return;
    }
    this.launch(started);
  }

  private armRetry(): void {
    if (this.retry !== null) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      void this.pump();
    }, this.retryMs);
    this.retry.unref();
  }

  // ── the child ──

  private launch(row: BenchRunRow): void {
    const script = SUITE_SCRIPTS.get(row.suite) ?? 'scripts/design-bench.ts';
    const child = this.deps.spawn({
      command: process.execPath,
      argv: benchArgv(script, row, this.deps.storeRoot),
      cwd: this.deps.apiDir,
      env: {
        ...this.deps.childEnv(row.id),
        ROGO_BENCH_CR_SMOKE:
          row.stack === 'develop' && row.requiredBy === 'admin' && row.buildId && row.sha
            ? '1'
            : '0',
      },
    });
    const { promise: exited, resolve: resolveExit } = deferred();
    const live: Live = {
      child,
      pid: child.pid ?? null,
      exited,
      cancelled: null,
      verdictSeen: false,
      tail: [],
      log: this.openLog(row.id),
    };
    this.live.set(row.id, live);
    if (live.pid !== null) void this.deps.store.update(row.id, { pid: live.pid }, ['running']);
    this.deps.logger.info({ benchRunId: row.id, pid: live.pid }, 'bench.run.started');

    // Events are applied in order, one after the other.
    let applying: Promise<void> = Promise.resolve();
    let partial = '';
    child.onOutput((text) => {
      live.log?.write(text);
      const lines = (partial + text).split('\n');
      partial = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith(BENCH_LINE_PREFIX)) {
          if (line.trim() !== '') live.tail = [...live.tail.slice(-19), line];
          continue;
        }
        for (const event of benchEventsOf(line)) {
          applying = applying
            .then(() => this.apply(row.id, live, event))
            .catch((error: unknown) => {
              this.deps.logger.warn({ err: error, benchRunId: row.id }, 'bench.run.event_failed');
            });
        }
      }
    });
    child.onExit((code) => {
      void applying
        .then(() => this.ended(row.id, live, code))
        .catch((error: unknown) => {
          this.deps.logger.error({ err: error, benchRunId: row.id }, 'bench.run.end_failed');
        })
        .finally(() => {
          this.live.delete(row.id);
          live.log?.end();
          resolveExit();
          void this.pump();
        });
    });
  }

  private openLog(runId: string): WriteStream | null {
    try {
      const folder = path.join(this.deps.storeRoot, runId);
      // The store's own root plus a run id the runner made.
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      mkdirSync(folder, { recursive: true });
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      const stream = createWriteStream(path.join(folder, 'run.log'), { flags: 'a' });
      stream.on('error', (error) => {
        this.deps.logger.warn({ err: error, benchRunId: runId }, 'bench.run.log_failed');
      });
      return stream;
    } catch (error) {
      this.deps.logger.warn({ err: error, benchRunId: runId }, 'bench.run.log_failed');
      return null;
    }
  }

  private async apply(runId: string, live: Live, event: BenchEvent): Promise<void> {
    // Each cr-test child prints the bench run id it was given (`--bench-run`): this run's.
    if (event.runId !== runId) return;
    switch (event.event) {
      case 'cr': {
        await this.deps.store.addOwned(runId, { crId: event.crId });
        return;
      }
      case 'intake': {
        await this.deps.store.addOwned(runId, { intakeId: event.intakeId });
        return;
      }
      case 'report': {
        await this.deps.store.update(
          runId,
          { reportJson: event.json, reportMarkdown: event.markdown },
          ['running'],
        );
        return;
      }
      case 'verdict': {
        live.verdictSeen = true;
        await this.deps.store.update(
          runId,
          { verdict: event.verdict, decidedBy: event.decidedBy, reason: event.reason },
          ['running'],
        );
        return;
      }
      case 'run': {
        return;
      }
    }
  }

  private async ended(runId: string, live: Live, code: number | null): Promise<void> {
    if (live.cancelled !== null) return;
    const last = live.tail.at(-1) ?? 'no output';
    if (live.verdictSeen && code !== null && [0, 1, 3, 4].includes(code)) {
      const report = (await this.deps.reports.read(runId).catch((error: unknown) => {
        this.deps.logger.warn({ err: error, benchRunId: runId }, 'bench.run.report_unreadable');
        return null;
      })) as {
        comparisonKey?: string;
        verdict?: { reference?: { runId: string } | null };
      } | null;
      await this.deps.store.update(runId, {
        status: 'done',
        finishedAt: this.now().toISOString(),
        pid: null,
        comparisonKey: report?.comparisonKey ?? null,
        referenceRunId: report?.verdict?.reference?.runId ?? null,
      });
      this.deps.logger.info({ benchRunId: runId, code }, 'bench.run.done');
      return;
    }
    const exit = code === null ? 'no exit code' : `exit ${String(code)}`;
    const reason =
      code === 2
        ? `refused before the run: ${last}`
        : `the bench ended (${exit}) without a verdict: ${last}`;
    await this.deps.store.update(runId, {
      status: 'error',
      verdict: 'error',
      decidedBy: 'cause:infrastructure',
      reason,
      finishedAt: this.now().toISOString(),
      pid: null,
    });
    this.deps.logger.warn({ benchRunId: runId, code, reason }, 'bench.run.error');
    // What it made before it died is not left running.
    await this.cancelOwned(runId);
  }

  // ── stopping ──

  private async stop(live: Live): Promise<void> {
    if (live.pid === null) return;
    this.deps.processes.signalGroup(live.pid, 'SIGTERM');
    const grace = new Promise<'timeout'>((resolve) => {
      setTimeout(() => {
        resolve('timeout');
      }, this.graceMs).unref();
    });
    if ((await Promise.race([live.exited.then(() => 'exited' as const), grace])) === 'timeout') {
      this.deps.processes.signalGroup(live.pid, 'SIGKILL');
    }
  }

  /** A child this process did not start: stopped only when its command line names the run. */
  private async stopOrphan(row: BenchRunRow): Promise<void> {
    if (row.pid === null) return;
    const command = await this.deps.processes.commandOf(row.pid);
    if (command?.includes(`--run-id ${row.id}`) !== true) return;
    this.deps.processes.signalGroup(row.pid, 'SIGTERM');
    this.deps.logger.warn({ benchRunId: row.id, pid: row.pid }, 'bench.run.orphan_stopped');
  }

  private async cancelOwned(runId: string): Promise<void> {
    const row = await this.deps.store.get(runId);
    if (row === null) return;
    for (const crId of row.crIds) {
      await this.deps.owned.cancelChangeRequest(crId, BY).catch((error: unknown) => {
        // A CR its own cr-test already cancelled, or one that ended: nothing to stop.
        this.deps.logger.info(
          { benchRunId: runId, changeRequestId: crId, err: errorMessage(error) },
          'bench.run.cr_not_cancelled',
        );
      });
    }
    for (const intakeId of row.intakeIds) {
      await this.deps.owned.cancelIntake(intakeId, BY).catch((error: unknown) => {
        this.deps.logger.info(
          { benchRunId: runId, intakeId, err: errorMessage(error) },
          'bench.run.intake_not_cancelled',
        );
      });
    }
  }
}
