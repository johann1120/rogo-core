// Own one subprocess group: timeout/cancellation stops its descendants too.
// Commands are fixed argv, never shell text. Only the child-issued group id is killed.
import { spawn } from 'node:child_process';
import { getLogger } from '../../../logger.js';
import { observeProcessStart } from '../../../platform/core/ports/RuntimeOperations.port.js';
import { openRunTemp } from '../../../shared/infrastructure/process/run-temp.js';

export interface VerificationProcessOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal?: AbortSignal;
}
export interface VerificationProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
  spawnError?: { code: string | null; message: string };
}
const MAX_BUFFER = 10 * 1024 * 1024;
const KILL_GRACE_MS = 2000;

export function verificationProcess(
  file: string,
  args: string[],
  options: VerificationProcessOptions,
): Promise<VerificationProcessResult> {
  options.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const temp = openRunTemp(options.env['TMPDIR']);
    const child = observeProcessStart('verification', () =>
      spawn(file, args, {
        cwd: options.cwd,
        env: { ...options.env, TMPDIR: temp.dir },
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    );
    let stdout = '';
    let stderr = '';
    let size = 0;
    let timedOut = false;
    let overflow = false;
    let stopping = false;
    let force: ReturnType<typeof setTimeout> | undefined;
    const kill = (signal: NodeJS.Signals): void => {
      try {
        if (child.pid !== undefined && process.platform !== 'win32')
          process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch (error) {
        // ESRCH: the owned process group has already finished. Anything else is said.
        const code = (error as { code?: unknown }).code;
        if (code === 'ESRCH') getLogger().debug({ signal }, 'verification.process.already_gone');
        else getLogger().warn({ err: error, signal }, 'verification.process.kill_failed');
      }
    };
    const stop = (): void => {
      if (stopping) return;
      stopping = true;
      kill('SIGTERM');
      force = setTimeout(() => {
        kill('SIGKILL');
      }, KILL_GRACE_MS);
      force.unref();
    };
    const aborted = (): void => {
      stop();
    };
    options.signal?.addEventListener('abort', aborted, { once: true });
    // Close the abort race between the entry check and listener installation.
    if (options.signal?.aborted) stop();
    const timeout = setTimeout(() => {
      timedOut = true;
      stop();
    }, options.timeoutMs);
    timeout.unref();
    const capture = (chunk: string, stream: 'stdout' | 'stderr'): void => {
      if (overflow) return;
      size += Buffer.byteLength(chunk);
      if (size > MAX_BUFFER) {
        overflow = true;
        stop();
        return;
      }
      if (stream === 'stdout') stdout += chunk;
      else stderr += chunk;
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      capture(chunk, 'stdout');
    });
    child.stderr.on('data', (chunk: string) => {
      capture(chunk, 'stderr');
    });
    const cleanup = (): void => {
      clearTimeout(timeout);
      if (force !== undefined) clearTimeout(force);
      options.signal?.removeEventListener('abort', aborted);
      // A successful parent must not leave a detached child behind.
      kill('SIGKILL');
      void temp.release();
    };
    const rejectCancellation = (): void => {
      const reason: unknown = options.signal?.reason;
      reject(
        reason instanceof Error ? reason : new Error('verification cancelled', { cause: reason }),
      );
    };
    child.once('error', (error) => {
      cleanup();
      if (options.signal?.aborted) rejectCancellation();
      else
        resolve({
          stdout,
          stderr: `${stderr}\n${error.message}`,
          exitCode: 1,
          timedOut,
          spawnError: {
            code: (error as NodeJS.ErrnoException).code ?? null,
            message: error.message,
          },
        });
    });
    child.once('close', (code) => {
      cleanup();
      if (options.signal?.aborted) {
        rejectCancellation();
        return;
      }
      if (timedOut) stderr += `\n[timed out after ${String(options.timeoutMs)}ms]`;
      if (overflow) stderr += '\n[verification output exceeded 10 MiB]';
      resolve({ stdout, stderr, exitCode: timedOut || overflow ? 1 : (code ?? 1), timedOut });
    });
  });
}
