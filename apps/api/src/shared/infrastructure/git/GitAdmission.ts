import { randomUUID } from 'node:crypto';
import {
  type RuntimeOperationObserver,
  runtimeOperationContext,
} from '../../../platform/core/runtime-diagnostics/operations.js';
import { getTracer } from '../../../platform/infrastructure/otel/tracer.js';

export interface GitAdmissionLimits {
  readonly processes: number;
  readonly perRepository: number;
  readonly queued: number;
  readonly queuedPerRepository: number;
  readonly timeoutMs: number;
}

export const GIT_ADMISSION_LIMITS: GitAdmissionLimits = Object.freeze({
  processes: 8,
  perRepository: 2,
  queued: 512,
  queuedPerRepository: 128,
  timeoutMs: 120_000,
});

export class GitQueueFullError extends Error {
  constructor() {
    super('Git execution queue is full');
    this.name = 'GitQueueFullError';
  }
}

export class GitExecutionAbortedError extends Error {
  readonly code: 'ABORT_ERR' | 'ETIMEDOUT';
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;

  constructor(
    readonly reason: 'cancelled' | 'deadline',
    cause?: unknown,
  ) {
    super(`Git execution ${reason}`, { cause });
    this.name = 'GitExecutionAbortedError';
    this.timedOut = reason === 'deadline';
    this.code = this.timedOut ? 'ETIMEDOUT' : 'ABORT_ERR';
    this.stdout =
      cause instanceof Error && 'stdout' in cause && typeof cause.stdout === 'string'
        ? cause.stdout
        : '';
    this.stderr =
      cause instanceof Error && 'stderr' in cause && typeof cause.stderr === 'string'
        ? cause.stderr
        : '';
  }
}

export interface GitOperationControl {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly operation?: string;
}

export interface GitRunObservation {
  spawned(milliseconds: number | null): void;
}

type Work<T> = (signal: AbortSignal, observation: GitRunObservation) => Promise<T>;
interface Pending {
  repository: string;
  start: () => void;
  cancel: () => void;
}

// One instance owns all transports and clients in a process. A running lease
// stays held until its transport confirms termination, including after abort.
export class GitAdmission {
  private readonly pending: Pending[] = [];
  private readonly activeByRepository = new Map<string, number>();
  private active = 0;
  readonly limits: GitAdmissionLimits;

  constructor(
    limits: Partial<GitAdmissionLimits> = {},
    private readonly observer?: RuntimeOperationObserver,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.limits = Object.freeze({ ...GIT_ADMISSION_LIMITS, ...limits });
    for (const value of Object.values(this.limits)) {
      if (!Number.isSafeInteger(value) || value < 1)
        throw new RangeError('Git execution limits must be positive integers');
    }
  }

  snapshot(): { active: number; queued: number; repositories: number } {
    return {
      active: this.active,
      queued: this.pending.length,
      repositories: this.activeByRepository.size,
    };
  }

