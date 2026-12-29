import { observeProcessStart } from '../../../../../platform/core/ports/RuntimeOperations.port.js';
// `spawnLeashed` — the driver's side of the leash (_plans/mvp-rework/01-session-resume.md,
// Decision 1, layer 2): a REPLACEMENT spawner, not a wrapper of the harness's own. It starts
// `process.execPath -e <LEASH_SCRIPT> -- <ladderMs> <firstGrantMs> <command> <args…>` with stdio
// `[pipe, pipe, pipe, pipe]`; the leash starts the harness in a process group of its own, and the
// harness's stdio is the leash's — so the protocol stream reaches the driver untouched.
//
// What the driver's side does:
//   - the first grant goes on the command line (the lease's current grant, measured from the
//     acquire or renewal's send); each later grant from the lease is written on fd 3
//   - the stderr pipe (the harness's stderr) is ALWAYS drained: a full pipe would block the
//     harness. `onStderr` gets it line by line; without one it is read and dropped
//   - `signal` aborted, the lease lost, or `kill()` → the leash runs its ladder (TERM, then KILL);
//     `kill('SIGKILL')` asks it for the KILL at once. The leash process itself is never
//     SIGKILLed by the driver: a dead leash kills nothing
//   - the lease is told of the child (`adopt`), so its release waits for the child's exit
//
// Each failover child of one drive gets its own leash, and every grant goes to each live one.
// Harness-neutral: the ACP client and the Claude SDK adapter each shape it into their own spawn
// seam.

import { type ChildProcess, spawn } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';

import { getLogger } from '../../../../../logger.js';
import { openRunTemp } from '../../../../../shared/infrastructure/process/run-temp.js';
import type { SessionLeash } from '../../../../core/ports/SessionLease.port.js';
import { LEASH_SCRIPT } from './leash-script.js';

export interface LeashedSpawnOptions {
  readonly cwd?: string;
  // The HARNESS's environment, complete; the leash runs under it too and passes it on.
  readonly env: Record<string, string | undefined>;
  readonly leash: Pick<SessionLeash, 'lost' | 'onGrant' | 'currentGrantMs' | 'adopt' | 'timings'>;
  // Aborted → the ladder (the Claude SDK's forwarded signal; an ACP spawn has none).
  readonly signal?: AbortSignal;
  // The harness's stderr, line by line. Absent: drained and dropped.
  readonly onStderr?: (line: string) => void;
}

type ExitListener = (code: number | null, signal: NodeJS.Signals | null) => void;
type ErrorListener = (error: Error) => void;

// The slice of a child process both harness adapters drive: the ACP client's `AcpProcess` and
// the Claude SDK's `SpawnedProcess` are each a subset of it.
export interface LeashedProcess {
  // The LEASH's pid; the harness is the leader of its own group under it.
  readonly pid: number | undefined;
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly killed: boolean;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  // Resolves when the leash (and so the harness under it) has exited.
  readonly exited: Promise<void>;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: 'exit', listener: ExitListener): void;
  on(event: 'error', listener: ErrorListener): void;
  once(event: 'exit', listener: ExitListener): void;
  once(event: 'error', listener: ErrorListener): void;
  off(event: 'exit', listener: ExitListener): void;
  off(event: 'error', listener: ErrorListener): void;
}

export function spawnLeashed(
  command: string,
  args: readonly string[],
  options: LeashedSpawnOptions,
): LeashedProcess {
  const { leash } = options;
  const temp = openRunTemp(options.env['TMPDIR']);
  const firstGrant = Math.max(0, Math.floor(leash.currentGrantMs()));
  const child: ChildProcess = observeProcessStart('harness.leash', () =>
    spawn(
      process.execPath,
      [
        '-e',
        LEASH_SCRIPT,
        '--',
        String(leash.timings.ladderMs),
        String(firstGrant),
        command,
        ...args,
      ],
      {
        ...(options.cwd !== undefined && { cwd: options.cwd }),
        env: { ...options.env, TMPDIR: temp.dir },
        stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
      },
    ),
  );
  const stdin = child.stdin;
  const stdout = child.stdout;
  const stderr = child.stderr;
  const control = child.stdio[3] as Writable | null | undefined;
  if (stdin === null || stdout === null || stderr === null || control == null) {
    throw new Error('leash: the child was spawned without its pipes');
  }
  // A driver whose leash died must not crash on a write to a closed pipe.
  control.on('error', () => {
    /* the leash is gone; its exit says so */
  });

  drain(stderr, options.onStderr);

  let ended = false;
  const exited = new Promise<void>((resolve) => {
    const done = (): void => {
      if (ended) return;
      ended = true;
      resolve();
    };
    child.once('exit', done);
    // The leash could not be spawned, or a signal to it failed: the drive's exit line will not
    // say why, so this one does (failure-logging-and-diagnosis 4.1).
    child.once('error', (err) => {
      getLogger().error(
        { err, command, cwd: options.cwd, leashPid: child.pid ?? null },
        'harness.leash.error',
      );
      done();
    });
  });
  leash.adopt(exited);

  const send = (line: string): boolean => {
    if (ended || control.destroyed || !control.writable) return false;
    return control.write(`${line}\n`);
  };
  const terminate = (): boolean => {
    if (ended) return false;
    // SIGTERM to the leash runs its ladder; the leash itself stays until the KILL is sent.
    return child.kill('SIGTERM');
  };

  const unsubscribe = leash.onGrant((grantMs) => {
    send(String(Math.max(0, Math.floor(grantMs))));
  });
  const onLost = (): void => {
    terminate();
  };
  const onAbort = (): void => {
    terminate();
  };
  if (leash.lost.aborted) terminate();
  else leash.lost.addEventListener('abort', onLost, { once: true });
  if (options.signal?.aborted) terminate();
  else options.signal?.addEventListener('abort', onAbort, { once: true });
  void exited.then(() => {
    unsubscribe();
    void temp.release();
    leash.lost.removeEventListener('abort', onLost);
    options.signal?.removeEventListener('abort', onAbort);
    control.destroy();
  });

  const process_: LeashedProcess = {
    get pid() {
      return child.pid;
    },
    stdin,
    stdout,
    stderr,
    get killed() {
      return child.killed;
    },
    get exitCode() {
      return child.exitCode;
    },
    get signalCode() {
      return child.signalCode;
    },
    exited,
    kill: (signal) => {
      if (signal === 'SIGKILL') {
        // The KILL at once, sent by the leash to the whole group; the ladder if the channel is
        // already gone.
        return send('kill') || terminate();
      }
      return terminate();
    },
    on: (event: 'exit' | 'error', listener: ExitListener | ErrorListener) => {
      child.on(event, listener);
    },
    once: (event: 'exit' | 'error', listener: ExitListener | ErrorListener) => {
      child.once(event, listener);
    },
    off: (event: 'exit' | 'error', listener: ExitListener | ErrorListener) => {
      child.off(event, listener);
    },
  };
  return process_;
}

function drain(stream: Readable, onLine: ((line: string) => void) | undefined): void {
  stream.setEncoding('utf8');
  if (onLine === undefined) {
    stream.resume();
    return;
  }
  let buffered = '';
  stream.on('data', (chunk: string) => {
    buffered += chunk;
    let at = buffered.indexOf('\n');
    while (at !== -1) {
      const line = buffered.slice(0, at);
      buffered = buffered.slice(at + 1);
      if (line.trim().length > 0) onLine(line);
      at = buffered.indexOf('\n');
    }
  });
}
