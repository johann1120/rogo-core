import { spawn } from 'node:child_process';
import { scrubUrlCredentials } from '../../core/domain/secret-scrub.js';
import type { GitRunObservation } from './GitAdmission.js';

export interface GitProcessRequest {
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly input?: Buffer;
  readonly maxBuffer?: number;
}
export interface GitProcessReply {
  readonly stdout: Buffer;
  readonly stderr: Buffer;
}

export class GitOutputLimitError extends Error {
  constructor(
    readonly maxBuffer: number,
    readonly stream: 'stdout' | 'stderr',
  ) {
    super('Git output exceeded maxBuffer');
    this.name = 'GitOutputLimitError';
  }
}

export class GitCommandError extends Error {
  readonly cmd: string;
  readonly stdout: string;
  readonly stderr: string;

  constructor(
    readonly code: number | null,
    readonly signal: NodeJS.Signals | null,
    reply: GitProcessReply,
    args: readonly string[] = [],
    message = 'Git command failed',
  ) {
    super(message);
    this.name = 'GitCommandError';
    this.cmd = scrubUrlCredentials(['git', ...args].join(' '));
    this.stdout = reply.stdout.toString('utf8');
    this.stderr = reply.stderr.toString('utf8');
  }
}

// The raw/batch transport owns termination until CLOSE, including descendants.
// One admission lease encloses the entire lifetime, never merely spawn().
export function runGitProcess(
  request: GitProcessRequest,
  signal: AbortSignal,
  observation: GitRunObservation,
): Promise<GitProcessReply> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const started = performance.now();
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- fixed binary, server-managed PATH, separate argv.
    const child = spawn('git', [...request.args], {
      cwd: request.cwd,
      env: request.env,
      detached: process.platform !== 'win32',
      stdio: 'pipe',
    });
    observation.spawned(performance.now() - started);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const limit = request.maxBuffer ?? 64 * 1024 * 1024;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let failure: Error | undefined;
    let escalation: ReturnType<typeof setTimeout> | undefined;
    const kill = (kind: NodeJS.Signals): void => {
      if (child.pid === undefined) return;
      try {
        if (process.platform === 'win32') child.kill(kind);
        else process.kill(-child.pid, kind);
      } catch (error) {
        // ESRCH means termination already completed; any other failure is
        // retained, while CLOSE remains the authority on releasing the lease.
        if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH'))
          failure ??= error instanceof Error ? error : new Error('Git termination failed');
      }
    };
    const abort = (): void => {
      kill('SIGTERM');
      escalation ??= setTimeout(() => {
        kill('SIGKILL');
      }, 500);
    };
    const collect = (chunks: Buffer[], chunk: Buffer, stream: 'stdout' | 'stderr'): void => {
      if (stream === 'stdout') stdoutBytes += chunk.byteLength;
      else stderrBytes += chunk.byteLength;
      if (stdoutBytes > limit || stderrBytes > limit) {
        failure ??= new GitOutputLimitError(limit, stream);
        abort();
      } else chunks.push(chunk);
    };
    child.stdout.on('data', (chunk: Buffer) => {
      collect(out, chunk, 'stdout');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      collect(err, chunk, 'stderr');
    });
    child.on('error', (error) => {
      failure ??= error;
    });
    // EPIPE after a rejected command is represented by that command's exit.
    child.stdin.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE') failure ??= error;
    });
    signal.addEventListener('abort', abort, { once: true });
    child.on('close', (code, exitSignal) => {
      clearTimeout(escalation);
      signal.removeEventListener('abort', abort);
      const reply = { stdout: Buffer.concat(out), stderr: Buffer.concat(err) };
      if (failure !== undefined) reject(failure);
      else if (code === 0) {
        resolve(reply);
      } else {
        reject(new GitCommandError(code, exitSignal, reply, request.args));
      }
    });
    child.stdin.end(request.input);
    if (signal.aborted) abort();
  });
}