  run<T>(repository: string, work: Work<T>, control: GitOperationControl = {}): Promise<T> {
    const timeoutMs = Math.min(control.timeoutMs ?? this.limits.timeoutMs, this.limits.timeoutMs);
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
      return Promise.reject(new GitExecutionAbortedError('deadline'));
    if (control.signal?.aborted === true)
      return Promise.reject(new GitExecutionAbortedError('cancelled'));
    const enqueuedAt = this.now();
    const deadlineAt = enqueuedAt + timeoutMs;
    const id = randomUUID();
    const { correlationId, sweepRunId } = runtimeOperationContext();
    const span = getTracer().startSpan('git.operation');
    const stopTracking = this.observer?.track?.({
      id,
      kind: 'git',
      operation: control.operation ?? 'command',
      ...(sweepRunId ? { sweepRunId } : {}),
      ...(correlationId ? { correlationId } : {}),
    });
    const controller = new AbortController();
    let startedAt: number | undefined;
    let processes = 0;
    let spawnMs: number | null = 0;
    let settled = false;
    let reason: 'cancelled' | 'deadline' | undefined;
    const observation: GitRunObservation = {
      spawned: (milliseconds) => {
        processes++;
        spawnMs = milliseconds === null || spawnMs === null ? null : spawnMs + milliseconds;
      },
    };
    const record = (state: 'completed' | 'failed' | 'cancelled' | 'rejected'): void => {
      try {
        stopTracking?.();
        span.end();
        this.observer?.record({
          id,
          kind: 'git',
          ...(correlationId ? { correlationId } : {}),
          operation: control.operation ?? 'command',
          ...(sweepRunId ? { sweepRunId } : {}),
          state,
          queuedMs: (startedAt ?? this.now()) - enqueuedAt,
          runMs: startedAt === undefined ? 0 : this.now() - startedAt,
          processes,
          spawnMs,
        });
      } catch {
        // silent-catch-ok: diagnostics cannot change an operation's outcome.
      }
    };
    if (
      this.pending.length >= this.limits.queued ||
      this.pending.filter((entry) => entry.repository === repository).length >=
        this.limits.queuedPerRepository
    ) {
      record('rejected');
      return Promise.reject(new GitQueueFullError());
    }
    return new Promise<T>((resolve, reject) => {
      const cleanup = (): void => {
        settled = true;
        clearTimeout(timer);
        control.signal?.removeEventListener('abort', cancel);
      };
      const finish = (outcome: { ok: true; result: T } | { ok: false; error: unknown }): void => {
        // A synchronous spawn or blocked loop can postpone the timer beyond
        // a resolved transport Promise. The clock still owns the deadline.
        if (this.now() >= deadlineAt) reason ??= 'deadline';
        cleanup();
        this.active--;
        const count = (this.activeByRepository.get(repository) ?? 1) - 1;
        if (count === 0) this.activeByRepository.delete(repository);
        else this.activeByRepository.set(repository, count);
        if (reason !== undefined) {
          record('cancelled');
          reject(new GitExecutionAbortedError(reason, outcome.ok ? undefined : outcome.error));
        } else if (outcome.ok) {
          record('completed');
          resolve(outcome.result);
        } else {
          record('failed');
          reject(
            outcome.error instanceof Error
              ? outcome.error
              : new Error('Git execution failed', { cause: outcome.error }),
          );
        }
        this.drain();
      };
      const entry: Pending = {
        repository,
        start: () => {
          if (this.now() >= deadlineAt) {
            reason = 'deadline';
            entry.cancel();
            return;
          }
          startedAt = this.now();
          this.active++;
          this.activeByRepository.set(
            repository,
            (this.activeByRepository.get(repository) ?? 0) + 1,
          );
          // Catch synchronous transport/configuration failures as well.
          void Promise.resolve()
            .then(() => work(controller.signal, observation))
            .then(
              (result) => {
                finish({ ok: true, result });
              },
              (error: unknown) => {
                finish({ ok: false, error });
              },
            );
        },
        cancel: () => {
          if (settled) return;
          controller.abort();
          if (startedAt !== undefined) return;
          const index = this.pending.indexOf(entry);
          if (index !== -1) this.pending.splice(index, 1);
          cleanup();
          record('cancelled');
          reject(new GitExecutionAbortedError(reason ?? 'cancelled'));
          this.drain();
        },
      };
      const cancel = (): void => {
        reason = 'cancelled';
        entry.cancel();
      };
      const timer = setTimeout(() => {
        reason = 'deadline';
        entry.cancel();
      }, timeoutMs);
      control.signal?.addEventListener('abort', cancel, { once: true });
      this.pending.push(entry);
      this.drain();
    });
  }

  private drain(): void {
    while (this.active < this.limits.processes) {
      const index = this.pending.findIndex(
        (entry) => (this.activeByRepository.get(entry.repository) ?? 0) < this.limits.perRepository,
      );
      if (index === -1) return;
      this.pending.splice(index, 1)[0]?.start();
    }
  }
}
